//! 只读文件读取，用于展示「未跟踪文件」的内容（git diff 看不到它们）。

use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadRequest {
    pub path: String,
    #[serde(default)]
    pub max_bytes: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadResult {
    pub text: String,
    pub binary: bool,
    pub truncated: bool,
    pub size: u64,
}

#[tauri::command]
pub fn read_text_file(req: ReadRequest) -> Result<ReadResult, String> {
    let path = PathBuf::from(&req.path);
    let meta = std::fs::metadata(&path).map_err(|e| format!("无法读取 {}：{}", req.path, e))?;
    if !meta.is_file() {
        return Err(format!("不是普通文件：{}", req.path));
    }

    let limit = req.max_bytes.unwrap_or(2 * 1024 * 1024).min(16 * 1024 * 1024);
    let mut file = std::fs::File::open(&path).map_err(|e| e.to_string())?;
    let mut buf: Vec<u8> = Vec::new();
    file.by_ref()
        .take(limit)
        .read_to_end(&mut buf)
        .map_err(|e| e.to_string())?;

    let truncated = meta.len() > buf.len() as u64;
    let binary = buf.iter().any(|b| *b == 0);

    Ok(ReadResult {
        text: String::from_utf8_lossy(&buf).to_string(),
        binary,
        truncated,
        size: meta.len(),
    })
}

/* ------------------------------------------------------------------ 写入 */

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteRequest {
    pub path: String,
    pub content: String,
}

/// 覆盖写入一个文本文件（冲突解决用）。
/// 只允许写已存在的文件，避免因为路径拼错而凭空造文件。
#[tauri::command]
pub fn write_text_file(req: WriteRequest) -> Result<u64, String> {
    let path = PathBuf::from(&req.path);
    let meta = std::fs::metadata(&path).map_err(|e| format!("无法访问 {}：{}", req.path, e))?;
    if !meta.is_file() {
        return Err(format!("不是普通文件：{}", req.path));
    }
    std::fs::write(&path, req.content.as_bytes()).map_err(|e| e.to_string())?;
    Ok(req.content.len() as u64)
}

/* ------------------------------------------------- 外部打开 */

/// shell COM 调用的专用 STA 线程宿主。
///
/// 为什么不直接在 Tauri 命令线程上调用：Tauri 的命令在线程池上执行，
/// 每次调用线程都可能不同；而 STA（COINIT_APARTMENTTHREADED）要求
/// 「一个线程一套消息泵」。在任意线程上临时 init/uninit 会出现
/// 第一次没反应、下一次行为怪异（实测打开到「我的文档」）。
/// 标准做法：一个常驻 STA 线程跑消息泵，所有 shell 调用派发过去。
#[cfg(windows)]
mod shell_host {
    use std::os::windows::ffi::OsStrExt;
    use std::path::PathBuf;
    use std::sync::mpsc::{channel, Sender};
    use std::sync::OnceLock;

    #[link(name = "shell32")]
    extern "system" {
        fn ILCreateFromPathW(path: *const u16) -> *mut core::ffi::c_void;
        fn SHOpenFolderAndSelectItems(
            pidl_folder: *mut core::ffi::c_void,
            cidl: u32,
            apidl: *const *mut core::ffi::c_void,
            flags: u32,
        ) -> i32;
        fn ILFree(pidl: *mut core::ffi::c_void);
    }
    #[link(name = "ole32")]
    extern "system" {
        fn CoInitializeEx(pv: *mut core::ffi::c_void, coinit: u32) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        fn PeekMessageW(
            lpmsg: *mut Msg,
            hwnd: *mut core::ffi::c_void,
            min: u32,
            max: u32,
            remove: u32,
        ) -> i32;
        fn TranslateMessage(lpmsg: *const Msg) -> i32;
        fn DispatchMessageW(lpmsg: *const Msg) -> isize;
    }
    #[repr(C)]
    struct Msg {
        hwnd: *mut core::ffi::c_void,
        message: u32,
        wparam: usize,
        lparam: isize,
        time: u32,
        ptx: i32,
        pty: i32,
    }

    type Job = Box<dyn FnOnce() + Send>;

    /// 常驻 STA 线程的任务队列（首次使用时懒启动）。
    /// 循环 = recv_timeout(50ms) 收任务 + PeekMessageW 泵 COM 消息。
    /// 不追求零延迟唤醒（50ms 感知不到），换来的是结构简单、行为可预测：
    /// channel 的 recv 不依赖任何 Win32 对象，消息泵独立运行。
    fn sender() -> &'static Sender<Job> {
        static TX: OnceLock<Sender<Job>> = OnceLock::new();
        TX.get_or_init(|| {
            let (tx, rx) = channel::<Job>();
            std::thread::Builder::new()
                .name("shell-sta".into())
                .spawn(move || unsafe {
                    // STA：shell 的 SHOpenFolderAndSelectItems 内部依赖 COM，
                    // 这个线程是它的专属宿主
                    CoInitializeEx(std::ptr::null_mut(), 0x2); // COINIT_APARTMENTTHREADED
                    loop {
                        // 收任务：一次清空积压
                        while let Ok(job) = rx.try_recv() {
                            job();
                        }
                        // 泵 COM/Shell 的窗口消息（SHOpenFolderAndSelectItems
                        // 跨进程与 explorer 协作时的回调就挂在这些消息上）
                        loop {
                            let mut m = Msg {
                                hwnd: std::ptr::null_mut(),
                                message: 0,
                                wparam: 0,
                                lparam: 0,
                                time: 0,
                                ptx: 0,
                                pty: 0,
                            };
                            if PeekMessageW(&mut m, std::ptr::null_mut(), 0, 0, 0) == 0 {
                                break;
                            }
                            PeekMessageW(&mut m, std::ptr::null_mut(), 0, 0, 1);
                            TranslateMessage(&m);
                            DispatchMessageW(&m);
                        }
                        // 轻睡一拍：50ms 内的任务延迟用户感知不到，
                        // 换来不需要额外的事件对象/转发线程
                        std::thread::sleep(std::time::Duration::from_millis(50));
                    }
                })
                .expect("无法创建 shell STA 线程");
            tx
        })
    }

    /// 在 STA 线程上打开父目录并选中文件；返回人类可读的错误或 None
    pub(crate) fn open_and_select(file: &PathBuf) -> Result<(), String> {
        let (done_tx, done_rx) = channel::<Result<(), String>>();
        let file = file.clone();
        let job: Job = Box::new(move || {
            let path = file.to_string_lossy().to_string();
            unsafe {
                let item_w: Vec<u16> = std::ffi::OsString::from(&path)
                    .encode_wide()
                    .chain(std::iter::once(0))
                    .collect();
                let pidl_item = ILCreateFromPathW(item_w.as_ptr());
                if pidl_item.is_null() {
                    let _ = done_tx.send(Err(format!("无法定位文件：{path}")));
                    return;
                }
                let parent = file
                    .parent()
                    .map(|d| d.to_string_lossy().to_string())
                    .unwrap_or_else(|| "C:\\".to_string());
                let parent_w: Vec<u16> = std::ffi::OsString::from(&parent)
                    .encode_wide()
                    .chain(std::iter::once(0))
                    .collect();
                let pidl_folder = ILCreateFromPathW(parent_w.as_ptr());
                if pidl_folder.is_null() {
                    ILFree(pidl_item);
                    let _ = done_tx.send(Err(format!("无法定位目录：{parent}")));
                    return;
                }
                let hr = SHOpenFolderAndSelectItems(pidl_folder, 1, &pidl_item, 0);
                ILFree(pidl_folder);
                ILFree(pidl_item);
                if hr == 0 {
                    let _ = done_tx.send(Ok(()));
                } else {
                    let _ = done_tx.send(Err(format!("打开资源管理器失败（hr={hr:#x}）")));
                }
            }
        });
        sender()
            .send(job)
            .map_err(|_| "shell 线程已退出".to_string())?;
        // shell 调用通常 <200ms；超时兜底防挂死
        done_rx
            .recv_timeout(std::time::Duration::from_secs(5))
            .unwrap_or_else(|_| Err("打开资源管理器超时".to_string()))
    }
}

/// 在资源管理器中显示文件/目录：文件夹直接打开；文件打开父目录并**选中**该文件。
///
/// 不用 `explorer /select` —— 它对带空格路径的解析是出了名地不可靠。
/// 文件走 shell API `SHOpenFolderAndSelectItems`（专用 STA 线程上执行，
/// 见 shell_host 模块说明），零解析歧义。
#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    // Windows shell API（ILCreateFromPathW）只认反斜杠；前端传的是 URL 风格
    // 正斜杠（git 路径习惯），不转直接喂会解析失败（PIDL=null），表现为无反应
    let path = path.replace('/', "\\");
    eprintln!("[reveal] 收到请求 path={path:?} exists={}", PathBuf::from(&path).exists());
    let p = PathBuf::from(&path);
    if !p.exists() {
        eprintln!("[reveal] 早退：路径不存在");
        return Err(format!("路径不存在：{}", path));
    }
    #[cfg(windows)]
    {
        if p.is_file() {
            eprintln!("[reveal] 文件 → STA 宿主");
            let r = shell_host::open_and_select(&p);
            eprintln!("[reveal] 宿主返回 {:?}", r.as_ref().err());
            return r;
        }
        eprintln!("[reveal] 目录 → explorer 打开");
        let mut cmd = Command::new("explorer.exe");
        cmd.arg(&path);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        cmd.creation_flags(CREATE_NO_WINDOW);
        cmd.spawn().map_err(|e| format!("无法打开资源管理器：{}", e))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        Err("仅支持 Windows".to_string())
    }
}

/* ------------------------------------------------------------ 启动参数 */
/// 支持 `gitdesk.exe D:\path\to\repo`（右键「用 GitDesk 打开」/ 命令行）。
/// 只接受存在且带 .git 的目录，避免误判。
#[tauri::command]
pub fn startup_repo() -> Option<String> {
    for arg in std::env::args().skip(1) {
        if arg.starts_with('-') {
            continue;
        }
        let p = PathBuf::from(&arg);
        if !p.is_dir() {
            continue;
        }
        if p.join(".git").exists() {
            return Some(p.to_string_lossy().to_string());
        }
        // 传的是仓库内子目录时，向上找 .git（最多 6 层）
        let mut cur = p.as_path();
        for _ in 0..6 {
            match cur.parent() {
                Some(parent) => {
                    if parent.join(".git").exists() {
                        return Some(cur.to_string_lossy().to_string());
                    }
                    cur = parent;
                }
                None => break,
            }
        }
    }
    None
}

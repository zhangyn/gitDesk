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

/// 在资源管理器中显示文件/目录：文件夹直接打开；文件打开父目录并**选中**该文件。
///
/// 不用 `explorer /select` —— 它对带空格路径的解析是出了名地不可靠
/// （单参数截断、双参数视版本而定，都会表现为"打开的是桌面"）。
/// 正解是 shell API `SHOpenFolderAndSelectItems`：直接吃路径字符串，零解析歧义。
#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(format!("路径不存在：{}", path));
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "shell32")]
        extern "system" {
            fn ILCreateFromPathW(path: *const u16) -> *const u16;
            fn SHOpenFolderAndSelectItems(
                pidl_folder: *const u16,
                cidl: u32,
                apidl: *const *const u16,
                flags: u32,
            ) -> i32;
            fn ILFree(pidl: *const u16);
        }
        #[link(name = "ole32")]
        extern "system" {
            fn CoInitializeEx(pv: *mut core::ffi::c_void, coinit: u32) -> i32;
            fn CoUninitialize();
        }

        fn to_wide(s: &str) -> Vec<u16> {
            std::ffi::OsString::from(s)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        }

        if p.is_file() {
            // shell API 需要 COM；Tauri 主线程通常已初始化，但命令可能在任意线程，
            // 显式 STA 初始化一次（已初始化时返回 S_FALSE/FALSE，无害）
            unsafe {
                CoInitializeEx(std::ptr::null_mut(), 0x2); // COINIT_APARTMENTTHREADED
            }
            let item_w = to_wide(&path);
            let pidl_item = unsafe { ILCreateFromPathW(item_w.as_ptr()) };
            if pidl_item.is_null() {
                unsafe { CoUninitialize() };
                return Err(format!("无法定位文件：{}", path));
            }
            // 父目录 PIDL
            let parent = p
                .parent()
                .map(|d| d.to_string_lossy().to_string())
                .unwrap_or_else(|| "C:\\".to_string());
            let parent_w = to_wide(&parent);
            let pidl_folder = unsafe { ILCreateFromPathW(parent_w.as_ptr()) };
            if pidl_folder.is_null() {
                unsafe {
                    ILFree(pidl_item);
                    CoUninitialize();
                }
                return Err(format!("无法定位目录：{}", parent));
            }
            let hr = unsafe { SHOpenFolderAndSelectItems(pidl_folder, 1, &pidl_item, 0) };
            unsafe {
                ILFree(pidl_folder);
                ILFree(pidl_item);
                CoUninitialize();
            }
            if hr != 0 {
                return Err(format!("打开资源管理器失败（hr={hr:#x}）"));
            }
            return Ok(());
        }

        // 目录：仍然用 explorer 打开（这个形式没有 /select 的解析坑）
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

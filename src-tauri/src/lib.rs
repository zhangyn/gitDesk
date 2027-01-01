mod git_cmd;
mod read_file;
mod watch;

use git_cmd::GitState;
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use watch::WatchState;

/// 主窗口的标签，与 tauri.conf.json 里一致
const MAIN_LABEL: &str = "main";
/// 历史窗口的标签。前端按它区分自己在哪个窗口（src/app/windows.ts）
const HISTORY_LABEL: &str = "history";

/// 打开「历史」窗口；已经开着就把它提到前面。主窗口点「查看历史」时调用。
///
/// 必须是 async：Tauri 2 的同步命令在主线程里执行，而在主线程里建窗口会一直等自己，
/// 整个应用卡死（实测过）。async 命令跑在线程池上，建窗口时等主线程才等得到。
#[tauri::command]
async fn open_history_window(app: tauri::AppHandle, title: Option<String>) -> Result<(), String> {
    if let Some(win) = app.get_webview_window(HISTORY_LABEL) {
        let _ = win.unminimize();
        return win.set_focus().map_err(|e| e.to_string());
    }
    WebviewWindowBuilder::new(&app, HISTORY_LABEL, WebviewUrl::App("index.html".into()))
        .title(title.as_deref().unwrap_or("GitDesk"))
        .inner_size(1280.0, 820.0)
        .min_inner_size(860.0, 520.0)
        .resizable(true)
        .center()
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(GitState::default())
        .manage(WatchState::default())
        .invoke_handler(tauri::generate_handler![
            git_cmd::git_probe,
            git_cmd::git_run,
            git_cmd::git_cancel,
            read_file::read_text_file,
            read_file::write_text_file,
            read_file::reveal_in_explorer,
            read_file::startup_repo,
            watch::watch_repo,
            watch::unwatch_repo,
            open_history_window,
        ])
        .on_window_event(|window, event| {
            // 历史窗口只跟着主窗口看仓库，自己没法换仓库：
            // 主窗口一关，别剩一个孤儿窗口，整个应用退出
            if let (MAIN_LABEL, tauri::WindowEvent::Destroyed) = (window.label(), event) {
                window.app_handle().exit(0);
            }
        })
        .run(tauri::generate_context!())
        .expect("GitDesk 启动失败");
}

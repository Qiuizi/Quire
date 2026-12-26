//! Quire 的 Tauri 外壳：窗口、单实例、文件参数转发、IPC 命令。

mod associations;
mod commands;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri::{Emitter, Manager};

/// 启动参数 / 二次启动传进来的待打开文件（前端取走后清空）。
#[derive(Default)]
pub struct PendingFiles(pub Mutex<Vec<String>>);

/// 最近一份 PDF 的原始字节：翻页 / 缩放时不必每页都重新读盘。
#[derive(Default)]
pub struct PdfCache(pub Mutex<Option<(String, Arc<Vec<u8>>)>>);

/// 从命令行参数里挑出真实存在的文件（排除 exe 自己和选项开关）。
fn files_from_args(args: &[String]) -> Vec<String> {
    let exe = std::env::current_exe().ok();
    args.iter()
        .filter(|a| !a.starts_with('-'))
        .filter_map(|a| {
            let p = PathBuf::from(a);
            if !p.is_file() {
                return None;
            }
            if let Some(exe) = &exe {
                if p == *exe {
                    return None;
                }
            }
            Some(p.display().to_string())
        })
        .collect()
}

fn push_pending(app: &tauri::AppHandle, files: &[String]) {
    if let Some(state) = app.try_state::<PendingFiles>() {
        if let Ok(mut pending) = state.0.lock() {
            pending.extend(files.iter().cloned());
        }
    }
}

pub fn run() {
    tauri::Builder::default()
        .manage(PendingFiles::default())
        .manage(PdfCache::default())
        // 单实例插件必须第一个注册：第二次双击文件时把参数转给已开的窗口
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let files = files_from_args(&argv);
            if !files.is_empty() {
                push_pending(app, &files);
                let _ = app.emit("quire:open-files", files);
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let args: Vec<String> = std::env::args().collect();
            let files = files_from_args(&args);
            if !files.is_empty() {
                push_pending(app.handle(), &files);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::open_document,
            commands::read_bytes,
            commands::read_text,
            commands::markdown_html,
            commands::render_pdf_page,
            commands::defaults_status,
            commands::register_associations,
            commands::open_default_apps_settings,
            commands::take_pending_files,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Quire 失败");
}
//! Quire 的 Tauri 外壳：窗口、单实例、文件参数转发、IPC 命令。
//!
//! Q05：
//! - 启动参数与二启参数都先按调用方工作目录解析成绝对路径，再进同一个待打开队列；
//! - 队列与「唤醒」事件分工：路径只进队列（去重），事件不带路径、只负责叫前端来取。
//!   前端取走即清空，因此不会出现队列 + 事件重复投递同一批文件，也不会因为事件早于
//!   监听注册而丢失。

mod associations;
mod commands;
mod commands_m2_edit;
mod commands_m2_outline;
mod commands_m2_pdf_ops;
mod commands_m2_search;
mod commands_m2_store;
mod commands_m2_xlsx_edit;
mod commands_m3_csv;
mod commands_m3_desktop;
mod commands_m3_docx_edit;
mod commands_m3_epub;
mod commands_m3_library;
mod commands_m3_pdf_annot;
mod commands_v2;
mod commands_v40_create;
mod commands_v40_drafts;
mod commands_v40_xlsx;
mod commands_v40_html;
mod commands_v40_image;
mod commands_v40_md;
mod commands_v40_pdf;
mod desktop;
mod m2_index;
mod m2_state;
mod protocol;
mod state;

#[cfg(test)]
mod tests_m1;
#[cfg(test)]
mod tests_v040_html;
#[cfg(test)]
mod tests_v040_image;
#[cfg(test)]
mod tests_v040_md;
#[cfg(test)]
mod tests_v040_pdf;
#[cfg(test)]
mod tests_m2_outline;
#[cfg(test)]
mod tests_m2_search;
#[cfg(test)]
mod tests_m2_store;
#[cfg(test)]
mod tests_m2_xlsx_edit;
#[cfg(test)]
mod tests_m3_csv;
#[cfg(test)]
mod tests_m3_desktop;
#[cfg(test)]
mod tests_m3_docx_edit;
#[cfg(test)]
mod tests_m3_epub;
#[cfg(test)]
mod tests_m3_t1;
#[cfg(test)]
mod tests_m3_t2;

use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use quire_core::QuireLimits;
use state::AppState;
use tauri::{Emitter, Manager};

/// 启动参数 / 二次启动传进来的待打开文件（前端取走后清空，按绝对路径去重）。
#[derive(Default)]
pub struct PendingFiles(pub Mutex<Vec<String>>);

/// 把可能是相对路径的参数按 `base` 解析成绝对路径，并消掉 `.` / `..` 组件。
fn absolutize(arg: &str, base: &Path) -> PathBuf {
    let raw = Path::new(arg);
    let joined = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        base.join(raw)
    };
    let mut out = PathBuf::new();
    for comp in joined.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// 从命令行参数里挑出真实存在的文件（排除 exe 自己和选项开关）。
///
/// `cwd` 是调用方的工作目录：二启时用 single-instance 插件回调给出的 `cwd`，
/// 冷启动时用本进程的 `current_dir`。
fn files_from_args(args: &[String], cwd: Option<&Path>) -> Vec<String> {
    let exe = std::env::current_exe()
        .ok()
        .and_then(|p| std::fs::canonicalize(p).ok());
    let fallback_cwd = std::env::current_dir().ok();
    let base = cwd.map(Path::to_path_buf).or(fallback_cwd);
    let Some(base) = base else {
        return Vec::new();
    };

    let mut out: Vec<String> = Vec::new();
    for arg in args {
        if arg.starts_with('-') {
            continue;
        }
        let abs = absolutize(arg, &base);
        if !abs.is_file() {
            continue;
        }
        if let Some(exe) = &exe {
            if std::fs::canonicalize(&abs).ok().as_ref() == Some(exe) {
                continue;
            }
        }
        let s = abs.display().to_string();
        if !out.contains(&s) {
            out.push(s);
        }
    }
    out
}

/// 把文件放进待打开队列（同一路径不重复入队）。返回是否新增了条目。
fn push_pending(app: &tauri::AppHandle, files: &[String]) -> bool {
    let Some(state) = app.try_state::<PendingFiles>() else {
        return false;
    };
    let mut pending = state.0.lock().unwrap_or_else(|e| e.into_inner());
    let mut added = false;
    for f in files {
        if !pending.contains(f) {
            pending.push(f.clone());
            added = true;
        }
    }
    added
}

/// 主窗口销毁时需要一并销毁的辅助窗口标签（隐藏 WebView2 导出窗口、系统打印窗口等）。
fn auxiliary_window_labels(labels: impl IntoIterator<Item = String>) -> Vec<String> {
    labels.into_iter().filter(|label| label != "main").collect()
}

pub fn run() {
    let builder = tauri::Builder::default()
        .manage(PendingFiles::default())
        .manage(desktop::PendingOpenQueue::default())
        .manage(commands_m2_xlsx_edit::XlsxEditState::default())
        .manage(commands_m3_docx_edit::DocxEditState::default())
        .manage(commands_m3_csv::CsvEditState::default())
        .manage(commands_m3_library::EditLeaseState::default())
        .manage(AppState::new(QuireLimits::load()))
        // 单实例插件必须第一个注册：第二次双击文件时把参数转给已开的窗口
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            // M3-T6：解析并路由到进程内 PendingOpenQueue（未就绪入队，已就绪发 quire://open-files 事件）。
            let paths = desktop::extract_open_file_paths(&argv, Path::new(&cwd));
            if !paths.is_empty() {
                let queue = app.state::<desktop::PendingOpenQueue>();
                if let Some(requests) = queue.enqueue_second_instance(&paths) {
                    let _ = app.emit(
                        "quire://open-files",
                        desktop::OpenFilesPayload { requests },
                    );
                }
            }
            // 兼容 M1/M2 旧前端的待打开文件通道。
            let files = files_from_args(&argv, Some(Path::new(&cwd)));
            if !files.is_empty() && push_pending(app, &files) {
                let _ = app.emit("quire:open-files", ());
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
            let files = files_from_args(&args, None);
            if !files.is_empty() {
                push_pending(app.handle(), &files);
            }
            // M3-T6：冷启动文件进入 PendingOpenQueue（前端挂载后调用 pending_open_take 取走）。
            if let Ok(cwd) = std::env::current_dir() {
                let paths = desktop::extract_open_file_paths(&args, &cwd);
                app.state::<desktop::PendingOpenQueue>()
                    .enqueue_cold_start(&paths);
            }
            // M2：在 app_data_dir 下打开真相库（失败不崩溃，命令返回 DB_ERROR）。
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("Quire"));
            let app_ctx = app.state::<AppState>().ctx();
            let backend = match m2_state::M2Backend::open_with_ctx(&data_dir, app_ctx) {
                Ok(b) => Ok(std::sync::Arc::new(b)),
                Err(e) => {
                    eprintln!("[quire][m2] 打开本地数据库失败：{e}");
                    Err(e.to_string())
                }
            };
            app.manage(m2_state::M2State(backend.clone()));
            // v0.4.0 B3：启动时自动执行一次旧版源目录草稿残留清理（清单已存在则不再扫描）。
            if let Ok(b) = &backend {
                if !quire_store::edit_text::draft_residue_manifest_path(&data_dir).exists() {
                    if let Ok(report) =
                        quire_store::edit_text::draft_residue_cleanup(&data_dir, &b.library)
                    {
                        if report.migrated + report.removed + report.skipped > 0 {
                            eprintln!(
                                "[quire][drafts] residue cleanup: migrated={} removed={} skipped={}",
                                report.migrated, report.removed, report.skipped
                            );
                        }
                    }
                }
            }
            app.manage(commands_m2_edit::EditWatchState::default());
            Ok(())
        })
        // 主窗口关闭（Destroyed）后销毁全部辅助 WebView2 窗口并退出事件循环，避免进程残留。
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                let app = window.app_handle();
                let labels = auxiliary_window_labels(app.webview_windows().into_keys());
                for label in labels {
                    if let Some(other) = app.get_webview_window(&label) {
                        let _ = other.destroy();
                    }
                }
                app.exit(0);
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::app_info,
            commands::open_document,
            commands::release_document,
            commands::read_bytes,
            commands::read_text,
            commands::markdown_html,
            commands::render_pdf_page,
            commands::pdf_page_text,
            commands_v2::get_document_meta,
            commands_v2::get_pdf_outline,
            commands_v2::get_pdf_page_text,
            commands_v2::cancel_render_generation,
            commands_v2::decode_text_document,
            commands_v2::get_memory_stats,
            commands_v40_create::document_create,
        commands_v40_xlsx::xlsx_get_view,
        commands_v40_xlsx::xlsx_recalculate,
        commands_v40_xlsx::xlsx_recalculate_cancel,
        commands_v40_xlsx::xlsx_recalc_errors,
        commands_v40_xlsx::xlsx_function_catalog,
        commands_v40_html::html_preview_prepare,
            commands_v40_image::image_info,
            commands_v40_image::image_list_siblings,
            commands_v40_image::image_open_sibling,
            commands_v40_image::image_sibling_thumb,
            commands_v40_image::image_path_thumb,
            commands_v40_md::document_export_markdown,
            commands_v40_md::document_export_markdown_cancel,
            commands_v40_pdf::print_export_prepare,
            commands_v40_pdf::print_export_pdf,
            commands_v40_pdf::print_export_preview,
            commands_v40_pdf::print_export_cancel,
            commands_v40_pdf::print_export_thumbnails,
            commands_v40_pdf::print_export_print,
            commands_v40_pdf::reveal_in_folder,
            commands_v40_drafts::draft_residue_cleanup,
            commands_m2_store::document_resolve,
            commands_m2_store::annotations_list,
            commands_m2_store::annotations_put,
            commands_m2_store::annotations_delete,
            commands_m2_store::annotations_restore,
            commands_m2_store::annotations_export_markdown,
            commands_m2_store::bookmarks_list,
            commands_m2_store::bookmarks_put,
            commands_m2_store::bookmarks_delete,
            commands_m2_store::reading_progress_get,
            commands_m2_store::reading_progress_put,
            commands_m2_search::library_search,
            commands_m2_search::library_search_cancel,
            commands_m2_search::library_index_status,
            commands_m2_search::library_index_rebuild,
            commands_m2_search::library_recent,
            commands_m2_search::document_search,
            commands_m2_outline::get_document_outline,
            commands_m2_edit::read_text_for_edit,
            commands_m2_edit::save_text_document,
            commands_m2_edit::save_text_document_as,
            commands_m2_edit::draft_put,
            commands_m2_edit::draft_get,
            commands_m2_edit::draft_delete,
            commands_m2_edit::file_fingerprint,
            commands_m2_edit::file_is_readonly,
            commands_m2_edit::restore_backup,
            commands_m2_edit::watch_document,
            commands_m2_edit::unwatch_document,
            commands_m2_edit::edit_settings_get,
            commands_m2_edit::edit_settings_set,
            commands_m2_pdf_ops::pdf_page_ops_export,
            commands_m2_pdf_ops::pdf_page_ops_overwrite,
            commands_m2_pdf_ops::pdf_extract_pages,
            commands_m2_pdf_ops::pdf_permissions,
            commands_m2_xlsx_edit::xlsx_edit_open,
            commands_m2_xlsx_edit::xlsx_read_window,
            commands_m2_xlsx_edit::xlsx_cell_get,
            commands_m2_xlsx_edit::xlsx_apply_patches,
            commands_m2_xlsx_edit::xlsx_save_as,
            commands_m2_xlsx_edit::xlsx_overwrite,
            commands_m2_xlsx_edit::xlsx_edit_close,
            commands_m3_docx_edit::docx_edit_open,
            commands_m3_docx_edit::docx_read_blocks,
            commands_m3_docx_edit::docx_apply_patches,
        commands_m3_docx_edit::docx_list_bookmarks,
        commands_m3_docx_edit::docx_get_page_setup,
            commands_m3_docx_edit::docx_save_as,
            commands_m3_docx_edit::docx_overwrite,
            commands_m3_docx_edit::docx_edit_close,
            commands_m3_docx_edit::docx_draft_put,
            commands_m3_docx_edit::docx_draft_get,
            commands_m3_docx_edit::docx_draft_delete,
            commands_m3_epub::epub_open,
            commands_m3_epub::epub_read_chapter,
            commands_m3_csv::csv_open,
            commands_m3_csv::csv_read_window,
            commands_m3_csv::csv_apply_patches,
            commands_m3_csv::csv_save_as,
            commands_m3_csv::csv_overwrite,
            commands_m3_csv::csv_close,
            commands_m3_csv::code_detect,
            commands_m3_desktop::pending_open_take,
            commands_m3_desktop::print_capabilities,
            commands_m3_library::library_list,
            commands_m3_library::library_set_starred,
            commands_m3_library::library_tags_list,
            commands_m3_library::library_tags_create,
            commands_m3_library::library_tags_rename,
            commands_m3_library::library_tags_delete,
            commands_m3_library::library_doc_tags_set,
            commands_m3_library::library_import,
            commands_m3_library::library_preview,
            commands_m3_library::workspace_layout_get,
            commands_m3_library::workspace_layout_put,
            commands_m3_library::companion_note_get,
            commands_m3_library::companion_note_create,
            commands_m3_library::companion_note_bind,
            commands_m3_library::companion_note_unbind,
            commands_m3_library::edit_lease_acquire,
            commands_m3_library::edit_lease_release,
            commands_m3_pdf_annot::pdf_annotations_inspect,
            commands_m3_pdf_annot::pdf_annotations_export,
            commands_m3_pdf_annot::pdf_annotations_export_cancel,
            commands::defaults_status,
            commands::register_associations,
            commands::open_default_apps_settings,
            commands::open_external,
            commands::take_pending_files,
        ]);
    // M1-T4：注册异步二进制协议 quire-asset（页面 / 瓦片位图与 raw 原始字节）。
    protocol::register(builder)
        .run(tauri::generate_context!())
        .expect("启动 Quire 失败");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("quire-shell-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn relative_second_instance_args_resolve_against_caller_cwd() {
        let dir = temp_dir("cwd");
        let file = dir.join("after.pdf");
        std::fs::write(&file, b"%PDF-1.4").unwrap();
        let sub = dir.join("sub");
        std::fs::create_dir_all(&sub).unwrap();

        // 模拟样本目录下的二启：argv 是相对路径，cwd 是样本目录。
        let args = vec![
            "quire.exe".to_string(),
            "after.pdf".to_string(),
            "./sub/../after.pdf".to_string(),
            "--some-flag".to_string(),
            "missing.pdf".to_string(),
        ];
        let files = files_from_args(&args, Some(dir.as_path()));
        assert_eq!(files.len(), 1, "相对路径应解析为唯一的绝对路径: {files:?}");
        assert_eq!(PathBuf::from(&files[0]), file);

        // 错误的工作目录找不到文件 → 空结果（而不是把相对路径原样传下去）。
        let empty = files_from_args(&["quire.exe".into(), "after.pdf".into()], Some(sub.as_path()));
        assert!(empty.is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn absolutize_collapses_dot_segments() {
        let base = Path::new(r"D:\课程\样本");
        assert_eq!(
            absolutize(r".\sub\..\after.pdf", base),
            PathBuf::from(r"D:\课程\样本\after.pdf")
        );
        assert_eq!(
            absolutize(r"D:\other\a.pdf", base),
            PathBuf::from(r"D:\other\a.pdf")
        );
    }

    #[test]
    fn auxiliary_window_labels_select_print_and_export_windows_but_not_main() {
        let labels = vec![
            "main".to_string(),
            "quire-print-export-12".to_string(),
            "quire-system-print-34".to_string(),
        ];
        let aux = auxiliary_window_labels(labels);
        assert_eq!(aux, vec!["quire-print-export-12", "quire-system-print-34"]);
        assert!(auxiliary_window_labels(vec!["main".to_string()]).is_empty());
    }
}


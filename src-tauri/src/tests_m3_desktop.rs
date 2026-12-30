//! M3-T6 验收：命令行路径提取、PendingOpenQueue 冷启动/二次实例语义、打印能力与 tauri.conf 配置完整性。

use std::path::{Path, PathBuf};

use crate::desktop::{self, PendingOpenQueue};

fn temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("quire-m3-desktop-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

#[test]
fn extract_open_file_paths_handles_flags_relative_chinese_spaces_and_duplicates() {
    let dir = temp_dir("extract");
    let sub = dir.join("子目录 空格");
    std::fs::create_dir_all(&sub).unwrap();
    let a = dir.join("课程 笔记.pdf");
    let b = sub.join("代码.rs");
    std::fs::write(&a, b"x").unwrap();
    std::fs::write(&b, b"x").unwrap();

    // 冷启动：exe + 单个中文/空格文件
    let single = desktop::extract_open_file_paths(
        &["quire.exe".into(), a.display().to_string()],
        &dir,
    );
    assert_eq!(single, vec![a.clone()]);

    // 多文件 + 选项开关 + 不存在路径 + 目录 + 相对路径 + 重复路径
    let args = vec![
        "quire.exe".to_string(),
        "--some-flag".to_string(),
        "-x".to_string(),
        "missing.pdf".to_string(),
        "课程 笔记.pdf".to_string(),
        "子目录 空格".to_string(),
        r".\课程 笔记.pdf".to_string(),
        r"子目录 空格\代码.rs".to_string(),
        b.display().to_string(),
        ".".to_string(),
    ];
    let files = desktop::extract_open_file_paths(&args, &dir);
    assert_eq!(files, vec![a.clone(), b.clone()]);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pending_queue_cold_start_late_take_and_second_instance_before_ready() {
    let q = PendingOpenQueue::new();
    let dir = temp_dir("queue1");
    let f1 = dir.join("a.pdf");
    let f2 = dir.join("b.md");
    let f3 = dir.join("c.csv");
    for f in [&f1, &f2, &f3] {
        std::fs::write(f, b"x").unwrap();
    }

    let cold = q.enqueue_cold_start(&[f1.clone(), f2.clone()]);
    assert_eq!(cold.len(), 2);
    assert_eq!(cold[0].source, "coldStart");
    assert_ne!(cold[0].request_id, cold[1].request_id);
    assert!(!cold[0].received_at.is_empty());
    assert!(!q.is_frontend_ready());
    assert_eq!(q.pending_len(), 2);

    // 前端尚未挂载：二次实例到达应合并入队且返回 None（不丢）。
    let ev = q.enqueue_second_instance(&[f3.clone()]);
    assert!(ev.is_none());
    assert_eq!(q.pending_len(), 3);

    // 前端延迟挂载，take 恰好取一次。
    let taken = q.take();
    assert_eq!(taken.len(), 3);
    assert!(q.is_frontend_ready());
    assert_eq!(q.pending_len(), 0);
    assert_eq!(taken[0].path, f1.display().to_string());
    assert_eq!(taken[1].path, f2.display().to_string());
    assert_eq!(taken[2].path, f3.display().to_string());
    assert_eq!(taken[2].source, "secondInstance");
    let ids: std::collections::HashSet<_> = taken.iter().map(|r| r.request_id.clone()).collect();
    assert_eq!(ids.len(), 3);
    assert!(q.take().is_empty(), "take 必须清空队列");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pending_queue_second_instance_after_ready_emits_unique_request_ids() {
    let q = PendingOpenQueue::new();
    let dir = temp_dir("queue2");
    let f1 = dir.join("d.txt");
    let f2 = dir.join("e.epub");
    for f in [&f1, &f2] {
        std::fs::write(f, b"x").unwrap();
    }
    assert!(q.take().is_empty());
    assert!(q.is_frontend_ready());

    let batch = q
        .enqueue_second_instance(&[f1.clone(), f2.clone()])
        .expect("前端就绪后应走事件路径");
    assert_eq!(batch.len(), 2);
    assert!(batch.iter().all(|r| r.source == "secondInstance"));
    assert_ne!(batch[0].request_id, batch[1].request_id);
    assert_eq!(q.last_request_id(), Some(batch[1].request_id.clone()));
    assert_eq!(q.pending_len(), 0, "已就绪时不再入队");
    assert_eq!(q.recent_emitted_ids().len(), 2);

    let batch2 = q.enqueue_second_instance(&[f1.clone()]).unwrap();
    assert_eq!(batch2.len(), 1);
    assert_ne!(batch2[0].request_id, batch[0].request_id);
    let payload = desktop::OpenFilesPayload { requests: batch };
    let value = serde_json::to_value(&payload).unwrap();
    assert_eq!(value["requests"][0]["source"], "secondInstance");
    assert!(value["requests"][0]["requestId"].is_string());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn print_capabilities_matches_windows_webview2_policy() {
    let caps = desktop::print_capabilities();
    assert_eq!(caps.platform, std::env::consts::OS);
    assert_eq!(caps.webview_print, cfg!(target_os = "windows"));
    if cfg!(target_os = "windows") {
        assert!(caps.webview_print);
    }
    assert_eq!(caps.native_pdf_export, cfg!(target_os = "windows"));
    if cfg!(target_os = "windows") {
        assert!(caps.native_pdf_export);
    }
    let v = serde_json::to_value(&caps).unwrap();
    assert!(v["webviewPrint"].is_boolean());
    assert_eq!(v["nativePdfExport"], cfg!(target_os = "windows"));
    assert!(v["platform"].is_string());
}

#[test]
fn tauri_conf_file_associations_and_csp_integrity() {
    let raw = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tauri.conf.json")).unwrap();
    let v: serde_json::Value = serde_json::from_str(&raw).expect("tauri.conf.json 应为合法 JSON");
    let assocs = v["bundle"]["fileAssociations"].as_array().expect("bundle.fileAssociations 存在");
    let mut exts: Vec<String> = Vec::new();
    for a in assocs {
        for e in a["ext"].as_array().unwrap() {
            exts.push(e.as_str().unwrap().to_ascii_lowercase());
        }
    }
    for required in [
        "pdf", "epub", "docx", "pptx", "xlsx", "md", "markdown", "txt", "csv", "tsv",
        "rs", "py", "ts", "tsx", "js", "jsx", "json", "yaml", "yml", "toml", "xml",
        "html", "css", "sh", "sql", "go", "java", "c", "cpp", "h",
    ] {
        assert!(exts.iter().any(|e| e == required), "缺少文件关联扩展名：{required}");
    }
    let csp = v["app"]["security"]["csp"].as_str().unwrap();
    for part in csp.split(';').map(str::trim) {
        if part.starts_with("frame-src ") {
            assert!(part.contains("quire-asset:"), "frame-src 应包含 quire-asset: {part}");
            assert!(part.contains("http://quire-asset.localhost"));
        }
        if part.starts_with("script-src ") {
            assert!(part.contains("'self'"));
            assert!(!part.contains("'unsafe-inline'"), "script-src 不得放开 inline: {part}");
            assert!(!part.contains("'unsafe-eval'"), "script-src 不得放开 eval: {part}");
            assert!(!part.contains('*'));
        }
        if part.starts_with("object-src ") {
            assert_eq!(part, "object-src 'none'");
        }
    }
    assert!(csp.contains("frame-src"));
    assert!(csp.contains("script-src"));
    let main_window = v["app"]["windows"][0]["label"].as_str().unwrap();
    assert_eq!(main_window, "main");

    // 插件顺序：single-instance 必须是第一个注册的插件。
    let lib_rs = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/src/lib.rs")).unwrap();
    let si = lib_rs.find("tauri_plugin_single_instance::init").expect("注册 single-instance");
    let dlg = lib_rs.find("tauri_plugin_dialog::init").expect("注册 dialog");
    assert!(si < dlg, "single-instance 必须先于其他插件注册");
    assert!(lib_rs.contains("quire://open-files"));
    assert!(lib_rs.contains("pending_open_take"));
    assert!(lib_rs.contains("print_capabilities"));
    let _ = Path::new("");
}

#[test]
fn workspace_layout_get_marks_missing_doc_safely() {
    let dir = temp_dir("layout");
    let ctx = crate::state::AppState::new(quire_core::QuireLimits::default()).ctx();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let m2 = std::sync::Arc::new(crate::m2_state::M2Backend::open(dir.join("data")).unwrap());
    let file = dir.join("gone.md");
    std::fs::write(&file, "hello").unwrap();
    let opened = rt
        .block_on(crate::commands_v2::open_document_impl(
            ctx.clone(),
            file.display().to_string(),
            "tab".into(),
        ))
        .unwrap();
    let id = rt
        .block_on(crate::commands_m2_store::document_resolve_impl(
            ctx,
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    let layout = quire_store::m3_library::WorkspaceLayout {
        mode: "single".into(),
        orientation: "horizontal".into(),
        ratio: 0.5,
        primary: Some(quire_store::m3_library::PaneState {
            doc_key: Some(id.doc_key.clone()),
            role: "document".into(),
            locator: None,
        }),
        secondary: None,
    };
    rt.block_on(crate::commands_m3_library::workspace_layout_put_impl(
        m2.clone(),
        Some("main".into()),
        layout,
    ))
    .unwrap();
    std::fs::remove_file(&file).unwrap();
    let got = rt
        .block_on(crate::commands_m3_library::workspace_layout_get_impl(
            m2.clone(),
            Some("main".into()),
        ))
        .expect("缺文件不应让布局恢复报错")
        .unwrap();
    assert_eq!(got.primary.as_ref().unwrap().doc_key.as_deref(), Some(id.doc_key.as_str()));
    let doc = m2
        .library
        .with_conn(|c| quire_store::identity::get_document(c, &id.doc_key))
        .unwrap();
    assert!(doc.missing, "缺失文档应被安全标记 missing = 1");
    let _ = std::fs::remove_dir_all(&dir);
}
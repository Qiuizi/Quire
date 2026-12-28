//! M3-T3 Tauri 层验收：DOCX 编辑 9 命令实现（打开 / 读块 / 补丁 / 另存为 / 覆盖 / 关闭 / 草稿）。

use std::io::{Cursor, Write};
use std::path::PathBuf;
use std::sync::Arc;

use quire_core::{ErrorCode, QuireLimits};
use quire_office_meta::docx_edit::{DocxEditStore, DocxPatch};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::commands_m3_docx_edit;
use crate::commands_v2::{self, OpenedDocument};
use crate::m2_state::M2Backend;
use crate::state::{AppCtx, AppState};

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("构建 tokio runtime")
}

fn ctx() -> AppCtx {
    let mut limits = QuireLimits::default();
    limits.render_threads = 2;
    AppState::new(limits).ctx()
}

fn temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("quire-m3-docx-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn simple_docx() -> Vec<u8> {
    let doc = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>First paragraph</w:t></w:r></w:p><w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p></w:body></w:document>"#;
    let entries: Vec<(&str, &[u8])> = vec![
        ("[Content_Types].xml", br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>"#),
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>"#),
    ];
    let mut w = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    for (name, data) in entries {
        w.start_file(name, opts).unwrap();
        w.write_all(data).unwrap();
    }
    w.finish().unwrap().into_inner()
}

fn open_doc(ctx: &AppCtx, path: &str) -> OpenedDocument {
    runtime()
        .block_on(commands_v2::open_document_impl(
            ctx.clone(),
            path.to_string(),
            "tab-1".to_string(),
        ))
        .expect("打开文档失败")
}

#[test]
fn docx_edit_flow_via_commands() {
    let dir = temp_dir("flow");
    let data = dir.join("data");
    let m2 = Arc::new(M2Backend::open(&data).unwrap());
    let ctx = ctx();
    let store = Arc::new(DocxEditStore::default());
    let path = dir.join("报告.docx");
    let bytes = simple_docx();
    std::fs::write(&path, &bytes).unwrap();
    let opened = open_doc(&ctx, &path.display().to_string());

    let rt = runtime();
    let info = rt
        .block_on(commands_m3_docx_edit::docx_edit_open_impl(
            ctx.clone(),
            m2.clone(),
            store.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    let j = serde_json::to_value(&info).unwrap();
    assert_eq!(j["blockCount"], 2);
    assert_eq!(j["overwriteAllowed"], true);
    assert_eq!(j["editable"], true);
    assert_eq!(j["readOnlyReason"], serde_json::Value::Null);
    assert_eq!(j["docKey"].as_str().unwrap().len() > 0, true);
    assert_eq!(info.fingerprint.len(), 64);

    let (start, blocks) = rt
        .block_on(commands_m3_docx_edit::docx_read_blocks_impl(
            store.clone(),
            info.session_id.clone(),
            0,
            10,
        ))
        .unwrap();
    assert_eq!(start, 0);
    assert_eq!(blocks.len(), 2);
    assert_eq!(blocks[0].text, "First paragraph");
    let bj = serde_json::to_value(&blocks[0]).unwrap();
    assert_eq!(bj["paragraphIndex"], 0);
    assert_eq!(bj["kind"], "paragraph");
    assert_eq!(bj["textHash"].as_str().unwrap().len(), 64);
    assert!(bj["runs"].is_array());

    let patches = vec![DocxPatch::ReplaceText {
        paragraph_index: 0,
        base_text_hash: blocks[0].text_hash.clone(),
        text: "修改后的第一段".into(),
    }];
    let res = rt
        .block_on(commands_m3_docx_edit::docx_apply_patches_impl(
            store.clone(),
            info.session_id.clone(),
            patches,
        ))
        .unwrap();
    assert_eq!(res.applied, 1);
    assert_eq!(res.changed.len(), 1);
    assert_eq!(res.changed[0].text, "修改后的第一段");
    assert_eq!(res.changed[0].paragraph_index, 0);

    // 草稿写入 → 读取 → 另存成功后自动清理（与 docx_draft_put_impl 同一底层调用）。
    let put = store
        .draft_put(&info.session_id, &m2.app_data_dir)
        .unwrap();
    assert!(put.updated_at.ends_with('Z'));
    let draft = store
        .draft_get(&info.doc_key, &m2.app_data_dir)
        .unwrap()
        .unwrap();
    assert_eq!(draft.base_fingerprint.len(), 64);
    assert_eq!(draft.patches.len(), 1);
    assert!(!draft.stale);

    let target = dir.join("另存.docx");
    let saved = rt
        .block_on(commands_m3_docx_edit::docx_save_as_impl(
            m2.clone(),
            store.clone(),
            info.session_id.clone(),
            target.display().to_string(),
            None,
        ))
        .unwrap();
    assert!(target.exists());
    let sj = serde_json::to_value(&saved).unwrap();
    assert_eq!(sj["targetPath"], target.display().to_string());
    assert_eq!(sj["validated"], true);
    assert_eq!(sj["backupPath"], serde_json::Value::Null);
    assert_eq!(sj["fingerprint"].as_str().unwrap().len(), 64);
    assert_eq!(
        rt.block_on(commands_m3_docx_edit::docx_draft_get_impl(
            m2.clone(),
            store.clone(),
            info.doc_key.clone(),
        ))
        .unwrap()
        .is_none(),
        true
    );
    // 覆盖另存目标会返回 TARGET_EXISTS。
    let err = rt
        .block_on(commands_m3_docx_edit::docx_save_as_impl(
            m2.clone(),
            store.clone(),
            info.session_id.clone(),
            target.display().to_string(),
            Some(false),
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::TargetExists);

    rt.block_on(commands_m3_docx_edit::docx_edit_close_impl(
        store.clone(),
        info.session_id.clone(),
    ))
    .unwrap();
    let err = rt
        .block_on(commands_m3_docx_edit::docx_edit_close_impl(
            store.clone(),
            info.session_id.clone(),
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::NotFound);
}

#[test]
fn docx_overwrite_via_commands_backup_and_conflict() {
    let dir = temp_dir("overwrite");
    let data = dir.join("data");
    let m2 = Arc::new(M2Backend::open(&data).unwrap());
    let ctx = ctx();
    let store = Arc::new(DocxEditStore::default());
    let path = dir.join("原件.docx");
    let bytes = simple_docx();
    std::fs::write(&path, &bytes).unwrap();
    let opened = open_doc(&ctx, &path.display().to_string());
    let rt = runtime();
    let info = rt
        .block_on(commands_m3_docx_edit::docx_edit_open_impl(
            ctx.clone(),
            m2.clone(),
            store.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    let (_, blocks) = rt
        .block_on(commands_m3_docx_edit::docx_read_blocks_impl(
            store.clone(),
            info.session_id.clone(),
            0,
            10,
        ))
        .unwrap();
    rt.block_on(commands_m3_docx_edit::docx_apply_patches_impl(
        store.clone(),
        info.session_id.clone(),
        vec![DocxPatch::ReplaceText {
            paragraph_index: 1,
            base_text_hash: blocks[1].text_hash.clone(),
            text: "改后的第二段".into(),
        }],
    ))
    .unwrap();

    let err = rt
        .block_on(commands_m3_docx_edit::docx_overwrite_impl(
            m2.clone(),
            store.clone(),
            info.session_id.clone(),
            "bad".into(),
            Some(true),
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::Conflict);

    let saved = rt
        .block_on(commands_m3_docx_edit::docx_overwrite_impl(
            m2.clone(),
            store.clone(),
            info.session_id.clone(),
            info.fingerprint.clone(),
            Some(true),
        ))
        .unwrap();
    assert!(saved.validated);
    let backup = saved.backup_path.expect("应生成备份");
    assert!(std::path::Path::new(&backup).exists());
    assert!(std::path::Path::new(&backup).starts_with(m2.app_data_dir.join("backups")));
    let disk = std::fs::read(&path).unwrap();
    assert_ne!(disk, bytes);
    assert_eq!(saved.fingerprint, quire_store::fingerprint_hex(&disk));
    // 草稿删除接口对不存在的草稿保持幂等。
    rt.block_on(commands_m3_docx_edit::docx_draft_delete_impl(
        m2.clone(),
        store.clone(),
        info.doc_key.clone(),
    ))
    .unwrap();
}
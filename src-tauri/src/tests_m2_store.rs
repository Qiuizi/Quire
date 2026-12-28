//! M2-T1 Tauri 层验收：document_resolve / 批注 / 书签 / 进度 / 导出 / PDF 重新锚定。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use quire_core::QuireLimits;

use crate::commands_m2_store;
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
    let p = std::env::temp_dir().join(format!("quire-m2-store-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn write_file(dir: &Path, name: &str, bytes: &[u8]) -> String {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path.display().to_string()
}

fn assemble(version: &str, objects: &[String]) -> Vec<u8> {
    let mut pdf = format!("%PDF-{version}\n");
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, body));
    }
    let xref_at = pdf.len();
    pdf.push_str(&format!("xref\n0 {}\n", objects.len() + 1));
    pdf.push_str("0000000000 65535 f \n");
    for off in &offsets {
        pdf.push_str(&format!("{off:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
        objects.len() + 1,
        xref_at
    ));
    pdf.into_bytes()
}

fn stream_obj(content: &str) -> String {
    format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content)
}

fn text_pdf(text: &str) -> Vec<u8> {
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".into(),
            stream_obj(&format!("BT /F1 18 Tf 10 40 Td ({text}) Tj ET")),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        ],
    )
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
fn document_resolve_annotations_export_roundtrip() {
    let dir = temp_dir("roundtrip");
    let data = dir.join("data");
    let m2 = Arc::new(M2Backend::open(&data).unwrap());
    let ctx = ctx();
    let pdf_path = write_file(&dir, "笔记.pdf", &text_pdf("Hello Quire"));
    let before = std::fs::read(&pdf_path).unwrap();

    let opened = open_doc(&ctx, &pdf_path);
    let ident = runtime()
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert!(!ident.doc_key.is_empty());
    assert_eq!(ident.kind, "pdf");
    assert_eq!(ident.fingerprint.len(), 64);
    assert!(!ident.read_only);
    assert!(ident.relocated_from.is_none());
    // 用户文档旁没有新文件。
    assert!(std::fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .all(|e| e.file_name() == "笔记.pdf" || e.file_name() == "data"));

    let ann = runtime()
        .block_on(commands_m2_store::annotations_put_impl(
            m2.clone(),
            ident.doc_key.clone(),
            serde_json::json!({
                "kind": "highlight",
                "color": "amber",
                "quote": "Hello",
                "quotePrefix": "",
                "quoteSuffix": "",
                "note": "问候",
                "anchor": { "kind":"pdf","page":1,"rects":[[0.05,0.55,0.4,0.2]],"textStart":0,"textEnd":5,"rotation":0 }
            }),
        ))
        .unwrap();
    assert_eq!(ann.page, Some(1));
    assert_eq!(ann.anchor_state, "ok");
    let serialized = serde_json::to_value(&ann).unwrap();
    assert_eq!(serialized["anchorState"], "ok");
    assert_eq!(serialized["orphaned"], false);
    assert_eq!(serialized["anchor"]["kind"], "pdf");

    let list = runtime()
        .block_on(commands_m2_store::annotations_list_impl(
            m2.clone(),
            ident.doc_key.clone(),
        ))
        .unwrap();
    assert_eq!(list.len(), 1);

    let target = dir.join("导出.md");
    let target_str = target.display().to_string();
    let exported = runtime()
        .block_on(commands_m2_store::annotations_export_markdown_impl(
            m2.clone(),
            ident.doc_key.clone(),
            None,
            target_str.clone(),
            None,
            None,
        ))
        .unwrap();
    assert_eq!(exported.annotation_count, 1);
    let text = std::fs::read_to_string(&target).unwrap();
    assert!(text.starts_with("# 《笔记》摘录\n\n> 来源：笔记.pdf · 导出时间 "));
    assert!(text.contains("## 第 1 页"));
    assert!(text.contains("- Hello（暖琥珀）\n  - 笔记：问候"));
    // 目标已存在 → TARGET_EXISTS。
    let err = runtime()
        .block_on(commands_m2_store::annotations_export_markdown_impl(
            m2.clone(),
            ident.doc_key.clone(),
            None,
            target_str.clone(),
            Some(false),
            None,
        ))
        .unwrap_err();
    assert_eq!(err.code(), quire_core::ErrorCode::TargetExists);
    // 允许覆盖。
    runtime()
        .block_on(commands_m2_store::annotations_export_markdown_impl(
            m2.clone(),
            ident.doc_key.clone(),
            None,
            target_str,
            Some(false),
            Some(true),
        ))
        .unwrap();

    // 软删除与恢复。
    let del = runtime()
        .block_on(commands_m2_store::annotations_delete_impl(
            m2.clone(),
            ident.doc_key.clone(),
            ann.id.clone(),
        ))
        .unwrap();
    assert!(del.deleted);
    assert!(runtime()
        .block_on(commands_m2_store::annotations_list_impl(m2.clone(), ident.doc_key.clone()))
        .unwrap()
        .is_empty());
    let restored = runtime()
        .block_on(commands_m2_store::annotations_restore_impl(
            m2.clone(),
            ident.doc_key.clone(),
            ann.id.clone(),
        ))
        .unwrap();
    assert_eq!(restored.note.as_deref(), Some("问候"));

    // 书签与进度。
    let bm = runtime()
        .block_on(commands_m2_store::bookmarks_put_impl(
            m2.clone(),
            ident.doc_key.clone(),
            serde_json::json!({"label":"第一页","anchor":{"kind":"pdf","page":1,"rects":[]}}),
        ))
        .unwrap();
    assert_eq!(
        runtime()
            .block_on(commands_m2_store::bookmarks_list_impl(m2.clone(), ident.doc_key.clone()))
            .unwrap()
            .len(),
        1
    );
    runtime()
        .block_on(commands_m2_store::bookmarks_delete_impl(m2.clone(), ident.doc_key.clone(), bm.id))
        .unwrap();
    let prog = runtime()
        .block_on(commands_m2_store::reading_progress_put_impl(
            m2.clone(),
            ident.doc_key.clone(),
            serde_json::json!({"kind":"pdf","page":1,"rects":[]}),
            Some(0.5),
            Some(1.0),
        ))
        .unwrap();
    assert_eq!(prog.progress, Some(0.5));
    let got = runtime()
        .block_on(commands_m2_store::reading_progress_get_impl(m2.clone(), ident.doc_key.clone()))
        .unwrap()
        .unwrap();
    assert_eq!(got.zoom, Some(1.0));

    // 原文档字节未变；数据库只在 app_data_dir 下。
    assert_eq!(std::fs::read(&pdf_path).unwrap(), before);
    assert!(data.join("quire-library.sqlite").exists());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn pdf_reanchor_on_resolve_and_orphan() {
    let dir = temp_dir("reanchor");
    let m2 = Arc::new(M2Backend::open(dir.join("data")).unwrap());
    let ctx = ctx();
    let pdf_path = write_file(&dir, "doc.pdf", &text_pdf("Alpha Hello Quire"));
    let opened = open_doc(&ctx, &pdf_path);
    let ident = runtime()
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    let ann = runtime()
        .block_on(commands_m2_store::annotations_put_impl(
            m2.clone(),
            ident.doc_key.clone(),
            serde_json::json!({
                "kind": "highlight",
                "color": "mist",
                "quote": "Hello Quire",
                "note": "保留",
                "anchor": { "kind":"pdf","page":1,"rects":[[0.1,0.4,0.5,0.2]],"textStart":0,"textEnd":11,"rotation":0 }
            }),
        ))
        .unwrap();

    // 内容变化但 quote 仍在 → reanchored。
    std::fs::write(&pdf_path, text_pdf("Prefix text before Hello Quire")).unwrap();
    let opened2 = open_doc(&ctx, &pdf_path);
    let ident2 = runtime()
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened2.doc_id,
            opened2.rev,
        ))
        .unwrap();
    assert_eq!(ident2.doc_key, ident.doc_key);
    let list = runtime()
        .block_on(commands_m2_store::annotations_list_impl(
            m2.clone(),
            ident.doc_key.clone(),
        ))
        .unwrap();
    assert_eq!(list[0].anchor_state, "reanchored");
    assert!(!list[0].orphaned);

    // quote 被删除 → orphaned，笔记保留。
    std::fs::write(&pdf_path, text_pdf("Goodbye world")).unwrap();
    let opened3 = open_doc(&ctx, &pdf_path);
    runtime()
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened3.doc_id,
            opened3.rev,
        ))
        .unwrap();
    let list = runtime()
        .block_on(commands_m2_store::annotations_list_impl(
            m2.clone(),
            ident.doc_key.clone(),
        ))
        .unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].id, ann.id);
    assert!(list[0].orphaned);
    assert_eq!(list[0].note.as_deref(), Some("保留"));
    let _ = std::fs::remove_dir_all(&dir);
}
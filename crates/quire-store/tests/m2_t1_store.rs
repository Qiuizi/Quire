//! M2-T1 验收测试：迁移与备份、身份匹配 6 条规则、锚点、软删除 / 恢复、重新锚定、
//! Markdown 导出、书签与进度、原子写文件。

use std::path::Path;

use quire_store::annotations::{
    annotations_for_reanchor, delete_annotation, list_annotations, put_annotation,
    restore_annotation, update_reanchor_result, AnnotationInput,
};
use quire_store::atomic_file::{atomic_write, atomic_write_checked};
use quire_store::bookmarks::{delete_bookmark, list_bookmarks, put_bookmark, BookmarkInput};
use quire_store::db::{list_backups, LibraryDb, LATEST_SCHEMA_VERSION};
use quire_store::export_markdown::{
    build_markdown, export_markdown_to_file, ExportOptions,
};
use quire_store::identity::{
    get_document, mark_missing, normalize_path, path_key, resolve_document, ResolveInput,
};
use quire_store::progress::{get_progress, put_progress};
use quire_store::reanchor::{reanchor_office, reanchor_pdf, reanchor_text};
use quire_store::Anchor;

const T0: &str = "2026-12-28T05:00:00.000Z";
const T1: &str = "2026-12-28T06:00:00.000Z";

fn input<'a>(path: &'a str, hash: &'a str, kind: &'a str) -> ResolveInput<'a> {
    ResolveInput {
        canonical_path: path,
        kind,
        blake3_hash: hash,
        size_bytes: 10,
        mtime_ns: 123,
        title: Some("文档"),
        now: T0,
    }
}

fn text_anchor_of(text: &str, quote: &str) -> Anchor {
    let byte = text.find(quote).unwrap();
    let start = text[..byte].chars().count();
    let end = start + quote.chars().count();
    let mut line = 1u32;
    let mut col = 1u32;
    for ch in text.chars().take(start) {
        if ch == '\n' {
            line += 1;
            col = 1;
        } else {
            col += 1;
        }
    }
    Anchor::Text {
        line_start: line,
        col_start: col,
        line_end: line,
        col_end: col + quote.chars().count() as u32,
        char_start: Some(start as u32),
        char_end: Some(end as u32),
        basis: "source".into(),
    }
}

fn annotation_json(anchor: Anchor, quote: &str, color: &str, note: Option<&str>) -> serde_json::Value {
    serde_json::json!({
        "kind": "highlight",
        "color": color,
        "quote": quote,
        "note": note,
        "anchor": anchor,
    })
}

#[test]
fn migration_creates_schema_and_backup_keeps_three() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("quire-library.sqlite");
    let db = LibraryDb::open(&db_path).unwrap();
    assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    db.with_conn(|conn| {
        let n: i64 = conn
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1);
        Ok(())
    })
    .unwrap();
    drop(db);

    // 模拟旧版本：把 user_version 归零，再打开应生成 pre-migrate 备份并幂等迁移。
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.pragma_update(None, "user_version", 0).unwrap();
    }
    let db = LibraryDb::open(&db_path).unwrap();
    assert_eq!(db.schema_version().unwrap(), LATEST_SCHEMA_VERSION);
    db.with_conn(|conn| {
        let n: i64 = conn
            .query_row("SELECT COUNT(*) FROM schema_migrations", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 1, "重复迁移不应重复写入 schema_migrations");
        Ok(())
    })
    .unwrap();
    drop(db);
    let backups = list_backups(&db_path);
    assert!(backups.iter().any(|(_, p)| p.to_string_lossy().contains("pre-migrate")));
    assert_eq!(backups.len(), 1);

    // 连续打开多次，只保留最近 3 份副本。
    for _ in 0..5 {
        let _ = LibraryDb::open(&db_path).unwrap();
    }
    assert_eq!(list_backups(&db_path).len(), 3);
}

#[test]
fn identity_same_path_same_and_changed_hash() {
    let mut db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let a = resolve_document(conn, &input(r"D:\Docs\报告.pdf", "hash-v1", "pdf"))?;
        assert!(a.created);
        assert!(!a.content_changed);
        let b = resolve_document(conn, &input(r"D:\Docs\报告.pdf", "hash-v1", "pdf"))?;
        assert_eq!(a.doc_key, b.doc_key);
        assert!(!b.content_changed && !b.created);

        let c = resolve_document(conn, &input(r"D:\Docs\报告.pdf", "hash-v2", "pdf"))?;
        assert_eq!(a.doc_key, c.doc_key);
        assert!(c.content_changed);
        assert_eq!(c.previous_hash.as_deref(), Some("hash-v1"));
        let doc = get_document(conn, &a.doc_key)?;
        assert_eq!(doc.blake3_hash, "hash-v2");
        let paths: i64 = conn.query_row("SELECT COUNT(*) FROM document_paths WHERE doc_key = ?1", [&a.doc_key], |r| r.get(0)).unwrap();
        assert_eq!(paths, 1);
        Ok(())
    })
    .unwrap();
}

#[test]
fn identity_move_rename_relocates_by_hash() {
    let dir = tempfile::tempdir().unwrap();
    let old_path = dir.path().join("旧名字.md");
    std::fs::write(&old_path, b"hello").unwrap();
    let new_path = dir.path().join("新名字.md");

    let mut db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let a = resolve_document(conn, &input(&old_path.display().to_string(), "hash-same", "markdown"))?;
        // 放一条批注，移动后应还在。
        let ann = put_annotation(
            conn,
            &a.doc_key,
            &AnnotationInput::from_value(&annotation_json(
                Anchor::Text { line_start: 1, col_start: 1, line_end: 1, col_end: 6, char_start: Some(0), char_end: Some(5), basis: "source".into() },
                "hello", "amber", Some("笔记"),
            ))?,
            T0,
        )?;

        std::fs::rename(&old_path, &new_path).unwrap();
        let b = resolve_document(conn, &input(&new_path.display().to_string(), "hash-same", "markdown"))?;
        assert_eq!(b.doc_key, a.doc_key);
        assert_eq!(b.relocated_from.as_deref(), Some(old_path.display().to_string().as_str()));
        assert!(!b.created && !b.content_changed);

        let doc = get_document(conn, &a.doc_key)?;
        assert_eq!(doc.canonical_path, new_path.display().to_string());
        let mut stmt = conn.prepare("SELECT canonical_path FROM document_paths WHERE doc_key = ?1 ORDER BY canonical_path").unwrap();
        let paths: Vec<String> = stmt.query_map([&a.doc_key], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
        assert_eq!(paths.len(), 2, "旧路径进入 document_paths: {paths:?}");
        let list = list_annotations(conn, &a.doc_key)?;
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, ann.id);
        Ok(())
    })
    .unwrap();
}

#[test]
fn identity_copy_creates_new_doc_without_annotations() {
    let dir = tempfile::tempdir().unwrap();
    let path_a = dir.path().join("原件.txt");
    let path_b = dir.path().join("副本.txt");
    std::fs::write(&path_a, b"same bytes").unwrap();
    std::fs::write(&path_b, b"same bytes").unwrap();

    let mut db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let a = resolve_document(conn, &input(&path_a.display().to_string(), "hash-copy", "text"))?;
        put_annotation(
            conn,
            &a.doc_key,
            &AnnotationInput::from_value(&annotation_json(
                Anchor::Text { line_start: 1, col_start: 1, line_end: 1, col_end: 4, char_start: None, char_end: None, basis: "source".into() },
                "same", "mist", None,
            ))?,
            T0,
        )?;
        let b = resolve_document(conn, &input(&path_b.display().to_string(), "hash-copy", "text"))?;
        assert_ne!(b.doc_key, a.doc_key, "原路径仍存在 → 副本新 doc_key");
        assert!(b.created);
        assert!(b.relocated_from.is_none());
        assert!(list_annotations(conn, &b.doc_key)?.is_empty(), "批注不复制到副本");
        assert_eq!(list_annotations(conn, &a.doc_key)?.len(), 1);
        Ok(())
    })
    .unwrap();
}

#[test]
fn windows_path_normalization_is_case_insensitive() {
    assert_eq!(normalize_path(r"\\?\D:\Docs\A.md"), r"D:\Docs\A.md");
    assert_eq!(normalize_path(r"d:/docs//a.md"), r"d:\docs\a.md");
    assert_eq!(normalize_path(r"D:\Docs\"), r"D:\Docs");
    assert_eq!(path_key(r"D:\Docs\A.md"), path_key(r"\\?\d:\docs\a.MD"));

    let mut db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let a = resolve_document(conn, &input(r"D:\Docs\A.md", "h", "markdown"))?;
        let b = resolve_document(conn, &input(r"\\?\d:\docs\a.MD", "h", "markdown"))?;
        assert_eq!(a.doc_key, b.doc_key);
        Ok(())
    })
    .unwrap();
}

#[test]
fn annotations_crud_soft_delete_restore_and_validation() {
    let mut db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let doc = resolve_document(conn, &input(r"D:\Docs\note.md", "h1", "markdown"))?;
        let key = doc.doc_key.clone();

        let created = put_annotation(
            conn,
            &key,
            &AnnotationInput::from_value(&annotation_json(
                text_anchor_of("第一行\n重要的摘录内容\n最后一行", "重要的摘录内容"),
                "重要的摘录内容", "amber", Some("我的笔记"),
            ))?,
            T0,
        )?;
        assert!(!created.id.is_empty());
        assert_eq!(created.color, "amber");
        assert_eq!(created.note.as_deref(), Some("我的笔记"));
        assert_eq!(created.page, None);
        assert!(!created.orphaned);
        assert_eq!(created.anchor_state, "ok");
        assert_eq!(created.created_at, T0);
        // 序列化字段 camelCase。
        let v = serde_json::to_value(&created).unwrap();
        assert_eq!(v["anchorState"], "ok");
        assert_eq!(v["createdAt"], T0);
        assert!(v.get("orphaned").is_some());
        assert_eq!(v["anchor"]["kind"], "text");

        // 颜色 "yellow" 非法。
        let bad = AnnotationInput::from_value(&annotation_json(
            text_anchor_of("abc", "abc"), "abc", "yellow", None,
        ))?;
        let err = put_annotation(conn, &key, &bad, T0).unwrap_err();
        assert_eq!(err.code(), quire_core::ErrorCode::InvalidArgument);

        // 锚点类型与文档不匹配。
        let bad_anchor = AnnotationInput::from_value(&serde_json::json!({
            "kind": "highlight", "color": "amber", "quote": "x",
            "anchor": {"kind":"pdf","page":1,"rects":[]}
        }))?;
        assert_eq!(put_annotation(conn, &key, &bad_anchor, T0).unwrap_err().code(), quire_core::ErrorCode::InvalidArgument);

        // 更新（带 id）保留 createdAt。
        let mut upd = serde_json::to_value(&created).unwrap();
        upd["note"] = serde_json::json!("改过的笔记");
        upd["color"] = serde_json::json!("sage");
        let updated = put_annotation(conn, &key, &AnnotationInput::from_value(&upd)?, T1)?;
        assert_eq!(updated.id, created.id);
        assert_eq!(updated.note.as_deref(), Some("改过的笔记"));
        assert_eq!(updated.created_at, T0);
        assert_eq!(updated.updated_at, T1);

        // 软删除 → 列表不含；restore → 重新出现且内容不变。
        delete_annotation(conn, &key, &created.id, T1)?;
        assert!(list_annotations(conn, &key)?.is_empty());
        assert_eq!(delete_annotation(conn, &key, &created.id, T1).unwrap_err().code(), quire_core::ErrorCode::NotFound);
        let restored = restore_annotation(conn, &key, &created.id, T1)?;
        assert_eq!(restored.note.as_deref(), Some("改过的笔记"));
        assert_eq!(list_annotations(conn, &key)?.len(), 1);

        // 不存在的 doc_key / 批注 → NOT_FOUND。
        assert_eq!(list_annotations(conn, "missing").unwrap_err().code(), quire_core::ErrorCode::NotFound);
        assert_eq!(restore_annotation(conn, &key, "nope", T1).unwrap_err().code(), quire_core::ErrorCode::NotFound);
        Ok(())
    })
    .unwrap();
}

#[test]
fn reanchor_updates_or_orphans_but_never_deletes() {
    let mut db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let v1 = "第一段\n这里有一段重要的摘录文字。\n结尾";
        let doc = resolve_document(conn, &input(r"D:\Docs\a.md", "h-v1", "markdown"))?;
        let key = doc.doc_key.clone();
        let a = put_annotation(
            conn,
            &key,
            &AnnotationInput::from_value(&annotation_json(text_anchor_of(v1, "重要的摘录文字"), "重要的摘录文字", "amber", Some("保留的笔记")))?,
            T0,
        )?;

        // 文档内容变化（前面插入一行）。
        let v2 = "新增的开头。\n第一段\n这里有一段重要的摘录文字。\n结尾";
        let out = resolve_document(conn, &input(r"D:\Docs\a.md", "h-v2", "markdown"))?;
        assert!(out.content_changed);
        assert_eq!(out.doc_key, key);

        let items = annotations_for_reanchor(conn, &key)?;
        assert_eq!(items.len(), 1);
        let r = reanchor_text(items[0].anchor.as_ref().unwrap(), &items[0].quote, None, None, v2);
        assert_eq!(r.state, "reanchored");
        update_reanchor_result(conn, &items[0].id, r.anchor.as_ref(), r.state, "h-v2")?;
        let after = list_annotations(conn, &key)?;
        assert_eq!(after[0].anchor_state, "reanchored");
        match after[0].anchor.as_ref().unwrap() {
            Anchor::Text { line_start, char_start, .. } => {
                assert_eq!(*line_start, 3);
                assert_eq!(*char_start, Some(v2[..v2.find("重要的摘录文字").unwrap()].chars().count() as u32));
            }
            _ => panic!(),
        }

        // 再改一次，把 quote 删掉 → orphaned，笔记保留。
        let v3 = "完全替换成别的内容";
        let out2 = resolve_document(conn, &input(r"D:\Docs\a.md", "h-v3", "markdown"))?;
        assert!(out2.content_changed);
        let items = annotations_for_reanchor(conn, &key)?;
        let r = reanchor_text(items[0].anchor.as_ref().unwrap(), &items[0].quote, None, None, v3);
        assert_eq!(r.state, "orphaned");
        update_reanchor_result(conn, &items[0].id, r.anchor.as_ref(), r.state, "h-v3")?;
        let after = list_annotations(conn, &key)?;
        assert_eq!(after.len(), 1);
        assert!(after[0].orphaned);
        assert_eq!(after[0].anchor_state, "orphaned");
        assert_eq!(after[0].note.as_deref(), Some("保留的笔记"));
        let _ = a;
        Ok(())
    })
    .unwrap();
}

#[test]
fn mark_missing_keeps_annotations() {
    let mut db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let doc = resolve_document(conn, &input(r"D:\Docs\gone.pdf", "h-pdf", "pdf"))?;
        put_annotation(
            conn,
            &doc.doc_key,
            &AnnotationInput::from_value(&serde_json::json!({
                "kind": "highlight", "color": "lotus", "quote": "摘录",
                "anchor": {"kind":"pdf","page":1,"rects":[[0.1,0.2,0.3,0.05]],"textStart":0,"textEnd":2,"rotation":0}
            }))?,
            T0,
        )?;
        mark_missing(conn, &doc.doc_key)?;
        let row = get_document(conn, &doc.doc_key)?;
        assert!(row.missing);
        assert_eq!(list_annotations(conn, &doc.doc_key)?.len(), 1);
        Ok(())
    })
    .unwrap();
}

#[test]
fn export_markdown_file_is_deterministic_and_protects_target() {
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("文档标题.pdf");
    std::fs::write(&original, b"%PDF-1.4 original bytes").unwrap();
    let before = std::fs::read(&original).unwrap();

    let mut db = LibraryDb::open_in_memory().unwrap();
    let key = db
        .with_conn(|conn| {
            let doc = resolve_document(conn, &input(&original.display().to_string(), "h-export", "pdf"))?;
            let key = doc.doc_key.clone();
            put_annotation(
                conn,
                &key,
                &AnnotationInput::from_value(&serde_json::json!({
                    "kind":"highlight","color":"amber","quote":"摘录原文","note":"笔记内容",
                    "anchor":{"kind":"pdf","page":3,"rects":[[0.1,0.2,0.3,0.05]],"textStart":0,"textEnd":4,"rotation":0}
                }))?,
                T0,
            )?;
            put_annotation(
                conn,
                &key,
                &AnnotationInput::from_value(&serde_json::json!({
                    "kind":"underline","color":"mist","quote":"另一条摘录",
                    "anchor":{"kind":"pdf","page":7,"rects":[[0.1,0.2,0.3,0.05]],"textStart":0,"textEnd":5,"rotation":0}
                }))?,
                T0,
            )?;
            Ok(key)
        })
        .unwrap();
    let annotations = db.with_conn(|conn| list_annotations(conn, &key)).unwrap();

    let opts = ExportOptions {
        title: "文档标题",
        file_name: "文档标题.pdf",
        kind: "pdf",
        export_time: "2026-12-28 13:40",
        filtered: false,
        ids: None,
        group_for: None,
    };
    let built = build_markdown(&annotations, &opts);
    assert_eq!(
        built.text,
        "# 《文档标题》摘录\n\n> 来源：文档标题.pdf · 导出时间 2026-12-28 13:40\n\n## 第 3 页\n\n- 摘录原文（暖琥珀）\n  - 笔记：笔记内容\n\n## 第 7 页\n\n- 另一条摘录（雾青蓝）\n"
    );

    let target = dir.path().join("导出.md");
    let r1 = export_markdown_to_file(&annotations, &opts, &target, false).unwrap();
    assert_eq!(r1.annotation_count, 2);
    assert_eq!(r1.bytes, built.text.len());
    let first = std::fs::read(&target).unwrap();
    assert_eq!(first, built.text.as_bytes());
    assert!(!first.starts_with(&[0xEF, 0xBB, 0xBF]), "UTF-8 无 BOM");
    assert!(!first.contains(&b'\r'));

    // 目标已存在且未允许覆盖 → TARGET_EXISTS。
    let err = export_markdown_to_file(&annotations, &opts, &target, false).unwrap_err();
    assert_eq!(err.code(), quire_core::ErrorCode::TargetExists);
    // 允许覆盖：内容逐字节一致（确定性）。
    export_markdown_to_file(&annotations, &opts, &target, true).unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), first);

    // 导出绝不修改原文档。
    assert_eq!(std::fs::read(&original).unwrap(), before);
}

#[test]
fn bookmarks_and_progress_roundtrip() {
    let mut db = LibraryDb::open_in_memory().unwrap();
    db.with_conn(|conn| {
        let doc = resolve_document(conn, &input(r"D:\Docs\a.pdf", "h-bm", "pdf"))?;
        let key = doc.doc_key.clone();
        let bm = put_bookmark(
            conn,
            &key,
            &BookmarkInput::from_value(&serde_json::json!({
                "label": "第三章",
                "anchor": {"kind":"pdf","page":3,"rects":[]}
            }))?,
            T0,
        )?;
        assert_eq!(bm.label.as_deref(), Some("第三章"));
        assert_eq!(list_bookmarks(conn, &key)?.len(), 1);
        delete_bookmark(conn, &key, &bm.id)?;
        assert_eq!(delete_bookmark(conn, &key, &bm.id).unwrap_err().code(), quire_core::ErrorCode::NotFound);

        assert!(get_progress(conn, &key)?.is_none());
        let p = put_progress(conn, &key, &serde_json::json!({"kind":"pdf","page":5,"rects":[]}), Some(0.4), Some(1.25), T0)?;
        assert_eq!(p.progress, Some(0.4));
        assert_eq!(p.zoom, Some(1.25));
        let got = get_progress(conn, &key)?.unwrap();
        assert_eq!(got.locator.as_ref().and_then(|a| a.page()), Some(5));
        assert_eq!(get_progress(conn, "missing").unwrap_err().code(), quire_core::ErrorCode::NotFound);
        Ok(())
    })
    .unwrap();
}

#[test]
fn atomic_write_and_target_exists() {
    let dir = tempfile::tempdir().unwrap();
    let target = dir.path().join("out.txt");
    atomic_write(&target, b"one").unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), b"one");
    let err = atomic_write_checked(&target, b"two", false).unwrap_err();
    assert_eq!(err.code(), quire_core::ErrorCode::TargetExists);
    assert_eq!(std::fs::read(&target).unwrap(), b"one");
    atomic_write_checked(&target, b"two", true).unwrap();
    assert_eq!(std::fs::read(&target).unwrap(), b"two");
    // 失败时不留临时文件。
    let leftover: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name() != "out.txt")
        .collect();
    assert!(leftover.is_empty(), "不应残留临时文件");
}

#[test]
fn office_reanchor_keeps_state_when_text_unavailable() {
    let anchor = Anchor::Docx { part: "word/document.xml".into(), paragraph_index: 2, char_start: None, char_end: None };
    assert!(reanchor_office(&anchor, "某句话", None).is_none());
    let found = reanchor_office(&anchor, "某句话", Some("段落一\n某句话在这里")).unwrap();
    assert_eq!(found.state, "reanchored");
    let gone = reanchor_office(&anchor, "不存在", Some("别的段落")).unwrap();
    assert_eq!(gone.state, "orphaned");
    let pdf_anchor = Anchor::Pdf { page: 1, rects: vec![], text_start: None, text_end: None, rotation: None };
    assert_eq!(reanchor_pdf(&pdf_anchor, "x", None, None, &[]).state, "orphaned");
    assert_eq!(
        reanchor_text(&pdf_anchor, "x", None, None, "x").state,
        "ok"
    );
    let _ = Path::new(".");
}
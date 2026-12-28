//! M3-T5 Tauri 层验收：CSV 会话命令、覆盖租约/指纹、FTS5 CsvAnchor、批注导出按行、
//! 代码文件识别/安全编辑复用/大文件降级与 FTS TextAnchor。

use std::sync::Arc;
use std::time::Duration;

use quire_core::QuireLimits;
use quire_store::csv_doc::{CsvEditStore, CsvOpenOptions, CsvPatch};
use quire_store::m3_lease::EditLeaseManager;
use quire_store::Anchor;

use crate::commands_m2_edit;
use crate::commands_m2_search;
use crate::commands_m2_store;
use crate::commands_m3_csv;
use crate::commands_m3_library;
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

fn temp_dir(tag: &str) -> std::path::PathBuf {
    let p = std::env::temp_dir().join(format!("quire-m3-csv-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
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
fn csv_commands_fts_annotation_grouping_and_overwrite_lease() {
    let dir = temp_dir("e2e");
    let ctx = ctx();
    let rt = runtime();
    let m2 = Arc::new(M2Backend::open_with_ctx(dir.join("data"), ctx.clone()).unwrap());
    let path = dir.join("销售.csv");
    std::fs::write(
        &path,
        "编号,名称,备注\n00123,苹果,\n00234,独角兽笔记,重要\n00345,香蕉,\n",
    )
    .unwrap();
    let path_str = path.display().to_string();
    let opened = open_doc(&ctx, &path_str);
    assert_eq!(opened.kind, "csv");
    let id = rt
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(id.kind, "csv");

    let store = Arc::new(CsvEditStore::default());
    let open = rt
        .block_on(commands_m3_csv::csv_open_impl(
            ctx.clone(),
            m2.clone(),
            store.clone(),
            opened.doc_id,
            opened.rev,
            None,
            None,
            None,
        ))
        .unwrap();
    assert_eq!(open.row_count, 4);
    assert_eq!(open.column_count, 3);
    assert_eq!(open.delimiter, ",");
    assert_eq!(open.encoding, "UTF-8");
    assert!(open.editable);
    let open_json = serde_json::to_value(&open).unwrap();
    assert_eq!(open_json["sessionId"], open.session_id);
    assert_eq!(open_json["delimiterDetected"], true);
    assert_eq!(open_json["rowCount"], 4);

    let win = rt
        .block_on(commands_m3_csv::csv_read_window_impl(
            store.clone(),
            open.session_id.clone(),
            1,
            2,
            None,
            None,
        ))
        .unwrap();
    assert_eq!(win.row_start, 1);
    assert_eq!(win.rows[0], vec!["00123", "苹果", ""]);
    assert_eq!(win.rows[1], vec!["00234", "独角兽笔记", "重要"]);

    let patched = rt
        .block_on(commands_m3_csv::csv_apply_patches_impl(
            store.clone(),
            open.session_id.clone(),
            vec![
                CsvPatch { row: 1, col: 2, value: Some("已核".into()), clear: None },
                CsvPatch { row: 3, col: 2, value: None, clear: Some(true) },
            ],
        ))
        .unwrap();
    assert_eq!(patched.applied, 2);
    let out = dir.join("销售-副本.csv");
    let saved = rt
        .block_on(commands_m3_csv::csv_save_as_impl(
            store.clone(),
            open.session_id.clone(),
            out.display().to_string(),
            None,
        ))
        .unwrap();
    assert!(saved.validated);
    assert!(saved.backup_path.is_none());
    let text = std::fs::read_to_string(&out).unwrap();
    assert!(text.contains("编号,名称,备注\n00123,苹果,已核\n00234,独角兽笔记,重要\n00345,香蕉,\n"));

    // 覆盖：错误租约被编辑租约拦截；正常租约写回并备份。
    let leases = Arc::new(EditLeaseManager::new());
    let lease = leases.acquire(&id.doc_key, "holder-a", false).unwrap().result;
    assert!(lease.granted);
    let err = rt
        .block_on(commands_m3_csv::csv_overwrite_impl(
            m2.clone(),
            store.clone(),
            leases.clone(),
            open.session_id.clone(),
            open.fingerprint.clone(),
            Some("wrong-lease".into()),
        ))
        .unwrap_err();
    assert!(matches!(err, quire_core::AppError::EditLeaseConflict { .. }));
    let over = rt
        .block_on(commands_m3_csv::csv_overwrite_impl(
            m2.clone(),
            store.clone(),
            leases.clone(),
            open.session_id.clone(),
            open.fingerprint.clone(),
            lease.lease_id.clone(),
        ))
        .unwrap();
    assert!(over.backup_path.is_some());
    let after = rt
        .block_on(commands_m3_csv::csv_read_window_impl(store.clone(), open.session_id.clone(), 1, 1, None, None))
        .unwrap();
    assert_eq!(after.rows[0][2], "已核");

    // FTS5：等待队列空闲后中文命中，位置标签为行号，locator 为 0 基 CsvAnchor。
    assert!(m2.queue.wait_idle(Duration::from_secs(10)), "CSV 索引应完成");
    let search = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "独角兽笔记".into(),
            Some("fulltext".into()),
            None,
            "req-csv".into(),
        ))
        .unwrap();
    let hit = search
        .fulltext
        .iter()
        .find(|h| h.doc_key == id.doc_key)
        .expect("应命中 CSV 行块");
    assert_eq!(hit.kind, "csv");
    assert_eq!(hit.location_label, "第 1 行");
    match hit.locator.as_ref().unwrap() {
        Anchor::Csv { row, col, row_end, .. } => {
            assert_eq!(*row, 0);
            assert_eq!(*col, 0);
            assert_eq!(*row_end, Some(3));
        }
        other => panic!("期望 CsvAnchor，实际 {other:?}"),
    }

    // 侧车批注接受 CsvAnchor；导出按「第 N 行」分组。
    rt.block_on(commands_m2_store::annotations_put_impl(
        m2.clone(),
        id.doc_key.clone(),
        serde_json::json!({
            "kind": "highlight", "color": "amber", "quote": "独角兽笔记", "note": "重点",
            "anchor": {"kind": "csv", "row": 2, "col": 1}
        }),
    ))
    .unwrap();
    let md_path = dir.join("摘录.md");
    let exported = rt
        .block_on(commands_m2_store::annotations_export_markdown_impl(
            m2.clone(),
            id.doc_key.clone(),
            None,
            md_path.display().to_string(),
            None,
            None,
        ))
        .unwrap();
    assert_eq!(exported.annotation_count, 1);
    let md = std::fs::read_to_string(&md_path).unwrap();
    assert!(md.contains("## 第 3 行"), "导出应按 1 基行号分组: {md}");
    assert!(md.contains("独角兽笔记"));

    // 书库预览前若干行
    let preview = rt
        .block_on(commands_m3_library::library_preview_impl(
            m2.clone(),
            id.doc_key.clone(),
            Some(3),
        ))
        .unwrap();
    assert_eq!(preview.kind, "csv");
    assert_eq!(preview.rows.len(), 3);
    assert_eq!(preview.rows[2][1], "独角兽笔记");

    rt.block_on(commands_m3_csv::csv_close_impl(store.clone(), open.session_id.clone())).unwrap();
    assert!(matches!(
        rt.block_on(commands_m3_csv::csv_read_window_impl(store.clone(), open.session_id, 0, 1, None, None)),
        Err(quire_core::AppError::NotFound { .. })
    ));
}

#[test]
fn code_detect_edit_reuse_fts_text_anchor_and_large_file_guard() {
    let dir = temp_dir("code");
    let ctx = ctx();
    let rt = runtime();
    let m2 = Arc::new(M2Backend::open_with_ctx(dir.join("data"), ctx.clone()).unwrap());
    let path = dir.join("demo.py");
    let mut bytes = vec![0xEF, 0xBB, 0xBF];
    bytes.extend_from_slice("def hello():\r\n    return \"山湖代码标记\"\r\nend\r\n".as_bytes());
    std::fs::write(&path, &bytes).unwrap();
    let opened = open_doc(&ctx, &path.display().to_string());
    assert_eq!(opened.kind, "code");
    let id = rt
        .block_on(commands_m2_store::document_resolve_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(id.kind, "code");

    let det = rt
        .block_on(commands_m3_csv::code_detect_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(det.language.as_deref(), Some("python"));
    assert_eq!(det.language_name.as_deref(), Some("Python"));
    assert_eq!(det.line_count, 3);
    assert!(!det.large_file);
    assert!(det.editable);
    assert!(det.read_only_reason.is_none());

    let for_edit = rt
        .block_on(commands_m2_edit::read_text_for_edit_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    assert_eq!(for_edit.language.as_deref(), Some("python"));
    assert!(!for_edit.large_file);
    assert_eq!(for_edit.encoding, "UTF-8");
    assert!(for_edit.bom);
    assert_eq!(for_edit.newline, "crlf");
    assert!(!for_edit.read_only);

    rt.block_on(commands_m2_edit::draft_put_impl(
        m2.clone(),
        id.doc_key.clone(),
        for_edit.text.clone(),
        for_edit.fingerprint.clone(),
    ))
    .unwrap();
    let edited = for_edit.text.replace("山湖代码标记", "已编辑代码标记");
    let saved = rt
        .block_on(commands_m2_edit::save_text_document_impl(
            ctx.clone(),
            m2.clone(),
            opened.doc_id,
            opened.rev,
            edited,
            None,
            None,
            for_edit.fingerprint.clone(),
            None,
        ))
        .unwrap();
    assert!(saved.draft_cleared);
    let written = std::fs::read(&path).unwrap();
    assert_eq!(&written[..3], &[0xEF, 0xBB, 0xBF]);
    let text = String::from_utf8(written[3..].to_vec()).unwrap();
    assert!(text.contains("\r\n"));
    assert!(text.contains("已编辑代码标记"));
    // 保存后重新解析文档身份，提交新哈希给后台索引队列。
    rt.block_on(commands_m2_store::document_resolve_impl(
        ctx.clone(),
        m2.clone(),
        opened.doc_id,
        opened.rev,
    ))
    .unwrap();

    assert!(m2.queue.wait_idle(Duration::from_secs(10)), "代码索引应完成");
    let search = rt
        .block_on(commands_m2_search::library_search_impl(
            m2.clone(),
            "山湖代码标记".into(),
            Some("fulltext".into()),
            None,
            "req-code".into(),
        ))
        .unwrap();
    let hit = search
        .fulltext
        .iter()
        .find(|h| h.doc_key == id.doc_key)
        .expect("应命中代码文本");
    assert_eq!(hit.kind, "code");
    assert!(matches!(hit.locator, Some(Anchor::Text { .. })), "代码文件应使用 TextAnchor: {:?}", hit.locator);

    let preview = rt
        .block_on(commands_m3_library::library_preview_impl(
            m2.clone(),
            id.doc_key.clone(),
            Some(3),
        ))
        .unwrap();
    assert_eq!(preview.kind, "code");
    assert_eq!(preview.language.as_deref(), Some("python"));
    assert!(preview.lines.iter().any(|l| l.contains("已编辑代码标记")));

    // 超 5 MB 代码文件：降级只读（仍返回 language / largeFile）。
    let big = dir.join("huge.rs");
    std::fs::write(&big, vec![b'a'; 5 * 1024 * 1024 + 1]).unwrap();
    let big_opened = open_doc(&ctx, &big.display().to_string());
    let big_det = rt
        .block_on(commands_m3_csv::code_detect_impl(
            ctx.clone(),
            m2.clone(),
            big_opened.doc_id,
            big_opened.rev,
        ))
        .unwrap();
    assert!(big_det.large_file);
    assert!(!big_det.editable);
    assert_eq!(big_det.read_only_reason.as_deref(), Some("largeFile"));
    let big_edit = rt
        .block_on(commands_m2_edit::read_text_for_edit_impl(
            ctx.clone(),
            m2.clone(),
            big_opened.doc_id,
            big_opened.rev,
        ))
        .unwrap();
    assert!(big_edit.large_file);
    assert!(big_edit.read_only);
    assert_eq!(big_edit.language.as_deref(), Some("rust"));

    // 直接 store 打开 CSV 并验证强制重新打开选项（显式分号 + hasHeader=false）。
    let custom = dir.join("custom.csv");
    std::fs::write(&custom, "x|y\n1|2\n").unwrap();
    let st = CsvEditStore::default();
    let r = st
        .open(
            "k",
            &custom,
            CsvOpenOptions {
                delimiter: Some("|".into()),
                encoding: Some("UTF-8".into()),
                has_header: Some(false),
            },
        )
        .unwrap();
    assert_eq!(r.delimiter, "|");
    assert!(!r.delimiter_detected);
    assert!(!r.has_header);
    assert_eq!(r.column_count, 2);
}
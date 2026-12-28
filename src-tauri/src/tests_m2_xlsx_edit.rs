//! M2-T6 Tauri 层验收：XLSX 会话打开 / 窗口读取 / 批量补丁 / 另存为 / 覆盖 / 关闭。

use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use quire_core::{ErrorCode, QuireLimits};
use quire_office_meta::xlsx_edit::{XlsxEditStore, XlsxPatch};

use crate::commands_m2_xlsx_edit;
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
    let p = std::env::temp_dir().join(format!("quire-m2-xlsx-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn simple_xlsx() -> Vec<u8> {
    let mut book = umya_spreadsheet::new_file();
    let sheet = book.sheet_mut(0).unwrap();
    sheet.set_name("数据表");
    sheet.cell_mut("A1").set_value_string("姓名");
    sheet.cell_mut("B1").set_value_string("分数");
    sheet.cell_mut("A2").set_value_string("张三");
    sheet.cell_mut("B2").set_value_number(90.0);
    sheet.cell_mut("B3").set_formula("SUM(B2:B2)");
    let style = sheet.style_mut("B2");
    style.font_mut().set_bold(true);
    style.number_format_mut().set_format_code("0.00");
    let mut buf = Cursor::new(Vec::new());
    umya_spreadsheet::writer::xlsx::write_writer(&book, &mut buf).unwrap();
    buf.into_inner()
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
fn xlsx_edit_flow_via_commands() {
    let dir = temp_dir("flow");
    let data = dir.join("data");
    let m2 = Arc::new(M2Backend::open(&data).unwrap());
    let ctx = ctx();
    let store = Arc::new(XlsxEditStore::new());
    let path = dir.join("表格.xlsx");
    let bytes = simple_xlsx();
    std::fs::write(&path, &bytes).unwrap();
    let path_str = path.display().to_string();
    let opened = open_doc(&ctx, &path_str);

    let rt = runtime();
    let session = rt
        .block_on(commands_m2_xlsx_edit::xlsx_edit_open_impl(
            ctx.clone(),
            m2.clone(),
            store.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap();
    // 序列化字段 camelCase
    let sjson = serde_json::to_value(&session).unwrap();
    assert_eq!(sjson["sheets"][0]["name"], "数据表");
    assert_eq!(sjson["overwriteRecommended"], true);
    assert_eq!(sjson["editable"], true);
    assert!(sjson.get("sessionId").is_some());
    assert!(sjson.get("readOnlyReason").is_some());
    assert_eq!(session.fingerprint.len(), 64);

    // 窗口读取
    let win = rt
        .block_on(commands_m2_xlsx_edit::xlsx_read_window_impl(
            store.clone(),
            session.session_id.clone(),
            0,
            0,
            4,
            0,
            2,
        ))
        .unwrap();
    let wjson = serde_json::to_value(&win).unwrap();
    assert_eq!(wjson["sheetIndex"], 0);
    assert_eq!(wjson["rowStart"], 0);
    assert_eq!(wjson["cells"][0][0]["valueType"], "string");
    assert_eq!(wjson["cells"][1][1]["style"]["bold"], true);
    assert_eq!(wjson["cells"][2][1]["formula"], "SUM(B2:B2)");

    // 补丁 JSON 契约（kind tag + camelCase 字段）
    let patch_json = serde_json::json!({
        "kind": "string", "sheetIndex": 0, "address": "A4", "value": "备注"
    });
    let patch: XlsxPatch = serde_json::from_value(patch_json.clone()).unwrap();
    assert_eq!(serde_json::to_value(&patch).unwrap(), patch_json);
    let result = rt
        .block_on(commands_m2_xlsx_edit::xlsx_apply_patches_impl(
            store.clone(),
            session.session_id.clone(),
            vec![
                patch,
                XlsxPatch::Number {
                    sheet_index: 0,
                    address: "B4".into(),
                    value: 7.0,
                },
            ],
        ))
        .unwrap();
    assert_eq!(result.applied, 2);
    let changed = serde_json::to_value(&result).unwrap();
    assert_eq!(changed["changed"][0]["address"], "A4");
    assert_eq!(changed["changed"][1]["value"], 7.0);

    // 另存为
    let target = dir.join("表格-已编辑.xlsx");
    let saved = rt
        .block_on(commands_m2_xlsx_edit::xlsx_save_as_impl(
            store.clone(),
            session.session_id.clone(),
            target.display().to_string(),
            None,
        ))
        .unwrap();
    assert!(saved.validated);
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    assert!(target.exists());

    // 覆盖：错误指纹 -> CONFLICT；正确指纹 -> 成功并写备份与 selfWrite 记录
    let err = rt
        .block_on(commands_m2_xlsx_edit::xlsx_overwrite_impl(
            m2.clone(),
            store.clone(),
            session.session_id.clone(),
            "0".repeat(64),
            None,
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::Conflict);
    let res = rt
        .block_on(commands_m2_xlsx_edit::xlsx_overwrite_impl(
            m2.clone(),
            store.clone(),
            session.session_id.clone(),
            session.fingerprint.clone(),
            None,
        ))
        .unwrap();
    let backup = res.backup_path.expect("覆盖应生成备份");
    assert!(Path::new(&backup).exists());
    assert!(backup.contains("backups"));
    assert_eq!(std::fs::read(&backup).unwrap(), bytes);
    assert_ne!(res.fingerprint, session.fingerprint);

    // 关闭后调用 -> NOT_FOUND
    rt.block_on(commands_m2_xlsx_edit::xlsx_edit_close_impl(
        store.clone(),
        session.session_id.clone(),
    ))
    .unwrap();
    let err = rt
        .block_on(commands_m2_xlsx_edit::xlsx_read_window_impl(
            store.clone(),
            session.session_id.clone(),
            0,
            0,
            1,
            0,
            1,
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::NotFound);
}

#[test]
fn xlsx_edit_rejects_non_xlsx_and_encrypted() {
    let dir = temp_dir("reject");
    let data = dir.join("data");
    let m2 = Arc::new(M2Backend::open(&data).unwrap());
    let ctx = ctx();
    let store = Arc::new(XlsxEditStore::new());
    let rt = runtime();

    // 伪装成 .xlsx 的加密容器（CFB 魔数）
    let mut cfb = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    cfb.extend_from_slice(&[0u8; 256]);
    let enc = dir.join("加密.xlsx");
    std::fs::write(&enc, &cfb).unwrap();
    let opened = open_doc(&ctx, &enc.display().to_string());
    let err = rt
        .block_on(commands_m2_xlsx_edit::xlsx_edit_open_impl(
            ctx.clone(),
            m2.clone(),
            store.clone(),
            opened.doc_id,
            opened.rev,
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::UnsupportedFormat);
}
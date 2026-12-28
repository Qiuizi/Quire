//! M2-T6 集成测试：XLSX 轻量单元格编辑后端。

use std::io::{Cursor, Read, Write};
use std::path::Path;

use calamine::{Data, Reader};
use quire_core::ErrorCode;
use quire_office_meta::limits::OfficeLimits;
use quire_office_meta::xlsx_edit::{
    apply_patches, build_window, cell_get, fingerprint_hex, overwrite, save_as, scan_warnings,
    XlsxEditStore, XlsxPatch,
};

fn buf_book<F: FnOnce(&mut umya_spreadsheet::Workbook)>(build: F) -> Vec<u8> {
    let mut book = umya_spreadsheet::new_file();
    build(&mut book);
    let mut buf = Cursor::new(Vec::new());
    umya_spreadsheet::writer::xlsx::write_writer(&book, &mut buf).unwrap();
    buf.into_inner()
}

fn simple_book() -> Vec<u8> {
    buf_book(|book| {
        let sheet = book.sheet_mut(0).unwrap();
        sheet.set_name("数据表");
        sheet.cell_mut("A1").set_value_string("姓名");
        sheet.cell_mut("B1").set_value_string("分数");
        sheet.cell_mut("A2").set_value_string("张三");
        sheet.cell_mut("B2").set_value_number(90.0);
        sheet.cell_mut("A3").set_value_string("李四");
        sheet.cell_mut("B3").set_value_number(85.0);
        sheet.cell_mut("B4").set_formula("SUM(B2:B3)");
        sheet.cell_mut("C1").set_value_bool(true);
        let style = sheet.style_mut("B2");
        style.font_mut().set_bold(true).set_italic(true);
        style
            .number_format_mut()
            .set_format_code("0.00");
        style
            .alignment_mut()
            .set_horizontal(umya_spreadsheet::structs::HorizontalAlignmentValues::Center);
    })
}

fn write_tmp(dir: &Path, name: &str, bytes: &[u8]) -> std::path::PathBuf {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path
}

fn open_book(store: &XlsxEditStore, path: &Path, bytes: &[u8]) -> String {
    store
        .open("doc-key", path, bytes, &OfficeLimits::default())
        .unwrap()
        .session_id
}

/// 往已有 xlsx zip 中追加条目（用 Deflated 重打包全部条目）。
fn inject_zip_entries(base: &[u8], extra: &[(&str, &[u8])]) -> Vec<u8> {
    let mut archive = zip::ZipArchive::new(Cursor::new(base.to_vec())).unwrap();
    let mut out = Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut out);
        let options: zip::write::SimpleFileOptions = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for i in 0..archive.len() {
            let mut entry = archive.by_index(i).unwrap();
            let name = entry.name().to_string();
            let mut data = Vec::new();
            entry.read_to_end(&mut data).unwrap();
            writer.start_file(name, options).unwrap();
            writer.write_all(&data).unwrap();
        }
        for (name, data) in extra {
            writer.start_file(*name, options).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    }
    out.into_inner()
}

fn all_cell_values(bytes: &[u8]) -> Vec<(String, Vec<((u32, u32), String)>)> {
    let mut wb = calamine::open_workbook_auto_from_rs(Cursor::new(bytes.to_vec())).unwrap();
    let names = wb.sheet_names();
    let mut out = Vec::new();
    for name in names {
        let range = wb.worksheet_range(&name).unwrap();
        let mut cells = Vec::new();
        let (br, bc) = range.start().unwrap_or((0, 0));
        for (ri, row) in range.rows().enumerate() {
            for (ci, cell) in row.iter().enumerate() {
                if !matches!(cell, Data::Empty) {
                    cells.push(((br + ri as u32, bc + ci as u32), format!("{cell:?}")));
                }
            }
        }
        out.push((name, cells));
    }
    out
}

#[test]
fn open_session_matches_t3_sheets_and_serializes() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = simple_book();
    let path = write_tmp(dir.path(), "样本.xlsx", &bytes);
    let store = XlsxEditStore::new();
    let session = store
        .open("doc-key", &path, &bytes, &OfficeLimits::default())
        .unwrap();
    assert!(!session.session_id.is_empty());
    assert_eq!(session.fingerprint.len(), 64);
    assert_eq!(session.fingerprint, fingerprint_hex(&bytes));
    assert_eq!(session.sheets.len(), 1);
    assert_eq!(session.sheets[0].name, "数据表");
    assert!(session.warnings.is_empty());
    assert!(session.overwrite_recommended);
    assert!(session.editable);
    // 与 T3 extract_xlsx 的 sheets 一致
    let t3 = quire_office_meta::extract_xlsx(&bytes, &OfficeLimits::default()).unwrap();
    assert_eq!(session.sheets, t3.sheets);
    // 序列化为 camelCase
    let json = serde_json::to_value(&session).unwrap();
    assert!(json.get("sessionId").is_some());
    assert!(json.get("overwriteRecommended").is_some());
    assert!(json.get("sheets").is_some());
}

#[test]
fn window_read_values_formula_style_and_limit() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = simple_book();
    let path = write_tmp(dir.path(), "样本.xlsx", &bytes);
    let store = XlsxEditStore::new();
    let sid = open_book(&store, &path, &bytes);

    let win = build_window(&store, &sid, 0, 0, 5, 0, 3).unwrap();
    assert_eq!(win.cells.len(), 5);
    assert_eq!(win.cells[0].len(), 3);
    assert_eq!(win.cells[0][0].address, "A1");
    assert_eq!(win.cells[0][0].value_type, "string");
    assert_eq!(win.cells[0][0].value, serde_json::json!("姓名"));
    assert_eq!(win.cells[0][0].display, "姓名");
    // 数字 + 样式
    let b2 = &win.cells[1][1];
    assert_eq!(b2.address, "B2");
    assert_eq!(b2.value_type, "number");
    assert_eq!(b2.value, serde_json::json!(90.0));
    let style = b2.style.as_ref().expect("B2 应有样式");
    assert!(style.bold);
    assert!(style.italic);
    assert_eq!(style.number_format.as_deref(), Some("0.00"));
    assert_eq!(style.horizontal_align.as_deref(), Some("center"));
    // 布尔
    let c1 = &win.cells[0][2];
    assert_eq!(c1.value_type, "bool");
    assert_eq!(c1.value, serde_json::json!(true));
    // 公式
    let b4 = &win.cells[3][1];
    assert_eq!(b4.formula.as_deref(), Some("SUM(B2:B3)"));
    // 空单元格
    assert_eq!(win.cells[4][0].value_type, "empty");
    assert_eq!(win.cells[4][0].value, serde_json::Value::Null);

    // 单格读取
    let single = cell_get(&store, &sid, 0, "B4").unwrap();
    assert_eq!(single, *b4);

    // 窗口超上限：100 × 300 = 30000 > 20000
    let err = build_window(&store, &sid, 0, 0, 100, 0, 300).unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);
    // 非法地址
    let err = cell_get(&store, &sid, 0, "A0").unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);
}

#[test]
fn batch_patches_and_invalid_batch_is_atomic() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = simple_book();
    let path = write_tmp(dir.path(), "样本.xlsx", &bytes);
    let before_fp = fingerprint_hex(&std::fs::read(&path).unwrap());
    let store = XlsxEditStore::new();
    let sid = open_book(&store, &path, &bytes);

    // 一批里含非法地址：整批不生效
    let err = apply_patches(
        &store,
        &sid,
        &[
            XlsxPatch::String {
                sheet_index: 0,
                address: "A5".into(),
                value: "不应写入".into(),
            },
            XlsxPatch::Number {
                sheet_index: 0,
                address: "ZZZ99999999".into(),
                value: 1.0,
            },
        ],
    )
    .unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);
    let a5 = cell_get(&store, &sid, 0, "A5").unwrap();
    assert_eq!(a5.value_type, "empty");

    // 字符串、数字、布尔、公式、清空
    let result = apply_patches(
        &store,
        &sid,
        &[
            XlsxPatch::String {
                sheet_index: 0,
                address: "A5".into(),
                value: "新文本".into(),
            },
            XlsxPatch::Number {
                sheet_index: 0,
                address: "B5".into(),
                value: 12.5,
            },
            XlsxPatch::Bool {
                sheet_index: 0,
                address: "C5".into(),
                value: false,
            },
            XlsxPatch::Formula {
                sheet_index: 0,
                address: "D5".into(),
                value: "=B2*2".into(),
            },
            XlsxPatch::Clear {
                sheet_index: 0,
                address: "A2".into(),
            },
        ],
    )
    .unwrap();
    assert_eq!(result.applied, 5);
    assert_eq!(result.changed.len(), 5);
    let changed: Vec<_> = result.changed.iter().map(|c| (c.address.as_str(), c.value_type.as_str())).collect();
    assert_eq!(
        changed,
        vec![
            ("A5", "string"),
            ("B5", "number"),
            ("C5", "bool"),
            ("D5", "empty"),
            ("A2", "empty")
        ]
    );
    let d5 = cell_get(&store, &sid, 0, "D5").unwrap();
    assert_eq!(d5.formula.as_deref(), Some("B2*2"));
    let c5 = cell_get(&store, &sid, 0, "C5").unwrap();
    assert_eq!(c5.value, serde_json::json!(false));
    let a2 = cell_get(&store, &sid, 0, "A2").unwrap();
    assert_eq!(a2.value_type, "empty");
    assert_eq!(a2.value, serde_json::Value::Null);

    // 原文件此时比特不变
    assert_eq!(fingerprint_hex(&std::fs::read(&path).unwrap()), before_fp);
}

#[test]
fn save_as_preserves_style_formula_and_unmodified_values() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = simple_book();
    let path = write_tmp(dir.path(), "样本.xlsx", &bytes);
    let before = std::fs::read(&path).unwrap();
    let store = XlsxEditStore::new();
    let sid = open_book(&store, &path, &bytes);

    apply_patches(
        &store,
        &sid,
        &[
            XlsxPatch::Number {
                sheet_index: 0,
                address: "B2".into(),
                value: 95.0,
            },
            XlsxPatch::Formula {
                sheet_index: 0,
                address: "B4".into(),
                value: "=SUM(B2:B3)".into(),
            },
            XlsxPatch::String {
                sheet_index: 0,
                address: "A5".into(),
                value: "备注".into(),
            },
        ],
    )
    .unwrap();

    let target = dir.path().join("另存.xlsx");
    let res = save_as(&store, &sid, &target, false, &OfficeLimits::default()).unwrap();
    assert!(res.validated);
    assert!(res.backup_path.is_none());
    assert_eq!(res.fingerprint, fingerprint_hex(&std::fs::read(&target).unwrap()));
    // 原文件不变
    assert_eq!(std::fs::read(&path).unwrap(), before);

    // 回读：样式保持、公式一致、修改值生效
    let saved = std::fs::read(&target).unwrap();
    let store2 = XlsxEditStore::new();
    let s2 = store2
        .open("doc-key-2", &target, &saved, &OfficeLimits::default())
        .unwrap();
    let b2 = cell_get(&store2, &s2.session_id, 0, "B2").unwrap();
    assert_eq!(b2.value, serde_json::json!(95.0));
    let style = b2.style.as_ref().expect("B2 样式应保留");
    assert!(style.bold && style.italic);
    assert_eq!(style.number_format.as_deref(), Some("0.00"));
    assert_eq!(style.horizontal_align.as_deref(), Some("center"));
    let b4 = cell_get(&store2, &s2.session_id, 0, "B4").unwrap();
    assert_eq!(b4.formula.as_deref(), Some("SUM(B2:B3)"));
    // calamine 公式文本一致
    let mut wb = calamine::open_workbook_auto_from_rs(Cursor::new(saved.clone())).unwrap();
    let formulas = wb.worksheet_formula("数据表").unwrap();
    let f = formulas.get_value((3, 1)).map(|s| s.as_str()).unwrap_or("");
    assert_eq!(quire_office_meta::xlsx_edit::normalize_formula(f), "SUM(B2:B3)");

    // 目标已存在且未允许覆盖 -> TARGET_EXISTS
    let err = save_as(&store, &sid, &target, false, &OfficeLimits::default()).unwrap_err();
    assert_eq!(err.code(), ErrorCode::TargetExists);
    // 允许覆盖
    save_as(&store, &sid, &target, true, &OfficeLimits::default()).unwrap();
    // 目标等于原文件 -> INVALID_ARGUMENT
    let err = save_as(&store, &sid, &path, true, &OfficeLimits::default()).unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);
}

#[test]
fn unmodified_save_as_matches_all_cell_values() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = simple_book();
    let path = write_tmp(dir.path(), "样本.xlsx", &bytes);
    let store = XlsxEditStore::new();
    let sid = open_book(&store, &path, &bytes);
    let target = dir.path().join("未修改-另存.xlsx");
    let res = save_as(&store, &sid, &target, false, &OfficeLimits::default()).unwrap();
    assert!(res.validated);
    let saved = std::fs::read(&target).unwrap();
    assert_eq!(all_cell_values(&bytes), all_cell_values(&saved));
}

#[test]
fn overwrite_conflict_then_success_with_backup() {
    let dir = tempfile::tempdir().unwrap();
    let data_dir = dir.path().join("data");
    let bytes = simple_book();
    let path = write_tmp(dir.path(), "样本.xlsx", &bytes);
    let store = XlsxEditStore::new();
    let sid = open_book(&store, &path, &bytes);
    apply_patches(
        &store,
        &sid,
        &[XlsxPatch::String {
            sheet_index: 0,
            address: "A6".into(),
            value: "覆盖写入".into(),
        }],
    )
    .unwrap();

    // 指纹不匹配 -> CONFLICT，原文件不变
    let err = overwrite(&store, &sid, "deadbeef", false, &data_dir, &OfficeLimits::default())
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::Conflict);
    assert_eq!(std::fs::read(&path).unwrap(), bytes);

    // 匹配指纹 -> 成功，备份存在且等于覆盖前内容
    let fp_before = fingerprint_hex(&bytes);
    let res = overwrite(&store, &sid, &fp_before, false, &data_dir, &OfficeLimits::default())
        .unwrap();
    assert!(res.validated);
    let backup = res.backup_path.expect("覆盖应生成备份");
    assert_eq!(std::fs::read(&backup).unwrap(), bytes);
    let after = std::fs::read(&path).unwrap();
    assert_eq!(res.fingerprint, fingerprint_hex(&after));
    assert_ne!(after, bytes);
    let mut wb = calamine::open_workbook_auto_from_rs(Cursor::new(after)).unwrap();
    let range = wb.worksheet_range("数据表").unwrap();
    assert_eq!(range.get_value((5, 0)), Some(&Data::String("覆盖写入".into())));
    // 备份目录保留最近 5 份
    let bdir = Path::new(&backup).parent().unwrap().to_path_buf();
    for i in 0..7 {
        let fp = fingerprint_hex(&std::fs::read(&path).unwrap());
        apply_patches(
            &store,
            &sid,
            &[XlsxPatch::Number {
                sheet_index: 0,
                address: "B5".into(),
                value: i as f64,
            }],
        )
        .unwrap();
        overwrite(&store, &sid, &fp, false, &data_dir, &OfficeLimits::default()).unwrap();
    }
    let count = std::fs::read_dir(&bdir).unwrap().count();
    assert_eq!(count, 5);
}

#[test]
fn warnings_for_macros_pivot_chart_and_xlsm_overwrite_blocked() {
    let dir = tempfile::tempdir().unwrap();
    let base = simple_book();
    let limits = OfficeLimits::default();

    // 含宏：vbaProject.bin
    let with_vba = inject_zip_entries(&base, &[("xl/vbaProject.bin", b"fake-vba")]);
    let warnings = scan_warnings(&with_vba, false, &limits).unwrap();
    assert!(warnings.contains(&"macros".to_string()), "{warnings:?}");

    // .xlsm：warnings 含 macros；覆盖始终 XLSX_FEATURE_RISK（即使确认）
    let xlsm_path = write_tmp(dir.path(), "宏.xlsm", &with_vba);
    let store = XlsxEditStore::new();
    let session = store.open("doc", &xlsm_path, &with_vba, &limits).unwrap();
    assert!(session.warnings.iter().any(|w| w == "macros"));
    assert!(!session.overwrite_recommended);
    let err = overwrite(
        &store,
        &session.session_id,
        &session.fingerprint,
        true,
        &dir.path().join("data"),
        &limits,
    )
    .unwrap_err();
    assert_eq!(err.code(), ErrorCode::XlsxFeatureRisk);
    // .xlsm 允许另存为新 .xlsx
    let target = dir.path().join("宏-另存.xlsx");
    save_as(&store, &session.session_id, &target, false, &limits).unwrap();
    assert!(target.exists());

    // 透视表 + 图表 + 嵌入对象 + 绘图
    let with_complex = inject_zip_entries(
        &base,
        &[
            ("xl/pivotTables/pivotTable1.xml", b"<pivotTableDefinition/>"),
            ("xl/pivotCache/pivotCacheDefinition1.xml", b"<pivotCacheDefinition/>"),
            ("xl/charts/chart1.xml", b"<chartSpace/>"),
            ("xl/embeddings/oleObject1.bin", b"ole"),
            ("xl/drawings/drawing1.xml", b"<xdr:wsDr><xdr:pic/></xdr:wsDr>"),
        ],
    );
    let warnings = scan_warnings(&with_complex, false, &limits).unwrap();
    for expected in ["pivotTables", "charts", "oleObjects", "drawings"] {
        assert!(warnings.contains(&expected.to_string()), "{expected}: {warnings:?}");
    }
    let complex_path = write_tmp(dir.path(), "复杂.xlsx", &with_complex);
    let session2 = store.open("doc2", &complex_path, &with_complex, &limits).unwrap();
    assert_eq!(session2.warnings, warnings);
    assert!(!session2.overwrite_recommended);
    apply_patches(
        &store,
        &session2.session_id,
        &[XlsxPatch::String {
            sheet_index: 0,
            address: "A7".into(),
            value: "x".into(),
        }],
    )
    .unwrap();
    // 未确认 warnings -> XLSX_FEATURE_RISK，原文件不变
    let fp = session2.fingerprint.clone();
    let err = overwrite(&store, &session2.session_id, &fp, false, &dir.path().join("data"), &limits)
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::XlsxFeatureRisk);
    assert_eq!(std::fs::read(&complex_path).unwrap(), with_complex);
    // 确认后允许覆盖
    overwrite(&store, &session2.session_id, &fp, true, &dir.path().join("data"), &limits).unwrap();
}

#[test]
fn encrypted_workbook_unsupported() {
    let dir = tempfile::tempdir().unwrap();
    let mut bytes = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    bytes.extend_from_slice(&[0u8; 512]);
    let path = write_tmp(dir.path(), "加密.xlsx", &bytes);
    let store = XlsxEditStore::new();
    let err = store
        .open("doc", &path, &bytes, &OfficeLimits::default())
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::UnsupportedFormat);
}

#[test]
fn close_session_then_calls_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = simple_book();
    let path = write_tmp(dir.path(), "样本.xlsx", &bytes);
    let store = XlsxEditStore::new();
    let sid = open_book(&store, &path, &bytes);
    store.close(&sid);
    let err = build_window(&store, &sid, 0, 0, 2, 0, 2).unwrap_err();
    assert_eq!(err.code(), ErrorCode::NotFound);
    let err = cell_get(&store, &sid, 0, "A1").unwrap_err();
    assert_eq!(err.code(), ErrorCode::NotFound);
    let err = apply_patches(&store, &sid, &[]).unwrap_err();
    assert_eq!(err.code(), ErrorCode::NotFound);
}

#[test]
fn session_limit_evicts_clean_and_rejects_when_all_dirty() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = simple_book();
    let limits = OfficeLimits::default();
    let store = XlsxEditStore::new();
    let mut sids = Vec::new();
    for i in 0..4 {
        let path = write_tmp(dir.path(), &format!("会话{i}.xlsx"), &bytes);
        let session = store.open("doc", &path, &bytes, &limits).unwrap();
        sids.push(session.session_id);
    }
    // 第 5 个：淘汰最早且无未保存修改的会话
    let path5 = write_tmp(dir.path(), "会话4.xlsx", &bytes);
    let s5 = store.open("doc", &path5, &bytes, &limits).unwrap();
    assert_eq!(
        cell_get(&store, &sids[0], 0, "A1").unwrap_err().code(),
        ErrorCode::NotFound
    );
    // 让剩余 4 个都变脏
    for sid in sids.iter().skip(1).chain(std::iter::once(&s5.session_id)) {
        apply_patches(
            &store,
            sid,
            &[XlsxPatch::String {
                sheet_index: 0,
                address: "A8".into(),
                value: "dirty".into(),
            }],
        )
        .unwrap();
    }
    let path6 = write_tmp(dir.path(), "会话5.xlsx", &bytes);
    let err = store.open("doc", &path6, &bytes, &limits).unwrap_err();
    assert_eq!(err.code(), ErrorCode::BudgetExceeded);
}
#[test]
fn real_fixture_warnings_are_classified_without_unknown_parts() {
    let dir = format!("{}/tests/fixtures", env!("CARGO_MANIFEST_DIR"));
    let limits = OfficeLimits::default();
    let cases: [(&str, bool, &[&str]); 4] = [
        ("issue_281.xlsx", false, &["charts"]),
        ("issue_219.xlsx", false, &["drawings"]),
        ("64450.xlsx", false, &["pivotTables", "charts", "drawings"]),
        ("libre.xlsm", true, &["macros", "charts", "drawings"]),
    ];
    for (name, is_xlsm, expected) in cases {
        let bytes = std::fs::read(format!("{dir}/{name}")).unwrap();
        let warnings = scan_warnings(&bytes, is_xlsm, &limits).unwrap();
        assert_eq!(warnings, expected, "{name}");
    }
}

#[test]
fn formula_cell_overwritten_by_plain_value_has_no_formula_residue() {
    let dir = tempfile::tempdir().unwrap();
    let bytes = simple_book();
    let path = write_tmp(dir.path(), "样本.xlsx", &bytes);
    let store = XlsxEditStore::new();
    let sid = open_book(&store, &path, &bytes);
    apply_patches(
        &store,
        &sid,
        &[
            XlsxPatch::Number {
                sheet_index: 0,
                address: "B4".into(),
                value: 100.0,
            },
            XlsxPatch::Bool {
                sheet_index: 0,
                address: "C1".into(),
                value: false,
            },
        ],
    )
    .unwrap();
    let target = dir.path().join("formula-cleared.xlsx");
    save_as(&store, &sid, &target, false, &OfficeLimits::default()).unwrap();
    let saved = std::fs::read(&target).unwrap();
    let mut wb = calamine::open_workbook_auto_from_rs(Cursor::new(saved)).unwrap();
    let range = wb.worksheet_range("数据表").unwrap();
    assert_eq!(range.get_value((3, 1)), Some(&Data::Float(100.0)));
    let formulas = wb.worksheet_formula("数据表").unwrap();
    assert!(formulas
        .get_value((3, 1))
        .map(|s| s.trim().is_empty())
        .unwrap_or(true));
}

use calamine::Reader;
use std::io::Cursor;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use ironcalc::base::Model;
use quire_office_meta::xlsx_edit::recalc::{
    function_catalog, recalculate_session, recalc_errors, AUTO_MAX_FORMULAS,
};
use quire_office_meta::xlsx_edit::{apply_patches, XlsxEditStore, XlsxPatch};
use quire_office_meta::OfficeLimits;

fn book_bytes() -> Vec<u8> {
    let mut model = Model::new_empty("m", "en", "UTC", "en").unwrap();
    model.set_user_input(0, 1, 1, "10".to_string()).unwrap();
    model.set_user_input(0, 2, 1, "20".to_string()).unwrap();
    model.set_user_input(0, 1, 2, "=SUM(A1:A2)".to_string()).unwrap();
    model.set_user_input(0, 2, 2, "=1/0".to_string()).unwrap();
    model.set_user_input(0, 3, 2, "=A3+1".to_string()).unwrap();
    model.set_user_input(0, 3, 1, "=B3+1".to_string()).unwrap();
    model.evaluate();
    let buf = Cursor::new(Vec::new());
    ironcalc::export::save_xlsx_to_writer(&model, buf).unwrap().into_inner()
}

#[test]
fn v040_b10_recalculate_errors_cancel_catalog_and_auto() {
    let bytes = book_bytes();
    let store = XlsxEditStore::new();
    let path = std::env::temp_dir().join("quire-v040-b10-test.xlsx");
    let opened = store.open("k", &path, &bytes, &OfficeLimits::default()).unwrap();
    assert!(opened.formula_count >= 4, "formula_count={}", opened.formula_count);
    assert_eq!(opened.recalc_status, "idle");
    assert!(!opened.full_calc_on_load);

    let res = recalculate_session(&store, &opened.session_id, None, Some("r1".into()), false, None, None).unwrap();
    assert_eq!(res.summary.status, "done", "{:?}", res.summary);
    assert!(res.summary.circular_count >= 1);
    assert!(res.summary.error_count >= 1);
    let sum = res.changed_cells.iter().find(|c| c.address == "B1").cloned();
    if let Some(c) = sum {
        assert_eq!(c.display, "30");
    }
    // read window overlay
    let cell = quire_office_meta::xlsx_edit::cell_get(&store, &opened.session_id, 0, "B1").unwrap();
    assert_eq!(cell.display, "30");
    assert_eq!(cell.recalc_state.as_deref(), Some("recalculated"));

    // circular cell exposed as #CIRC!
    let circ = quire_office_meta::xlsx_edit::cell_get(&store, &opened.session_id, 0, "B3").unwrap();
    assert_eq!(circ.display, "#CIRC!");
    assert_eq!(circ.value_type, "error");

    let errs = recalc_errors(&store, &opened.session_id, Some(0), Some(10)).unwrap();
    assert!(errs.total >= 3, "errs={:?}", errs);
    assert!(errs.items.iter().any(|i| i.kind == "circular"));
    assert!(errs.items.iter().any(|i| i.kind == "error" && i.error.as_deref() == Some("#DIV/0!")));

    // cancel flag set before start -> cancelled
    let flag = Arc::new(AtomicBool::new(true));
    let cancel = recalculate_session(&store, &opened.session_id, None, None, false, Some(flag), None).unwrap();
    assert_eq!(cancel.summary.status, "cancelled");
    // preserve previous result
    let still = quire_office_meta::xlsx_edit::cell_get(&store, &opened.session_id, 0, "B1").unwrap();
    assert_eq!(still.display, "30");

    // patch triggers auto recalc + revision bump
    let patched = apply_patches(
        &store,
        &opened.session_id,
        &[XlsxPatch::Number { sheet_index: 0, address: "A1".into(), value: 15.0 }],
    )
    .unwrap();
    assert_eq!(patched.applied, 1);
    let recalc = patched.recalc.expect("auto recalc");
    assert_eq!(recalc.summary.status, "done");
    let cell = quire_office_meta::xlsx_edit::cell_get(&store, &opened.session_id, 0, "B1").unwrap();
    assert_eq!(cell.display, "35");
    assert!(recalc.summary.session_revision >= 1);

    // catalog
    let cat = function_catalog();
    assert!(cat.len() > 300, "catalog={}", cat.len());
    assert!(cat.iter().any(|f| f.name == "SUM" && f.supported));
    assert!(AUTO_MAX_FORMULAS == 50_000);
}
#[test]
fn v040_b11_save_writes_cached_values_and_keeps_formulas() {
    let bytes = book_bytes();
    let store = XlsxEditStore::new();
    let path = std::env::temp_dir().join("quire-v040-b11-source.xlsx");
    let opened = store.open("k", &path, &bytes, &OfficeLimits::default()).unwrap();
    let res = recalculate_session(&store, &opened.session_id, None, None, false, None, None).unwrap();
    assert_eq!(res.summary.status, "done");
    // patch A1 -> B1 becomes 35
    apply_patches(&store, &opened.session_id, &[XlsxPatch::Number { sheet_index: 0, address: "A1".into(), value: 25.0 }]).unwrap();
    let target = std::env::temp_dir().join("quire-v040-b11-out.xlsx");
    let _ = std::fs::remove_file(&target);
    quire_office_meta::xlsx_edit::save_as(&store, &opened.session_id, &target, false, &OfficeLimits::default()).unwrap();
    let mut wb = calamine::open_workbook_auto_from_rs(Cursor::new(std::fs::read(&target).unwrap())).unwrap();
    let range = wb.worksheet_range("Sheet1").unwrap();
    let b1 = range.get_value((0, 1)).cloned();
    assert!(matches!(b1, Some(calamine::Data::Float(f)) if (f - 45.0).abs() < 1e-9), "b1={b1:?}");
    // formula text kept
    let mut archive = zip::ZipArchive::new(Cursor::new(std::fs::read(&target).unwrap())).unwrap();
    let mut entry = archive.by_name("xl/worksheets/sheet1.xml").unwrap();
    let mut xml = String::new();
    use std::io::Read;
    entry.read_to_string(&mut xml).unwrap();
    assert!(xml.contains("SUM(A1:A2)"), "formula missing");
    let _ = std::fs::remove_file(&target);
}

use std::io::Cursor;

use ironcalc::base::Model;

fn build_model() -> Model<'static> {
    let mut model = Model::new_empty("m", "en", "UTC", "en").unwrap();
    model.add_sheet("Sheet2").unwrap();
    let inputs: Vec<&str> = vec!["1", "2", "3", "a", "b", "c"];
    for (i, v) in inputs.iter().enumerate() {
        let row = if i < 3 { i as i32 + 1 } else { (i - 3) as i32 + 1 };
        let col = if i < 3 { 1 } else { 2 };
        model.set_user_input(0, row, col, v.to_string()).unwrap();
    }
    let formulas: Vec<(&str, i32, i32)> = vec![
        ("=SUM(A1:A3)", 1, 4),
        ("=AVERAGE(A1:A3)", 2, 4),
        ("=COUNT(A1:A3)", 3, 4),
        ("=SUMIF(A1:A3,\">1\")", 4, 4),
        ("=SUMIFS(A1:A3,A1:A3,\">1\",A1:A3,\"<4\")", 5, 4),
        ("=COUNTIF(A1:A3,\">1\")", 6, 4),
        ("=COUNTIFS(A1:A3,\">1\",A1:A3,\"<4\")", 7, 4),
        ("=IF(A1>0,\"yes\",\"no\")", 8, 4),
        ("=VLOOKUP(2,A1:B3,2,FALSE)", 9, 4),
        ("=INDEX(A1:A3,2)", 10, 4),
        ("=MATCH(2,A1:A3,0)", 11, 4),
        ("=XLOOKUP(2,A1:A3,B1:B3)", 12, 4),
        ("=TEXT(1234.5,\"0.00\")", 13, 4),
        ("=YEAR(DATE(2024,1,15))", 14, 4),
        ("=MONTH(DATE(2024,1,15))", 15, 4),
        ("=DAY(DATE(2024,1,15))", 16, 4),
    ];
    for (f, row, col) in formulas {
        model.set_user_input(0, row, col, f.to_string()).unwrap();
    }
    model.set_user_input(1, 1, 1, "=Sheet1!A1*2".to_string()).unwrap();
    model.set_user_input(1, 2, 1, "=SUM(Sheet1!A1:A3)".to_string()).unwrap();
    model.evaluate();
    model
}

#[test]
fn v040_b10_spike_common_functions_agreement() {
    let model = build_model();
    let buf = Cursor::new(Vec::new());
    let cursor = ironcalc::export::save_xlsx_to_writer(&model, buf).unwrap();
    let bytes = cursor.into_inner();
    let _ = quire_office_meta::xlsx::extract_xlsx(&bytes, &quire_office_meta::OfficeLimits::default());
    let workbook = ironcalc::import::load_from_xlsx_bytes(&bytes, "spike", "en", "UTC").unwrap();
    let mut reloaded = Model::from_workbook(workbook, "en").unwrap();
    reloaded.evaluate();
    let expected: Vec<(u32, i32, i32, &str)> = vec![
        (0, 1, 4, "6"), (0, 2, 4, "2"), (0, 3, 4, "3"), (0, 4, 4, "5"), (0, 5, 4, "5"),
        (0, 6, 4, "2"), (0, 7, 4, "2"), (0, 8, 4, "yes"), (0, 9, 4, "b"), (0, 10, 4, "2"),
        (0, 11, 4, "2"), (0, 12, 4, "b"), (0, 13, 4, "1234.50"), (0, 14, 4, "2024"),
        (0, 15, 4, "1"), (0, 16, 4, "15"), (1, 1, 1, "2"), (1, 2, 1, "6"),
    ];
    let mut ok = 0;
    for (s, r, c, want) in &expected {
        let got = reloaded.get_cell_value_by_index(*s, *r, *c).unwrap_or(ironcalc::base::cell::CellValue::None);
        let got_s = match &got {
            ironcalc::base::cell::CellValue::Number(n) => n.to_string(),
            ironcalc::base::cell::CellValue::String(t) => t.clone(),
            ironcalc::base::cell::CellValue::Boolean(b) => b.to_string(),
            ironcalc::base::cell::CellValue::None => String::new(),
        };
        let good = match got_s.parse::<f64>() {
            Ok(n) => want.parse::<f64>().map(|w| (n - w).abs() < 1e-9).unwrap_or(false),
            Err(_) => got_s == *want,
        };
        if good { ok += 1; } else { eprintln!("MISMATCH {s}!{r},{c}: want {want} got {got_s}"); }
    }
    let rate = ok as f64 / expected.len() as f64;
    eprintln!("common function agreement: {ok}/{} = {:.2}%", expected.len(), rate * 100.0);
    assert!(rate >= 0.99);
}
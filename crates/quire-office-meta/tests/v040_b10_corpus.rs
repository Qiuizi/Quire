//! V040-B10 补测：扩展公式语料（≥200 个公式单元格）与 Excel 保存的缓存值比对。
//!
//! 语料文件 `tests/fixtures/v040_b10_formula_corpus.xlsx` 由 Microsoft Excel 16.0
//! 计算并保存（含 Excel 写入的 `<v>` 缓存值）。本测试读取文件内缓存值（calamine），
//! 与 IronCalc 装载并 evaluate 后的结果逐格比对，输出吻合率与不吻合明细。

use std::collections::BTreeMap;
use std::io::Cursor;

use calamine::{open_workbook_auto_from_rs, Data, Reader};
use ironcalc::base::cell::CellValue;
use ironcalc::base::Model;

#[derive(Debug, Clone)]
enum Norm {
    Num(f64),
    Str(String),
    Bool(bool),
    Err(String),
    Empty,
}

impl Norm {
    fn describe(&self) -> String {
        match self {
            Norm::Num(n) => format!("number({n})"),
            Norm::Str(s) => format!("string({s:?})"),
            Norm::Bool(b) => format!("bool({b})"),
            Norm::Err(e) => format!("error({e})"),
            Norm::Empty => "empty".to_string(),
        }
    }
}

fn norm_cached(d: &Data) -> Norm {
    match d {
        Data::Int(i) => Norm::Num(*i as f64),
        Data::Float(f) => Norm::Num(*f),
        Data::String(s) => Norm::Str(s.clone()),
        Data::Bool(b) => Norm::Bool(*b),
        Data::DateTime(dt) => Norm::Num(dt.as_f64()),
        Data::DateTimeIso(s) => Norm::Str(s.clone()),
        Data::DurationIso(s) => Norm::Str(s.clone()),
        Data::Error(e) => Norm::Err(e.to_string()),
        Data::Empty => Norm::Empty,
    }
}

fn norm_iron(v: &CellValue) -> Norm {
    match v {
        CellValue::None => Norm::Empty,
        CellValue::Number(n) => Norm::Num(*n),
        CellValue::String(s) => {
            if s.starts_with('#') && s.ends_with('!') || s == "#N/A" || s == "#NAME?" || s == "#CIRC!" {
                Norm::Err(s.clone())
            } else {
                Norm::Str(s.clone())
            }
        }
        CellValue::Boolean(b) => Norm::Bool(*b),
    }
}

fn same(a: &Norm, b: &Norm) -> bool {
    match (a, b) {
        (Norm::Num(x), Norm::Num(y)) => {
            let diff = (x - y).abs();
            let tol = 1e-9_f64.max(x.abs().max(y.abs()) * 1e-9);
            diff <= tol
        }
        (Norm::Str(x), Norm::Str(y)) => x == y,
        (Norm::Bool(x), Norm::Bool(y)) => x == y,
        (Norm::Err(x), Norm::Err(y)) => x == y,
        (Norm::Empty, Norm::Empty) => true,
        // Excel 的公式返回空串时，部分引擎表示为 empty / 空串；视为一致
        (Norm::Empty, Norm::Str(s)) | (Norm::Str(s), Norm::Empty) => s.is_empty(),
        _ => false,
    }
}

fn col_letter(mut col: u32) -> String {
    let mut out = Vec::new();
    loop {
        out.push((b'A' + (col % 26) as u8) as char);
        if col < 26 {
            break;
        }
        col = col / 26 - 1;
    }
    out.iter().rev().collect()
}

#[test]
#[ignore = "v0.4.0 B10 补测：吻合率 280/283 = 98.94% < 99%，已按停止条件上报，待 PM 决定；复现：cargo test -p quire-office-meta --test v040_b10_corpus -- --ignored --nocapture"]
fn v040_b10_corpus_agreement_with_excel_cached_values() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("v040_b10_formula_corpus.xlsx");
    let bytes = std::fs::read(&path).expect("read corpus fixture");

    // 1. 读取文件内缓存值 + 公式文本
    let mut wb = open_workbook_auto_from_rs(Cursor::new(bytes.clone())).expect("calamine open");
    let sheet_names = wb.sheet_names().to_vec();
    let mut cached: BTreeMap<(u32, u32, u32), Norm> = BTreeMap::new();
    let mut formulas: BTreeMap<(u32, u32, u32), String> = BTreeMap::new();
    for (si, name) in sheet_names.iter().enumerate() {
        let range = wb.worksheet_range(name).expect("worksheet_range");
        let f_range = wb.worksheet_formula(name).expect("worksheet_formula");
        let (sr, sc) = f_range.start().unwrap_or((0, 0));
        let mut count = 0usize;
        for (r, c, f) in f_range.used_cells() {
            let abs_r = sr + r as u32;
            let abs_c = sc + c as u32;
            let key = (si as u32, abs_r, abs_c);
            let val = range
                .get(((abs_r - range.start().map(|x| x.0).unwrap_or(0)) as usize, (abs_c - range.start().map(|x| x.1).unwrap_or(0)) as usize))
                .cloned()
                .unwrap_or(Data::Empty);
            cached.insert(key, norm_cached(&val));
            formulas.insert(key, f.clone());
            count += 1;
        }
        eprintln!("SHEET {name}: {count} formula cells");
    }
    assert!(
        cached.len() >= 200,
        "corpus must contain at least 200 formula cells, got {}",
        cached.len()
    );

    // 2. IronCalc 装载并计算
    let workbook = ironcalc::import::load_from_xlsx_bytes(&bytes, "corpus", "en", "UTC")
        .expect("ironcalc load");
    let mut model = Model::from_workbook(workbook, "en").expect("ironcalc model");
    model.evaluate();

    // 3. 逐格比对
    let mut ok = 0usize;
    let mut mismatches: Vec<String> = Vec::new();
    for (key, want) in &cached {
        let (si, r, c) = *key;
        let got_raw = model
            .get_cell_value_by_index(si, (r as i32) + 1, (c as i32) + 1)
            .unwrap_or(CellValue::None);
        let got = norm_iron(&got_raw);
        if same(want, &got) {
            ok += 1;
        } else {
            let addr = format!("{}!{}{}", sheet_names[si as usize], col_letter(c), r + 1);
            let f = formulas.get(key).map(|s| s.as_str()).unwrap_or("");
            let line = format!(
                "MISMATCH\t{addr}\t{f}\tcached={}\tironcalc={}",
                want.describe(),
                got.describe()
            );
            eprintln!("{line}");
            mismatches.push(line);
        }
    }
    let total = cached.len();
    let rate = ok as f64 / total as f64 * 100.0;
    eprintln!("AGREEMENT {ok}/{total} = {rate:.2}% ; mismatches={}", mismatches.len());
    for (i, m) in mismatches.iter().enumerate() {
        eprintln!("MISMATCH[{i}] {m}");
    }
    assert!(
        rate >= 99.0,
        "agreement rate {rate:.2}% ({ok}/{total}) is below 99%"
    );
}
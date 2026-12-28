//! 写前安全门：zip 完整性 + calamine 全量回读校验（工作表、被改单元格、未改抽样单元格）。

use std::collections::BTreeMap;
use std::io::{Cursor, Read};
use std::path::Path;

use calamine::{Data, Range, Reader};
use quire_core::AppError;

use crate::limits::OfficeLimits;
use crate::xlsx_edit::normalize_formula;
use crate::xlsx_edit::session::{
    baseline_value, BaselineSample, BaselineValue, CellKey, ExpectedCell,
};
use crate::zip_util::open_zip;

fn fail(message: impl Into<String>) -> AppError {
    AppError::xlsx_validation_failed(message)
}

fn approx_eq(a: f64, b: f64) -> bool {
    if a == b {
        return true;
    }
    let diff = (a - b).abs();
    let scale = a.abs().max(b.abs()).max(1.0);
    diff <= 1e-9 * scale
}

fn values_equal(a: &BaselineValue, b: &BaselineValue) -> bool {
    match (a, b) {
        (BaselineValue::Float(x), BaselineValue::Float(y)) => approx_eq(*x, *y),
        (BaselineValue::Int(x), BaselineValue::Float(y)) => approx_eq(*x as f64, *y),
        (BaselineValue::Float(x), BaselineValue::Int(y)) => approx_eq(*x, *y as f64),
        _ => a == b,
    }
}

fn cell_key(sheet_index: u32, row: u32, col: u32) -> CellKey {
    CellKey {
        sheet_index,
        row,
        col,
    }
}

fn check_zip_integrity(bytes: &[u8], limits: &OfficeLimits) -> Result<(), AppError> {
    let mut archive = open_zip(bytes, limits)
        .map_err(|e| fail(format!("写后 zip 预检失败：{e}")))?;
    for required in ["[Content_Types].xml", "xl/workbook.xml"] {
        if archive.by_name(required).is_err() {
            return Err(fail(format!("写后缺少必要部件：{required}")));
        }
    }
    let len = archive.len();
    let mut total = 0u64;
    let mut buf = vec![0u8; 64 * 1024];
    for i in 0..len {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| fail(format!("写后 zip 条目无法读取：{e}")))?;
        let name = entry.name().to_string();
        let mut entry_read = 0u64;
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|e| fail(format!("写后 zip 条目 {name} 校验失败：{e}")))?;
            if n == 0 {
                break;
            }
            entry_read += n as u64;
            total += n as u64;
            if entry_read > limits.max_entry_uncompressed {
                return Err(fail(format!("写后 zip 条目 {name} 超过单条目大小上限")));
            }
            if total > limits.max_total_uncompressed {
                return Err(fail("写后 zip 解压总量超过上限"));
            }
        }
    }
    Ok(())
}

fn compare_modified(
    key: &CellKey,
    expected: &ExpectedCell,
    range: &Range<Data>,
    formulas: Option<&Range<String>>,
) -> Result<(), AppError> {
    let addr = crate::xlsx_edit::read::format_address(key.row, key.col);
    let actual = range.get_value((key.row, key.col)).cloned().unwrap_or(Data::Empty);
    let formula_text = formulas
        .and_then(|f| f.get_value((key.row, key.col)))
        .map(|s| s.trim().to_string())
        .unwrap_or_default();

    match expected {
        ExpectedCell::Clear => {
            if !matches!(actual, Data::Empty) {
                return Err(fail(format!(
                    "清空校验失败：{addr} 仍为非空值（{actual:?}）"
                )));
            }
            if !formula_text.is_empty() && formula_text != "=" {
                return Err(fail(format!("清空校验失败：{addr} 仍含公式 {formula_text}")));
            }
        }
        ExpectedCell::String(want) => {
            let ok = match &actual {
                Data::String(s) => s == want,
                Data::Empty => want.is_empty(),
                _ => false,
            };
            if !ok {
                return Err(fail(format!(
                    "字符串回读不一致：{addr} 期望 {want:?}，实际 {actual:?}"
                )));
            }
            if !formula_text.is_empty() && formula_text != "=" {
                return Err(fail(format!("字符串校验失败：{addr} 残留公式 {formula_text}")));
            }
        }
        ExpectedCell::Number(want) => {
            let ok = match &actual {
                Data::Float(f) => approx_eq(*f, *want),
                Data::Int(i) => approx_eq(*i as f64, *want),
                _ => false,
            };
            if !ok {
                return Err(fail(format!(
                    "数字回读不一致：{addr} 期望 {want}，实际 {actual:?}"
                )));
            }
            if !formula_text.is_empty() && formula_text != "=" {
                return Err(fail(format!("数字校验失败：{addr} 残留公式 {formula_text}")));
            }
        }
        ExpectedCell::Bool(want) => {
            let ok = matches!(&actual, Data::Bool(b) if b == want);
            if !ok {
                return Err(fail(format!(
                    "布尔回读不一致：{addr} 期望 {want}，实际 {actual:?}"
                )));
            }
            if !formula_text.is_empty() && formula_text != "=" {
                return Err(fail(format!("布尔校验失败：{addr} 残留公式 {formula_text}")));
            }
        }
        ExpectedCell::Formula(want_norm) => {
            if formula_text.is_empty() || formula_text == "=" {
                return Err(fail(format!("公式回读缺失：{addr} 期望 ={want_norm}")));
            }
            let got = normalize_formula(&formula_text);
            if &got != want_norm {
                return Err(fail(format!(
                    "公式回读不一致：{addr} 期望 {want_norm:?}，实际 {got:?}"
                )));
            }
        }
    }
    Ok(())
}

/// 校验刚写出的临时文件；任一步失败返回 XLSX_VALIDATION_FAILED（调用方负责删除临时文件）。
pub fn validate_written(
    temp_path: &Path,
    book: &umya_spreadsheet::Workbook,
    modified: &BTreeMap<CellKey, ExpectedCell>,
    baseline: &[BaselineSample],
    limits: &OfficeLimits,
) -> Result<(), AppError> {
    let bytes = std::fs::read(temp_path)
        .map_err(|e| AppError::save_failed(format!("无法读取写出的临时文件：{e}")))?;
    check_zip_integrity(&bytes, limits)?;

    let mut wb = calamine::open_workbook_auto_from_rs(Cursor::new(bytes))
        .map_err(|e| fail(format!("写后 calamine 打开失败：{e}")))?;
    let names = wb.sheet_names();
    let book_names: Vec<String> = book
        .sheet_collection()
        .iter()
        .map(|s| s.name().to_string())
        .collect();
    if names != book_names {
        return Err(fail(format!(
            "写后工作表数量或名称顺序不一致：期望 {book_names:?}，实际 {names:?}"
        )));
    }

    let mut ranges: Vec<Range<Data>> = Vec::with_capacity(names.len());
    let mut formula_ranges: Vec<Option<Range<String>>> = Vec::with_capacity(names.len());
    for name in &names {
        let range = wb
            .worksheet_range(name)
            .map_err(|e| fail(format!("写后读取工作表 {name} 失败：{e}")))?;
        let formulas = wb.worksheet_formula(name).ok();
        ranges.push(range);
        formula_ranges.push(formulas);
    }

    for (key, expected) in modified {
        let idx = key.sheet_index as usize;
        let Some(range) = ranges.get(idx) else {
            return Err(fail(format!("被改单元格指向不存在的工作表：{}", key.sheet_index)));
        };
        compare_modified(key, expected, range, formula_ranges[idx].as_ref())?;
    }

    for sample in baseline {
        let key = cell_key(sample.sheet_index, sample.row, sample.col);
        if modified.contains_key(&key) {
            continue;
        }
        let Some(range) = ranges.get(sample.sheet_index as usize) else {
            return Err(fail(format!(
                "抽样单元格指向不存在的工作表：{}",
                sample.sheet_index
            )));
        };
        let actual = range
            .get_value((sample.row, sample.col))
            .map(baseline_value)
            .unwrap_or(BaselineValue::Empty);
        if !values_equal(&actual, &sample.value) {
            let addr = crate::xlsx_edit::read::format_address(sample.row, sample.col);
            return Err(fail(format!(
                "未修改抽样单元格校验失败：工作表 {} {addr} 保存前 {:?}，写后 {:?}",
                sample.sheet_index, sample.value, actual
            )));
        }
    }
    Ok(())
}
//! v0.4.0 B10：XLSX 公式重算（IronCalc 引擎）。

use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Read};
use std::time::Instant;

use quire_core::AppError;
use serde::{Deserialize, Serialize};

use crate::xlsx_edit::session::CellKey;
use crate::xlsx_edit::{XlsxEditStore, XlsxPatchResult};

pub const AUTO_MAX_FORMULAS: usize = 50_000;
pub const AUTO_MAX_BYTES: usize = 50 * 1024 * 1024;
pub const MANUAL_MAX_FORMULAS: usize = 500_000;
pub const MAX_CHANGED_CELLS: usize = 5_000;
pub const MANUAL_TIMEOUT_SECS: u64 = 60;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxRecalcCell {
    pub sheet_index: u32,
    pub address: String,
    pub value_type: String,
    pub value: serde_json::Value,
    pub display: String,
    pub error: Option<String>,
    pub circular: bool,
    pub unsupported: bool,
    pub unsupported_function: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFormulaIssue {
    pub sheet_index: u32,
    pub sheet_name: String,
    pub address: String,
    pub kind: String,
    pub error: Option<String>,
    pub function_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxRecalcSummary {
    pub status: String,
    pub session_revision: u64,
    pub formula_count: u32,
    pub changed_count: u32,
    pub error_count: u32,
    pub circular_count: u32,
    pub unsupported_count: u32,
    pub unsupported_functions: Vec<String>,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxRecalcResult {
    #[serde(flatten)]
    pub summary: XlsxRecalcSummary,
    pub request_id: Option<String>,
    pub changed_cells: Vec<XlsxRecalcCell>,
    pub truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxRecalcErrors {
    pub total: u32,
    pub items: Vec<XlsxFormulaIssue>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxFunctionInfo {
    pub name: String,
    pub category: String,
    pub signature: String,
    pub supported: bool,
}

/// 内存中的重算覆盖结果。
#[derive(Debug, Clone)]
pub struct StoredRecalcCell {
    pub cell: XlsxRecalcCell,
    pub recalc_state: String, // recalculated | unsupported
}

pub fn is_known_error(s: &str) -> bool {
    matches!(
        s,
        "#DIV/0!" | "#REF!" | "#NAME?" | "#VALUE!" | "#N/A" | "#NUM!" | "#NULL!" | "#SPILL!" | "#CALC!" | "#CIRC!" | "#N/IMPL"
    )
}

const ERROR_NAMES: [&str; 11] = [
    "#DIV/0!", "#REF!", "#NAME?", "#VALUE!", "#N/A", "#NUM!", "#NULL!", "#SPILL!", "#CALC!", "#CIRC!", "#N/IMPL",
];

/// 从 xlsx 字节中统计公式格数量（zip 内 worksheets/sheet*.xml 的 `<f` 数量）。
pub fn count_formulas(bytes: &[u8]) -> u32 {
    let mut archive = match zip::ZipArchive::new(Cursor::new(bytes.to_vec())) {
        Ok(a) => a,
        Err(_) => return 0,
    };
    let mut total = 0u32;
    for i in 0..archive.len() {
        let mut entry = match archive.by_index(i) {
            Ok(e) => e,
            Err(_) => continue,
        };
        let name = entry.name().to_string();
        if !(name.starts_with("xl/worksheets/") && name.ends_with(".xml") && !name.contains("_rels")) {
            continue;
        }
        let mut s = String::new();
        if entry.read_to_string(&mut s).is_ok() {
            let mut idx = 0;
            while let Some(p) = s[idx..].find("<f") {
                let abs = idx + p;
                let after = s[abs + 2..].chars().next().unwrap_or(' ');
                if after == '>' || after == ' ' || after == '/' || after == '\t' || after == '\n' || after == '\r' {
                    total += 1;
                }
                idx = abs + 2;
            }
        }
    }
    total
}

pub fn full_calc_on_load(bytes: &[u8]) -> bool {
    let mut archive = match zip::ZipArchive::new(Cursor::new(bytes.to_vec())) {
        Ok(a) => a,
        Err(_) => return false,
    };
    let Ok(mut entry) = archive.by_name("xl/workbook.xml") else {
        return false;
    };
    let mut s = String::new();
    if entry.read_to_string(&mut s).is_err() {
        return false;
    }
    match s.find("<calcPr") {
        Some(pos) => {
            let end = s[pos..].find('>').map(|e| pos + e).unwrap_or(s.len());
            let tag = &s[pos..end];
            tag.contains("fullCalcOnLoad=\"1\"") || tag.contains("fullCalcOnLoad=\"true\"")
        }
        None => false,
    }
}

/// 解析 xlsx 字节中的公式单元格坐标与公式文本（按工作表顺序）。
pub fn collect_formula_cells(bytes: &[u8]) -> Vec<(u32, u32, u32, String)> {
    let mut archive = match zip::ZipArchive::new(Cursor::new(bytes.to_vec())) {
        Ok(a) => a,
        Err(_) => return Vec::new(),
    };
    let mut sheet_names: Vec<String> = Vec::new();
    for i in 0..archive.len() {
        let name = archive.by_index(i).map(|e| e.name().to_string()).unwrap_or_default();
        if name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml") && !name.contains("_rels") {
            sheet_names.push(name);
        }
    }
    sheet_names.sort_by_key(|n| {
        n.trim_start_matches("xl/worksheets/sheet")
            .trim_end_matches(".xml")
            .parse::<u32>()
            .unwrap_or(u32::MAX)
    });
    let mut out = Vec::new();
    for (idx, name) in sheet_names.iter().enumerate() {
        let Ok(mut entry) = archive.by_name(name) else { continue };
        let mut xml = String::new();
        if entry.read_to_string(&mut xml).is_err() {
            continue;
        }
        let bytes = xml.as_bytes();
        let mut pos = 0usize;
        while let Some(p) = xml[pos..].find("<c ") {
            let start = pos + p;
            let tag_end = match xml[start..].find('>') {
                Some(e) => start + e + 1,
                None => break,
            };
            let tag = &xml[start..tag_end];
            let r_attr = tag
                .split("r=\"")
                .nth(1)
                .and_then(|s| s.split('"').next())
                .unwrap_or("");
            let self_closing = tag.ends_with("/>");
            if self_closing || r_attr.is_empty() {
                pos = tag_end;
                continue;
            }
            let close = xml[tag_end..].find("</c>").map(|e| tag_end + e).unwrap_or(tag_end);
            let inner = &xml[tag_end..close];
            if let Some(fpos) = inner.find("<f") {
                let f_end = inner[fpos..].find("</f>").map(|e| fpos + e).unwrap_or(inner.len());
                let ftag_end = inner[fpos..].find('>').map(|e| fpos + e + 1).unwrap_or(fpos);
                let f_open = &inner[fpos..ftag_end];
                let mut formula = inner[ftag_end..f_end].to_string();
                if formula.is_empty() {
                    // 共享公式：取 si 对应主公式
                    if let Some(si) = f_open.split("si=\"").nth(1).and_then(|s| s.split('"').next()) {
                        formula = format!("__SHARED__{si}");
                    }
                }
                if let Ok((row, col)) = crate::xlsx_edit::parse_address(r_attr) {
                    out.push((idx as u32, row, col, formula));
                }
            }
            pos = close + 4;
            if pos >= bytes.len() {
                break;
            }
        }
    }
    out
}

/// 序列化当前 umya 工作簿。
fn serialize_book(book: &umya_spreadsheet::Workbook) -> Result<Vec<u8>, AppError> {
    let mut buf = Cursor::new(Vec::new());
    umya_spreadsheet::writer::xlsx::write_writer(book, &mut buf)
        .map_err(|e| AppError::parse_failed(format!("XLSX 序列化失败：{e}")))?;
    Ok(buf.into_inner())
}

fn function_name_from_formula(formula: &str) -> Option<String> {
    let f = formula.trim_start_matches('=');
    let mut name = String::new();
    for ch in f.chars() {
        if ch.is_ascii_alphabetic() || ch == '_' || ch == '.' {
            name.push(ch.to_ascii_uppercase());
        } else if ch.is_ascii_digit() && !name.is_empty() {
            name.push(ch);
        } else if ch == '(' {
            return if name.is_empty() { None } else { Some(name) };
        } else if ch == ':' || ch == '!' {
            // 跨表引用，重置
            name.clear();
        } else {
            name.clear();
        }
    }
    None
}

fn make_result(
    status: &str,
    revision: u64,
    formula_count: u32,
    changed: Vec<XlsxRecalcCell>,
    changed_count: u32,
    error_count: u32,
    circular_count: u32,
    unsupported: &BTreeSet<String>,
    unsupported_count: u32,
    duration_ms: u64,
    request_id: Option<String>,
    truncated: bool,
) -> XlsxRecalcResult {
    XlsxRecalcResult {
        summary: XlsxRecalcSummary {
            status: status.to_string(),
            session_revision: revision,
            formula_count,
            changed_count,
            error_count,
            circular_count,
            unsupported_count,
            unsupported_functions: unsupported.iter().cloned().collect(),
            duration_ms,
        },
        request_id,
        changed_cells: changed,
        truncated,
    }
}

/// 核心重算：计算整个工作簿并写回会话内存结果。
pub fn recalculate_session(
    store: &XlsxEditStore,
    session_id: &str,
    sheet_indexes: Option<&[u32]>,
    request_id: Option<String>,
    auto: bool,
    cancel: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    progress: Option<&dyn Fn(&str, u32, u32)>,
) -> Result<XlsxRecalcResult, AppError> {
    use std::sync::atomic::Ordering;

    let start = Instant::now();
    let mut inner = store.lock();
    let session = XlsxEditStore::require(&mut inner, session_id)?;
    let revision = session.session_revision;
    let formula_count = session.formula_count;
    let cancelled = || cancel.as_ref().map(|f| f.load(Ordering::SeqCst)).unwrap_or(false);
    let emit = |phase: &str, done: u32, total: u32| {
        if let Some(cb) = progress {
            cb(phase, done, total);
        }
    };
    let empty = BTreeSet::new();

    if formula_count == 0 {
        session.recalc_status = "notNeeded".to_string();
        return Ok(make_result(
            "notNeeded", revision, 0, Vec::new(), 0, 0, 0, &empty, 0, start.elapsed().as_millis() as u64,
            request_id, false,
        ));
    }

    let auto_limit_exceeded = formula_count as usize > AUTO_MAX_FORMULAS
        || session.source_bytes.len() > AUTO_MAX_BYTES;
    if auto && auto_limit_exceeded {
        session.recalc_status = "skippedLimit".to_string();
        return Ok(make_result(
            "skippedLimit", revision, formula_count, Vec::new(), 0, 0, 0, &empty, 0, start.elapsed().as_millis() as u64,
            request_id, false,
        ));
    }
    if !auto && formula_count as usize > MANUAL_MAX_FORMULAS {
        return Err(AppError::budget_exceeded(formula_count as u64, MANUAL_MAX_FORMULAS as u64));
    }

    emit("load", 0, 3);
    if cancelled() {
        session.recalc_status = "cancelled".to_string();
        return Ok(make_result(
            "cancelled", revision, formula_count, Vec::new(), 0, 0, 0, &empty, 0, start.elapsed().as_millis() as u64,
            request_id, false,
        ));
    }
    let bytes = serialize_book(&session.book)?;
    let loaded = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let workbook = ironcalc::import::load_from_xlsx_bytes(&bytes, "quire", "en", "UTC").map_err(|e| format!("{e:?}"))?;
        ironcalc::base::Model::from_workbook(workbook, "en").map_err(|e| e.to_string())
    }));
    let mut model = match loaded {
        Ok(Ok(m)) => m,
        Ok(Err(e)) => {
            session.recalc_status = "idle".to_string();
            return Err(AppError::parse_failed(format!("IronCalc 装载失败：{e}")));
        }
        Err(_) => {
            session.recalc_status = "idle".to_string();
            return Err(AppError::parse_failed("IronCalc 装载异常，已安全中止"));
        }
    };
    emit("load", 3, 3);
    if cancelled() {
        session.recalc_status = "cancelled".to_string();
        return Ok(make_result(
            "cancelled", revision, formula_count, Vec::new(), 0, 0, 0, &empty, 0, start.elapsed().as_millis() as u64,
            request_id, false,
        ));
    }
    emit("evaluate", 0, 3);
    if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| model.evaluate())).is_err() {
        session.recalc_status = "idle".to_string();
        return Err(AppError::parse_failed("IronCalc 计算异常，已安全中止"));
    }
    emit("evaluate", 3, 3);

    if cancelled() {
        session.recalc_status = "cancelled".to_string();
        return Ok(make_result(
            "cancelled", revision, formula_count, Vec::new(), 0, 0, 0, &empty, 0, start.elapsed().as_millis() as u64,
            request_id, false,
        ));
    }
    if !auto && start.elapsed().as_secs() > MANUAL_TIMEOUT_SECS {
        session.recalc_status = "timeout".to_string();
        return Ok(make_result(
            "timeout", revision, formula_count, Vec::new(), 0, 0, 0, &empty, 0, start.elapsed().as_millis() as u64,
            request_id, false,
        ));
    }

    emit("collect", 0, 3);
    let formula_cells = collect_formula_cells(&bytes);
    let mut new_cells: BTreeMap<CellKey, StoredRecalcCell> = BTreeMap::new();
    let mut issues: Vec<XlsxFormulaIssue> = Vec::new();
    let mut unsupported_functions: BTreeSet<String> = BTreeSet::new();
    let mut changed_cells: Vec<XlsxRecalcCell> = Vec::new();
    let mut changed_count: u32 = 0;
    let mut error_count: u32 = 0;
    let mut circular_count: u32 = 0;
    let mut unsupported_count: u32 = 0;
    let mut truncated = false;

    for (sheet_index, row, col, formula) in &formula_cells {
        let key = CellKey { sheet_index: *sheet_index, row: *row, col: *col };
        if *sheet_index as usize >= session.sheets.len() {
            continue;
        }
        let cell_value = model
            .get_cell_value_by_index(*sheet_index, (*row as i32) + 1, (*col as i32) + 1)
            .unwrap_or(ironcalc::base::cell::CellValue::None);
        let (value_type, value_json, display) = match &cell_value {
            ironcalc::base::cell::CellValue::Number(n) => {
                ("number".to_string(), serde_json::json!(n), trim_number(*n))
            }
            ironcalc::base::cell::CellValue::String(s) => {
                ("string".to_string(), serde_json::json!(s), s.clone())
            }
            ironcalc::base::cell::CellValue::Boolean(b) => {
                ("bool".to_string(), serde_json::json!(b), if *b { "TRUE".to_string() } else { "FALSE".to_string() })
            }
            ironcalc::base::cell::CellValue::None => ("blank".to_string(), serde_json::Value::Null, String::new()),
        };
        let old = crate::xlsx_edit::build_cell(&session.book, *sheet_index, *row, *col).map(|x| x.display).unwrap_or_default();
        let address = crate::xlsx_edit::read::format_address(*row, *col);
        let mut cell = XlsxRecalcCell {
            sheet_index: *sheet_index,
            address: address.clone(),
            value_type: value_type.clone(),
            value: value_json,
            display: display.clone(),
            error: None,
            circular: false,
            unsupported: false,
            unsupported_function: None,
        };
        let mut state = "recalculated".to_string();

        if is_known_error(&display) {
            if display == "#N/IMPL" {
                let func = function_name_from_formula(formula);
                cell.unsupported = true;
                cell.unsupported_function = func.clone();
                cell.display = old.clone();
                cell.value_type = "string".to_string();
                cell.value = serde_json::json!(old);
                cell.error = None;
                state = "unsupported".to_string();
                unsupported_count += 1;
                if let Some(f) = func {
                    unsupported_functions.insert(f.to_ascii_uppercase());
                }
                issues.push(XlsxFormulaIssue {
                    sheet_index: *sheet_index,
                    sheet_name: session.sheets[*sheet_index as usize].name.clone(),
                    address,
                    kind: "unsupported".to_string(),
                    error: None,
                    function_name: cell.unsupported_function.clone(),
                });
            } else {
                let circular = display == "#CIRC!";
                cell.error = Some(display.clone());
                cell.circular = circular;
                cell.value_type = "error".to_string();
                cell.value = serde_json::json!(display);
                if circular {
                    circular_count += 1;
                } else {
                    error_count += 1;
                }
                issues.push(XlsxFormulaIssue {
                    sheet_index: *sheet_index,
                    sheet_name: session.sheets[*sheet_index as usize].name.clone(),
                    address,
                    kind: if circular { "circular".to_string() } else { "error".to_string() },
                    error: Some(display.clone()),
                    function_name: None,
                });
            }
        } else if !ERROR_NAMES.contains(&display.as_str()) {
            // 普通值
        }

        if cell.display != old {
            changed_count += 1;
        }
        if !changed_cells.is_empty() && changed_cells.len() >= MAX_CHANGED_CELLS {
            truncated = true;
        }
        let passes_filter = match sheet_indexes {
            Some(list) => list.contains(sheet_index),
            None => true,
        };
        if cell.display != old && passes_filter && changed_cells.len() < MAX_CHANGED_CELLS {
            changed_cells.push(cell.clone());
        }
        new_cells.insert(key, StoredRecalcCell { cell, recalc_state: state });
    }
    emit("collect", 3, 3);

    let status = "done";
    session.recalc_status = status.to_string();
    session.recalc_cells = new_cells;
    session.recalc_issues = issues;
    let summary = XlsxRecalcSummary {
        status: status.to_string(),
        session_revision: revision,
        formula_count,
        changed_count,
        error_count,
        circular_count,
        unsupported_count,
        unsupported_functions: unsupported_functions.iter().cloned().collect(),
        duration_ms: start.elapsed().as_millis() as u64,
    };
    session.last_recalc = Some(summary.clone());
    Ok(XlsxRecalcResult {
        summary,
        request_id,
        changed_cells,
        truncated,
    })
}

fn trim_number(n: f64) -> String {
    if n == 0.0 {
        return "0".to_string();
    }
    let s = format!("{n}");
    s
}

/// 编辑后自动重算：结果塞入 XlsxPatchResult.recalc。
pub fn auto_recalc_after_patch(
    store: &XlsxEditStore,
    session_id: &str,
    result: &mut XlsxPatchResult,
) {
    let has_formula = {
        let inner = store.lock();
        inner
            .sessions
            .get(session_id)
            .map(|s| s.formula_count > 0)
            .unwrap_or(false)
    };
    if !has_formula {
        return;
    }
    if let Ok(r) = recalculate_session(store, session_id, None, None, true, None, None) {
        result.recalc = Some(r);
    }
}

pub fn recalc_errors(
    store: &XlsxEditStore,
    session_id: &str,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<XlsxRecalcErrors, AppError> {
    let inner = store.lock();
    let session = inner
        .sessions
        .get(session_id)
        .ok_or_else(|| AppError::not_found(format!("XLSX 编辑会话不存在：{session_id}")))?;
    let offset = offset.unwrap_or(0) as usize;
    let limit = limit.unwrap_or(100).min(1000) as usize;
    let total = session.recalc_issues.len() as u32;
    let items = session.recalc_issues.iter().skip(offset).take(limit).cloned().collect();
    Ok(XlsxRecalcErrors { total, items })
}

fn category_for(name: &str) -> &'static str {
    const MATH: &[&str] = &["SUM", "SUMIF", "SUMIFS", "SUMPRODUCT", "ROUND", "ROUNDUP", "ROUNDDOWN", "INT", "ABS", "SQRT", "POWER", "MOD", "CEILING", "FLOOR", "SIN", "COS", "TAN", "PI", "EXP", "LN", "LOG", "LOG10", "SIGN", "RAND", "RANDBETWEEN", "MROUND", "QUOTIENT", "FACT", "GCD", "LCM"];
    const STAT: &[&str] = &["AVERAGE", "AVERAGEA", "COUNT", "COUNTA", "COUNTBLANK", "COUNTIF", "COUNTIFS", "MAX", "MIN", "MEDIAN", "MODE", "STDEV", "STDEVP", "VAR", "VARP", "LARGE", "SMALL", "RANK", "PERCENTILE", "QUARTILE", "CORREL", "SLOPE", "INTERCEPT"];
    const FIN: &[&str] = &["PMT", "PPMT", "IPMT", "PV", "FV", "RATE", "NPER", "NPV", "IRR", "XNPV", "XIRR", "SLN", "DDB", "DB", "SYD"];
    const TEXT: &[&str] = &["CONCAT", "CONCATENATE", "LEFT", "RIGHT", "MID", "LEN", "LOWER", "UPPER", "PROPER", "TRIM", "TEXT", "VALUE", "SUBSTITUTE", "REPLACE", "FIND", "SEARCH", "REPT", "EXACT", "TEXTJOIN", "T"]; 
    const LOOKUP: &[&str] = &["VLOOKUP", "HLOOKUP", "LOOKUP", "INDEX", "MATCH", "XLOOKUP", "XMATCH", "CHOOSE", "OFFSET", "INDIRECT", "ROW", "COLUMN", "ROWS", "COLUMNS", "TRANSPOSE", "FILTER", "SORT", "UNIQUE", "ADDRESS"];
    const DATETIME: &[&str] = &["DATE", "TIME", "YEAR", "MONTH", "DAY", "HOUR", "MINUTE", "SECOND", "TODAY", "NOW", "WEEKDAY", "WEEKNUM", "EOMONTH", "EDATE", "DATEDIF", "DATEVALUE", "TIMEVALUE", "DAYS", "NETWORKDAYS", "WORKDAY"];
    const INFO: &[&str] = &["ISBLANK", "ISERROR", "ISERR", "ISNA", "ISNUMBER", "ISTEXT", "ISLOGICAL", "ISNONTEXT", "ISEVEN", "ISODD", "ISREF", "ISFORMULA", "TYPE", "ERROR.TYPE", "NA", "N", "CELL", "INFO", "SHEET", "SHEETS"];
    const LOGIC: &[&str] = &["IF", "IFERROR", "IFNA", "IFS", "AND", "OR", "NOT", "XOR", "TRUE", "FALSE", "SWITCH", "CHOOSE"];
    let n = name.to_ascii_uppercase();
    if MATH.contains(&n.as_str()) { "math" }
    else if STAT.contains(&n.as_str()) { "statistical" }
    else if FIN.contains(&n.as_str()) { "financial" }
    else if TEXT.contains(&n.as_str()) { "text" }
    else if LOOKUP.contains(&n.as_str()) { "lookup" }
    else if DATETIME.contains(&n.as_str()) { "datetime" }
    else if INFO.contains(&n.as_str()) { "information" }
    else if LOGIC.contains(&n.as_str()) { "logical" }
    else { "other" }
}

pub fn function_catalog() -> Vec<XlsxFunctionInfo> {
    let mut out: Vec<XlsxFunctionInfo> = Vec::new();
    for name in crate::xlsx_edit::function_names::SUPPORTED_FUNCTIONS {
        let name = name.to_string();
        out.push(XlsxFunctionInfo {
            category: category_for(&name).to_string(),
            signature: format!("{name}(…)"),
            name,
            supported: true,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out.dedup_by(|a, b| a.name == b.name);
    out
}
/// 取消请求注册表辅助（供命令层调用）。
pub fn check_cancelled(cancel: &std::sync::atomic::AtomicBool) -> bool {
    cancel.load(std::sync::atomic::Ordering::SeqCst)
}
/// B11：保存前把会话内重算结果写回对应公式单元格的缓存值。
/// 不支持函数与循环引用保留原缓存；公式文本不变。
pub fn sync_recalc_to_book(session: &mut crate::xlsx_edit::session::Session) {
    let fallbacks: Vec<(CellKey, String)> = session
        .recalc_cells
        .iter()
        .filter(|(_, s)| s.recalc_state != "recalculated" || s.cell.circular || s.cell.unsupported)
        .map(|(k, s)| (*k, s.cell.display.clone()))
        .collect();
    for (key, display) in fallbacks {
        if let Some(sample) = session.baseline_samples.iter_mut().find(|s| s.sheet_index == key.sheet_index && s.row == key.row && s.col == key.col) {
            sample.value = crate::xlsx_edit::session::BaselineValue::String(display);
        }
    }
    let mut actions: Vec<(CellKey, String, String, serde_json::Value, Option<String>)> = Vec::new();
    for (key, stored) in &session.recalc_cells {
        if stored.recalc_state != "recalculated" || stored.cell.circular {
            continue;
        }
        if stored.cell.unsupported {
            continue;
        }
        actions.push((
            *key,
            stored.cell.value_type.clone(),
            stored.cell.display.clone(),
            stored.cell.value.clone(),
            stored.cell.error.clone(),
        ));
    }
    for (key, value_type, display, value, error) in actions {
        if let Some(sample) = session.baseline_samples.iter_mut().find(|s| s.sheet_index == key.sheet_index && s.row == key.row && s.col == key.col) {
            sample.value = if let Some(err) = error.as_deref() {
                let mapped = match err {
                    "#DIV/0!" => "Div0", "#NAME?" => "Name", "#N/A" => "NA", "#NUM!" => "Num",
                    "#VALUE!" => "Value", "#REF!" => "Ref", "#NULL!" => "Null", _ => "",
                };
                if mapped.is_empty() {
                    crate::xlsx_edit::session::BaselineValue::String(err.to_string())
                } else {
                    crate::xlsx_edit::session::BaselineValue::Error(mapped.to_string())
                }
            } else if value_type == "number" {
                crate::xlsx_edit::session::BaselineValue::Float(value.as_f64().unwrap_or(0.0))
            } else if value_type == "bool" {
                crate::xlsx_edit::session::BaselineValue::Bool(value.as_bool().unwrap_or(false))
            } else {
                crate::xlsx_edit::session::BaselineValue::String(value.as_str().map(|s| s.to_string()).unwrap_or_else(|| display.clone()))
            };
        }
        let Ok(sheet) = session.book.sheet_mut(key.sheet_index as usize) else { continue };
        let cell = sheet.cell_mut((key.col + 1, key.row + 1));
        if let Some(err) = error {
            match err.as_str() {
                "#DIV/0!" => { cell.set_formula_result_error(umya_spreadsheet::CellErrorType::Div0); }
                "#NAME?" => { cell.set_formula_result_error(umya_spreadsheet::CellErrorType::Name); }
                "#N/A" => { cell.set_formula_result_error(umya_spreadsheet::CellErrorType::NA); }
                "#NUM!" => { cell.set_formula_result_error(umya_spreadsheet::CellErrorType::Num); }
                "#VALUE!" => { cell.set_formula_result_error(umya_spreadsheet::CellErrorType::Value); }
                "#REF!" => { cell.set_formula_result_error(umya_spreadsheet::CellErrorType::Ref); }
                "#NULL!" => { cell.set_formula_result_error(umya_spreadsheet::CellErrorType::Null); }
                other => { cell.set_formula_result_string(other.to_string()); }
            }
        } else if value_type == "number" {
            if let Some(n) = value.as_f64() {
                cell.set_formula_result_number(n);
            }
        } else if value_type == "bool" {
            if let Some(b) = value.as_bool() {
                cell.set_formula_result_bool(b);
            }
        } else if value_type == "string" {
            let s = value.as_str().map(|s| s.to_string()).unwrap_or(display);
            cell.set_formula_result_string(s);
        } else {
            cell.set_formula_result_blank();
        }
    }
}

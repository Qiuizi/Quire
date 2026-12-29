//! 批量单元格补丁：先整体校验，再统一应用到内存模型（任何一条非法则整批不生效）。

use quire_core::AppError;

use crate::xlsx_edit::read::{build_cell, parse_address};
use crate::xlsx_edit::session::{CellKey, ExpectedCell, XlsxEditStore};
use crate::xlsx_edit::{normalize_formula, XlsxPatch, XlsxPatchResult};

struct ParsedPatch {
    sheet_index: u32,
    row: u32,
    col: u32,
    action: ParsedAction,
}

enum ParsedAction {
    String(String),
    Number(f64),
    Bool(bool),
    Formula { text: String, normalized: String },
    Clear,
}

fn parse_one(session_sheets: usize, patch: &XlsxPatch) -> Result<ParsedPatch, AppError> {
    let sheet_index = patch.sheet_index();
    if sheet_index as usize >= session_sheets {
        return Err(AppError::invalid_argument(format!(
            "工作表索引越界：{sheet_index}"
        )));
    }
    let (row, col) = parse_address(patch.address())?;
    let action = match patch {
        XlsxPatch::String { value, .. } => ParsedAction::String(value.clone()),
        XlsxPatch::Number { value, .. } => {
            if !value.is_finite() {
                return Err(AppError::invalid_argument_reason(
                    "数字不能为 NaN 或无穷大",
                    "nonFiniteNumber",
                ));
            }
            ParsedAction::Number(*value)
        }
        XlsxPatch::Bool { value, .. } => ParsedAction::Bool(*value),
        XlsxPatch::Formula { value, .. } => {
            let trimmed = value.trim();
            let text = trimmed
                .strip_prefix('=')
                .unwrap_or(trimmed)
                .trim()
                .to_string();
            if text.is_empty() {
                return Err(AppError::invalid_argument_reason(
                    "公式内容为空",
                    "emptyFormula",
                ));
            }
            let normalized = normalize_formula(&text);
            if normalized.is_empty() {
                return Err(AppError::invalid_argument_reason(
                    "公式内容为空",
                    "emptyFormula",
                ));
            }
            ParsedAction::Formula { text, normalized }
        }
        XlsxPatch::Clear { .. } => ParsedAction::Clear,
    };
    Ok(ParsedPatch {
        sheet_index,
        row,
        col,
        action,
    })
}

/// 先校验整批补丁（任一非法 → INVALID_ARGUMENT 且整批不生效），再应用并返回 changed 新单元格。
pub fn apply_patches(
    store: &XlsxEditStore,
    session_id: &str,
    patches: &[XlsxPatch],
) -> Result<XlsxPatchResult, AppError> {
    let mut inner = store.lock();
    let session = XlsxEditStore::require(&mut inner, session_id)?;
    let sheet_count = session.sheets.len();

    let mut parsed = Vec::with_capacity(patches.len());
    for patch in patches {
        parsed.push(parse_one(sheet_count, patch)?);
    }

    for p in &parsed {
        let sheet = session
            .book
            .sheet_mut(p.sheet_index as usize)
            .map_err(|_| AppError::invalid_argument(format!("工作表索引越界：{}", p.sheet_index)))?;
        let cell = sheet.cell_mut((p.col + 1, p.row + 1));
        match &p.action {
            ParsedAction::String(v) => {
                cell.set_value_string(v.clone());
            }
            ParsedAction::Number(v) => {
                cell.set_value_number(*v);
            }
            ParsedAction::Bool(v) => {
                cell.set_value_bool(*v);
            }
            ParsedAction::Formula { text, .. } => {
                cell.set_blank();
                cell.set_formula(text.clone());
            }
            ParsedAction::Clear => {
                cell.set_blank();
            }
        }
    }

    let mut touched: Vec<CellKey> = Vec::new();
    for p in &parsed {
        let key = CellKey {
            sheet_index: p.sheet_index,
            row: p.row,
            col: p.col,
        };
        if !touched.contains(&key) {
            touched.push(key);
        }
    }

    if !parsed.is_empty() {
        session.dirty = true;
        session.session_revision += 1;
        for p in &parsed {
            let key = CellKey {
                sheet_index: p.sheet_index,
                row: p.row,
                col: p.col,
            };
            let expected = match &p.action {
                ParsedAction::String(v) => ExpectedCell::String(v.clone()),
                ParsedAction::Number(v) => ExpectedCell::Number(*v),
                ParsedAction::Bool(v) => ExpectedCell::Bool(*v),
                ParsedAction::Formula { normalized, .. } => ExpectedCell::Formula(normalized.clone()),
                ParsedAction::Clear => ExpectedCell::Clear,
            };
            session.record_modified(key, expected);
        }
    }

    let mut changed = Vec::with_capacity(touched.len());
    for key in touched {
        changed.push(build_cell(
            &session.book,
            key.sheet_index,
            key.row,
            key.col,
        )?);
    }

    let mut result = XlsxPatchResult {
        applied: parsed.len() as u32,
        changed,
        recalc: None,
    };
    drop(inner);
    crate::xlsx_edit::recalc::auto_recalc_after_patch(store, session_id, &mut result);
    Ok(result)
}
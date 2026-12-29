//! 窗口 / 单元格读取：把 umya 内存模型转成契约 `XlsxCell`（值、显示文本、公式、只读样式）。

use quire_core::AppError;
use umya_spreadsheet::EnumTrait;

use crate::xlsx_edit::session::{ExpectedCell, XlsxEditStore};
use crate::xlsx_edit::{
    normalize_formula, XlsxCell, XlsxCellStyle, XlsxWindow, MAX_COLS, MAX_ROWS, MAX_WINDOW_CELLS,
};

/// 解析 A1 地址，返回 0 基 `(row, col)`；非法地址返回 INVALID_ARGUMENT。
pub fn parse_address(address: &str) -> Result<(u32, u32), AppError> {
    let s = address.trim();
    if s.is_empty() {
        return Err(AppError::invalid_argument("单元格地址为空"));
    }
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_alphabetic() {
        i += 1;
    }
    if i == 0 || i > 3 || i == bytes.len() {
        return Err(AppError::invalid_argument(format!("非法单元格地址：{address}")));
    }
    let letters = &s[..i];
    let digits = &s[i..];
    if !digits.bytes().all(|b| b.is_ascii_digit()) || digits.starts_with('0') {
        return Err(AppError::invalid_argument(format!("非法单元格地址：{address}")));
    }
    let mut col: u32 = 0;
    for b in letters.bytes() {
        let d = (b.to_ascii_uppercase() - b'A') as u32 + 1;
        col = col
            .checked_mul(26)
            .and_then(|v| v.checked_add(d))
            .ok_or_else(|| AppError::invalid_argument(format!("非法单元格地址：{address}")))?;
    }
    let row: u32 = digits
        .parse()
        .map_err(|_| AppError::invalid_argument(format!("非法单元格地址：{address}")))?;
    if row == 0 || row > MAX_ROWS || col == 0 || col > MAX_COLS {
        return Err(AppError::invalid_argument(format!("单元格地址越界：{address}")));
    }
    Ok((row - 1, col - 1))
}

/// 0 基 `(row, col)` 转 A1 地址（列字母大写）。
pub fn format_address(row: u32, col: u32) -> String {
    let mut n = col + 1;
    let mut letters = Vec::new();
    loop {
        let rem = (n - 1) % 26;
        letters.push((b'A' + rem as u8) as char);
        if n <= 26 {
            break;
        }
        n = (n - 1) / 26;
    }
    let col_str: String = letters.into_iter().rev().collect();
    format!("{col_str}{}", row + 1)
}

fn strip_leading_eq(raw: &str) -> String {
    let t = raw.trim();
    t.strip_prefix('=').unwrap_or(t).trim().to_string()
}

fn format_number(v: f64) -> String {
    if !v.is_finite() {
        return String::new();
    }
    if v.fract() == 0.0 && v.abs() < 1e15 {
        format!("{}", v as i64)
    } else {
        format!("{v}")
    }
}

fn looks_like_date_format(code: &str) -> bool {
    let lower = code.to_ascii_lowercase();
    if lower.is_empty() || lower == "general" {
        return false;
    }
    lower.contains('y')
        || lower.contains('d')
        || lower.contains("h:")
        || lower.contains("m:")
        || lower.contains("mm")
        || code.contains('年')
        || code.contains('月')
        || code.contains('日')
}

fn color_to_hex(c: &umya_spreadsheet::Color, theme: &umya_spreadsheet::structs::drawing::Theme) -> Option<String> {
    if c.automatic() {
        return None;
    }
    let raw = c.argb_with_theme(theme);
    let s = raw.trim().trim_start_matches('#');
    let hex = if s.len() == 8 { &s[2..] } else { s };
    if hex.len() == 6 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        let upper = hex.to_ascii_uppercase();
        if upper == "000000" && raw.trim().trim_start_matches('#').starts_with("00") {
            return None;
        }
        Some(format!("#{upper}"))
    } else {
        None
    }
}

fn build_style(
    cell: Option<&umya_spreadsheet::Cell>,
    theme: &umya_spreadsheet::structs::drawing::Theme,
) -> Option<XlsxCellStyle> {
    let cell = cell?;
    let style = cell.style();
    let mut out = XlsxCellStyle::default();
    if let Some(font) = style.font() {
        out.bold = font.bold();
        out.italic = font.italic();
        out.font_color = color_to_hex(font.color(), theme);
    }
    if let Some(fmt) = style.number_format() {
        let code = fmt.format_code();
        if !code.is_empty() && code != "General" {
            out.number_format = Some(code.to_string());
        }
    }
    if let Some(fill) = style.fill() {
        if let Some(pf) = fill.pattern_fill() {
            if let Some(color) = pf.foreground_color() {
                out.fill_color = color_to_hex(color, theme);
            }
        }
    }
    if let Some(align) = style.alignment() {
        let h = align.horizontal().value_string();
        if !h.is_empty() && h != "general" {
            out.horizontal_align = Some(h.to_string());
        }
    }
    if out == XlsxCellStyle::default() {
        None
    } else {
        Some(out)
    }
}

/// 从内存模型读取一个单元格（值、显示文本、公式、只读样式）。
pub fn build_cell(
    book: &umya_spreadsheet::Workbook,
    sheet_index: u32,
    row: u32,
    col: u32,
) -> Result<XlsxCell, AppError> {
    let sheet = book
        .sheet(sheet_index as usize)
        .map_err(|_| AppError::invalid_argument(format!("工作表索引越界：{sheet_index}")))?;
    let cell = sheet.cell((col + 1, row + 1));
    let address = format_address(row, col);
    let theme = book.theme();
    let style = build_style(cell, theme);
    let date_like = style
        .as_ref()
        .and_then(|s| s.number_format.as_deref())
        .map(looks_like_date_format)
        .unwrap_or(false);

    let formula = cell
        .map(|c| strip_leading_eq(c.formula()))
        .filter(|f| !f.is_empty());

    let (value_type, value, display) = match cell.map(|c| c.raw_value()) {
        None => ("empty".to_string(), serde_json::Value::Null, String::new()),
        Some(umya_spreadsheet::CellRawValue::Empty) => {
            let display = formula
                .as_ref()
                .map(|f| format!("={f}"))
                .unwrap_or_default();
            ("empty".to_string(), serde_json::Value::Null, display)
        }
        Some(umya_spreadsheet::CellRawValue::String(s)) => (
            "string".to_string(),
            serde_json::Value::String(s.to_string()),
            s.to_string(),
        ),
        Some(umya_spreadsheet::CellRawValue::RichText(rt)) => {
            let text = rt.text().to_string();
            (
                "string".to_string(),
                serde_json::Value::String(text.clone()),
                text,
            )
        }
        Some(umya_spreadsheet::CellRawValue::Lazy(s)) => (
            "string".to_string(),
            serde_json::Value::String(s.to_string()),
            s.to_string(),
        ),
        Some(umya_spreadsheet::CellRawValue::Numeric(v)) => {
            let v = *v;
            let json_num = serde_json::Number::from_f64(v)
                .map(serde_json::Value::Number)
                .unwrap_or(serde_json::Value::Null);
            let formatted = cell
                .map(|c| c.formatted_value())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format_number(v));
            let ty = if date_like { "date" } else { "number" };
            (ty.to_string(), json_num, formatted)
        }
        Some(umya_spreadsheet::CellRawValue::Bool(b)) => (
            "bool".to_string(),
            serde_json::Value::Bool(*b),
            if *b { "TRUE" } else { "FALSE" }.to_string(),
        ),
        Some(umya_spreadsheet::CellRawValue::Error(e)) => {
            let text = e.to_string();
            (
                "error".to_string(),
                serde_json::Value::String(text.clone()),
                text,
            )
        }
    };

    Ok(XlsxCell {
        address,
        value_type,
        value,
        display,
        formula,
        style,
        recalc_state: None,
        unsupported: None,
    })
}

fn apply_recalc_overlay(session: &crate::xlsx_edit::session::Session, cell: &mut XlsxCell, sheet_index: u32, row: u32, col: u32) {
    let key = crate::xlsx_edit::session::CellKey { sheet_index, row, col };
    if let Some(stored) = session.recalc_cells.get(&key) {
        cell.value_type = stored.cell.value_type.clone();
        cell.value = stored.cell.value.clone();
        cell.display = stored.cell.display.clone();
        cell.recalc_state = Some(stored.recalc_state.clone());
        cell.unsupported = Some(stored.cell.unsupported);
    }
}

/// 读取窗口（rowStart / colStart 0 基；窗口单元格数上限 20000）。
pub fn build_window(
    store: &XlsxEditStore,
    session_id: &str,
    sheet_index: u32,
    row_start: u32,
    row_count: u32,
    col_start: u32,
    col_count: u32,
) -> Result<XlsxWindow, AppError> {
    let mut inner = store.lock();
    let session = XlsxEditStore::require(&mut inner, session_id)?;
    if sheet_index as usize >= session.sheets.len() {
        return Err(AppError::invalid_argument(format!(
            "工作表索引越界：{sheet_index}"
        )));
    }
    let total = (row_count as u64)
        .checked_mul(col_count as u64)
        .ok_or_else(|| AppError::invalid_argument_reason("窗口过大", "windowTooLarge"))?;
    if total > MAX_WINDOW_CELLS {
        return Err(AppError::invalid_argument_reason(
            format!("窗口单元格数超过上限 {MAX_WINDOW_CELLS}"),
            "windowTooLarge",
        ));
    }
    let row_end = row_start
        .checked_add(row_count)
        .ok_or_else(|| AppError::invalid_argument("窗口行范围溢出"))?;
    let col_end = col_start
        .checked_add(col_count)
        .ok_or_else(|| AppError::invalid_argument("窗口列范围溢出"))?;
    if row_end > MAX_ROWS || col_end > MAX_COLS {
        return Err(AppError::invalid_argument("窗口范围超过工作表最大行列"));
    }

    let book = &session.book;
    let mut cells = Vec::with_capacity(row_count as usize);
    for r in row_start..row_end {
        let mut row_cells = Vec::with_capacity(col_count as usize);
        for c in col_start..col_end {
            let mut cell = build_cell(book, sheet_index, r, c)?;
            apply_recalc_overlay(session, &mut cell, sheet_index, r, c);
            row_cells.push(cell);
        }
        cells.push(row_cells);
    }
    Ok(XlsxWindow {
        sheet_index,
        row_start,
        col_start,
        cells,
    })
}

/// 读取单个单元格。
pub fn cell_get(
    store: &XlsxEditStore,
    session_id: &str,
    sheet_index: u32,
    address: &str,
) -> Result<XlsxCell, AppError> {
    let (row, col) = parse_address(address)?;
    let mut inner = store.lock();
    let session = XlsxEditStore::require(&mut inner, session_id)?;
    if sheet_index as usize >= session.sheets.len() {
        return Err(AppError::invalid_argument(format!(
            "工作表索引越界：{sheet_index}"
        )));
    }
    let mut cell = build_cell(&session.book, sheet_index, row, col)?;
    apply_recalc_overlay(session, &mut cell, sheet_index, row, col);
    Ok(cell)
}

/// 由 `ExpectedCell` 生成与 `XlsxCell.formula` 同规则的展示/校验文本。
pub fn expected_formula_text(expected: &ExpectedCell) -> Option<String> {
    match expected {
        ExpectedCell::Formula(f) => Some(f.clone()),
        _ => None,
    }
}

/// 供 patch 模块复用：公式归一化后再存。
pub fn canonical_formula(raw: &str) -> String {
    normalize_formula(raw)
}
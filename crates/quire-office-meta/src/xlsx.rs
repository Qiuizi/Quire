//! XLSX 只读抽取：calamine 读取单元格值，zip 直读 workbook.xml 获取 hidden/veryHidden
//! 与工作表 XML 的冻结窗格（<pane state="frozen">）。

use std::collections::HashMap;
use std::io::Cursor;

use calamine::{open_workbook_auto_from_rs, Data, Reader, SheetVisible};
use quire_core::AppError;
use quick_xml::events::Event;
use serde::{Deserialize, Serialize};

use crate::limits::OfficeLimits;
use crate::outline::{
    xlsx_anchor_json, DocumentOutline, FrozenPane, OfficeTextUnit, SheetInfo,
};
use crate::zip_util::{attr_raw, attr_val_ci_ok, check_depth, open_zip, read_entry, xml_err, xml_reader};

#[derive(Debug, Clone, Default, PartialEq)]
pub struct XlsxExtract {
    pub sheets: Vec<SheetInfo>,
    pub units: Vec<OfficeTextUnit>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Default)]
struct WbSheet {
    name: String,
    hidden: bool,
    target: Option<String>,
}

fn parse_workbook(xml: &[u8], limits: &OfficeLimits) -> Result<Vec<WbSheet>, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut sheets = Vec::new();
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                if e.name().local_name().as_ref() == b"sheet" {
                    if let Some(s) = read_sheet_attrs(&e) {
                        sheets.push(s);
                    }
                }
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                if e.name().local_name().as_ref() == b"sheet" {
                    if let Some(s) = read_sheet_attrs(&e) {
                        sheets.push(s);
                    }
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(sheets)
}

fn read_sheet_attrs(e: &quick_xml::events::BytesStart<'_>) -> Option<WbSheet> {
    let name = attr_val_ci_ok(e, b"name")?;
    let state = attr_val_ci_ok(e, b"state").unwrap_or_default();
    let hidden = state == "hidden" || state == "veryHidden";
    let target = attr_raw(e, b"r:id");
    Some(WbSheet {
        name,
        hidden,
        target,
    })
}

/// 解析 `xl/_rels/workbook.xml.rels`，返回 rId → 工作表 zip 内路径。
fn parse_workbook_rels(xml: &[u8], limits: &OfficeLimits) -> Result<HashMap<String, String>, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut map = HashMap::new();
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(_e) => {
                depth += 1;
                check_depth(depth, limits)?;
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                if e.name().local_name().as_ref() == b"Relationship" {
                    let id = attr_val_ci_ok(&e, b"Id");
                    let target = attr_val_ci_ok(&e, b"Target");
                    if let (Some(id), Some(target)) = (id, target) {
                        let path = crate::pptx::resolve_target("xl", &target);
                        map.insert(id, path);
                    }
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(map)
}

fn parse_frozen_pane(xml: &[u8], limits: &OfficeLimits) -> Result<FrozenPane, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut pane = FrozenPane::default();
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                if e.name().local_name().as_ref() == b"pane" {
                    if let Some(p) = frozen_from_attrs(&e) {
                        pane = p;
                        break;
                    }
                }
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                if e.name().local_name().as_ref() == b"pane" {
                    if let Some(p) = frozen_from_attrs(&e) {
                        pane = p;
                        break;
                    }
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(pane)
}

fn frozen_from_attrs(e: &quick_xml::events::BytesStart<'_>) -> Option<FrozenPane> {
    let state = attr_val_ci_ok(e, b"state")?;
    if !state.starts_with("frozen") {
        return None;
    }
    let rows = attr_val_ci_ok(e, b"ySplit")
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v.max(0.0) as u32)
        .unwrap_or(0);
    let columns = attr_val_ci_ok(e, b"xSplit")
        .and_then(|v| v.parse::<f64>().ok())
        .map(|v| v.max(0.0) as u32)
        .unwrap_or(0);
    Some(FrozenPane { rows, columns })
}

fn col_letters(mut col: u32) -> String {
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

fn data_to_string(d: &Data) -> String {
    match d {
        Data::Empty => String::new(),
        Data::String(s) => s.trim().to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                format!("{f}")
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => {
            if *b {
                "TRUE".to_string()
            } else {
                "FALSE".to_string()
            }
        }
        Data::DateTime(dt) => format!("{dt:?}"),
        Data::DateTimeIso(s) => s.clone(),
        Data::DurationIso(s) => s.clone(),
        Data::Error(err) => format!("{err:?}"),
    }
}

fn normalize_cell_text(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

struct SheetData {
    row_count: u32,
    column_count: u32,
}

fn collect_sheet_data<R: Reader<Cursor<Vec<u8>>>>(
    wb: &mut R,
    name: &str,
    sheet_index: u32,
    limits: &OfficeLimits,
    total_cells: &mut usize,
    total_chars: &mut usize,
    truncated: &mut bool,
    units: &mut Vec<OfficeTextUnit>,
) -> SheetData {
    let range = match wb.worksheet_range(name) {
        Ok(r) => r,
        Err(_) => {
            return SheetData {
                row_count: 0,
                column_count: 0,
            };
        }
    };
    let (rows, cols) = range.get_size();
    let meta = SheetData {
        row_count: rows as u32,
        column_count: cols as u32,
    };
    if *total_chars >= limits.max_text_chars {
        *truncated = true;
        return meta;
    }
    let (base_row, base_col) = range.start().map(|(r, c)| (r, c)).unwrap_or((0, 0));
    'rows: for (ri, row) in range.rows().enumerate() {
        let mut cells: Vec<(u32, String)> = Vec::new();
        for (ci, cell) in row.iter().enumerate() {
            if matches!(cell, Data::Empty) {
                continue;
            }
            let raw = data_to_string(cell);
            if raw.is_empty() {
                continue;
            }
            if *total_cells >= limits.max_cells {
                *truncated = true;
                break 'rows;
            }
            *total_cells += 1;
            let text = normalize_cell_text(&raw);
            if !text.is_empty() {
                cells.push((base_col + ci as u32, text));
            }
        }
        if cells.is_empty() {
            continue;
        }
        let row_num = base_row + ri as u32 + 1;
        let first_col = cells.first().map(|c| c.0).unwrap_or(0);
        let last_col = cells.last().map(|c| c.0).unwrap_or(first_col);
        let line = cells
            .iter()
            .map(|(_, s)| s.as_str())
            .collect::<Vec<_>>()
            .join(" | ");
        let remaining = limits.max_text_chars.saturating_sub(*total_chars);
        let body: String = line.chars().take(remaining).collect();
        let cut = body.chars().count() < line.chars().count();
        if !body.is_empty() {
            *total_chars += body.chars().count();
            let range_str = format!(
                "{}{}:{}{}",
                col_letters(first_col),
                row_num,
                col_letters(last_col),
                row_num
            );
            units.push(OfficeTextUnit {
                unit_kind: "sheet".to_string(),
                unit_index: sheet_index,
                locator: xlsx_anchor_json(name, sheet_index, &range_str),
                body,
            });
        }
        if cut || *total_chars >= limits.max_text_chars {
            *truncated = true;
            break 'rows;
        }
    }
    meta
}

pub fn extract_xlsx(bytes: &[u8], limits: &OfficeLimits) -> Result<XlsxExtract, AppError> {
    // 1) zip 预检 + workbook 结构（hidden 状态、冻结窗格）。
    let (wb_sheets, frozen_map): (Vec<WbSheet>, HashMap<String, FrozenPane>) = {
        let mut zip = open_zip(bytes, limits)?;
        let mut total_read = 0u64;
        let wb_xml = read_entry(&mut zip, "xl/workbook.xml", limits, &mut total_read)?
            .ok_or_else(|| AppError::parse_failed("XLSX 缺少 xl/workbook.xml"))?;
        let wb_sheets = parse_workbook(&wb_xml, limits)?;
        let rels = match read_entry(&mut zip, "xl/_rels/workbook.xml.rels", limits, &mut total_read)? {
            Some(xml) => parse_workbook_rels(&xml, limits)?,
            None => HashMap::new(),
        };
        let mut frozen_map = HashMap::new();
        for s in &wb_sheets {
            if let Some(rid) = &s.target {
                if let Some(path) = rels.get(rid) {
                    if let Some(sheet_xml) = read_entry(&mut zip, path, limits, &mut total_read)? {
                        let pane = parse_frozen_pane(&sheet_xml, limits)?;
                        if pane.rows > 0 || pane.columns > 0 {
                            frozen_map.insert(s.name.clone(), pane);
                        }
                    }
                }
            }
        }
        (wb_sheets, frozen_map)
    };

    // 2) calamine 读取单元格值（Cursor 按值传入；Sheets 自身实现 Reader）。
    let mut wb = open_workbook_auto_from_rs(Cursor::new(bytes.to_vec())).map_err(|e| {
        AppError::parse_failed(format!("XLSX 解析失败：{e}"))
    })?;

    let mut sheets: Vec<SheetInfo> = Vec::new();
    let mut units: Vec<OfficeTextUnit> = Vec::new();
    let mut truncated = false;
    let mut total_cells = 0usize;
    let mut total_chars = 0usize;

    let meta: Vec<(String, bool)> = wb
        .sheets_metadata()
        .iter()
        .map(|s| {
            (
                s.name.clone(),
                matches!(s.visible, SheetVisible::Hidden | SheetVisible::VeryHidden),
            )
        })
        .collect();

    let limit = limits.max_sheets.min(meta.len());
    if meta.len() > limits.max_sheets {
        truncated = true;
    }

    for idx in 0..limit {
        let (name, meta_hidden) = meta[idx].clone();
        let sheet_index = idx as u32;
        let frozen = frozen_map.get(&name).copied().unwrap_or_default();
        let wb_hidden = wb_sheets
            .iter()
            .find(|s| s.name == name)
            .map(|s| s.hidden)
            .unwrap_or(false);
        let data = collect_sheet_data(
            &mut wb, &name, sheet_index, limits, &mut total_cells, &mut total_chars, &mut truncated,
            &mut units,
        );
        sheets.push(SheetInfo {
            index: sheet_index,
            name,
            row_count: data.row_count,
            column_count: data.column_count,
            frozen,
            hidden: meta_hidden || wb_hidden,
        });
    }

    Ok(XlsxExtract {
        sheets,
        units,
        truncated,
    })
}

pub fn xlsx_outline(extract: XlsxExtract) -> DocumentOutline {
    DocumentOutline {
        kind: "xlsx".into(),
        items: Vec::new(),
        slides: None,
        sheets: Some(extract.sheets),
        truncated: extract.truncated,
    }
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XlsxViewInfo {
    pub sheet_index: u32,
    pub frozen: FrozenPane,
    pub auto_filter: bool,
    pub auto_filter_ref: Option<String>,
    /// Number of repeating header rows from the workbook's `_xlnm.Print_Titles` defined name (0 = none).
    pub print_title_rows: u32,
}

fn print_title_row_count(ref_text: &str) -> u32 {
    let first_area = ref_text.split(',').next().unwrap_or("").trim();
    let rhs = first_area.rsplit_once('!').map(|(_, r)| r).unwrap_or(first_area).trim();
    let mut parts = rhs.split(':');
    let first = parts.next().unwrap_or("");
    let second = parts.next().unwrap_or(first);
    let digits = |s: &str| -> Option<u32> {
        let d: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
        if d.is_empty() { None } else { d.parse::<u32>().ok() }
    };
    match (digits(first), digits(second)) {
        (Some(a), Some(b)) if a > 0 && b > 0 => b.saturating_sub(a) + 1,
        _ => 0,
    }
}

fn parse_print_title_rows(xml: &[u8], sheet_index: u32, _limits: &OfficeLimits) -> Result<u32, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut active = false;
    let mut text = String::new();
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) if e.name().local_name().as_ref() == b"definedName" => {
                let name = attr_val_ci_ok(&e, b"name").unwrap_or_default();
                let local = attr_val_ci_ok(&e, b"localSheetId").and_then(|v| v.trim().parse::<u32>().ok());
                active = name == "_xlnm.Print_Titles" && local == Some(sheet_index);
                text.clear();
            }
            Ok(Event::End(e)) if e.name().local_name().as_ref() == b"definedName" => {
                if active {
                    let rows = print_title_row_count(&text);
                    active = false;
                    if rows > 0 {
                        return Ok(rows);
                    }
                }
            }
            Ok(Event::Text(e)) if active => {
                text.push_str(&crate::zip_util::text_content(&e)?);
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(xml_err(e)),
            _ => {}
        }
    }
    Ok(0)
}

fn parse_auto_filter(xml: &[u8], _limits: &OfficeLimits) -> Result<Option<String>, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                if e.name().local_name().as_ref() == b"autoFilter" {
                    for a in e.attributes().flatten() {
                        if a.key.local_name().as_ref() == b"ref" {
                            if let Ok(v) = a.unescape_value() {
                                return Ok(Some(v.into_owned()));
                            }
                        }
                    }
                    return Ok(Some(String::new()));
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => return Err(AppError::parse_failed(format!("XLSX 解析失败：{e}"))),
            _ => {}
        }
    }
    Ok(None)
}

/// v0.4.0 B9：只读返回某工作表的冻结窗格与自动筛选信息。
pub fn xlsx_view_info(
    bytes: &[u8],
    sheet_index: u32,
    limits: &OfficeLimits,
) -> Result<XlsxViewInfo, AppError> {
    let mut zip = open_zip(bytes, limits)?;
    let mut total_read = 0u64;
    let wb_xml = read_entry(&mut zip, "xl/workbook.xml", limits, &mut total_read)?
        .ok_or_else(|| AppError::parse_failed("XLSX 缺少 xl/workbook.xml"))?;
    let wb_sheets = parse_workbook(&wb_xml, limits)?;
    if sheet_index as usize >= wb_sheets.len() {
        return Err(AppError::invalid_argument(format!("sheetIndex 越界：{sheet_index}")));
    }
    let rels = match read_entry(&mut zip, "xl/_rels/workbook.xml.rels", limits, &mut total_read)? {
        Some(xml) => parse_workbook_rels(&xml, limits)?,
        None => HashMap::new(),
    };
    let sheet = &wb_sheets[sheet_index as usize];
    let print_title_rows = parse_print_title_rows(&wb_xml, sheet_index, limits)?;
    let mut frozen = FrozenPane::default();
    let mut auto_filter_ref = None;
    if let Some(rid) = &sheet.target {
        if let Some(path) = rels.get(rid) {
            if let Some(sheet_xml) = read_entry(&mut zip, path, limits, &mut total_read)? {
                frozen = parse_frozen_pane(&sheet_xml, limits)?;
                auto_filter_ref = parse_auto_filter(&sheet_xml, limits)?;
            }
        }
    }
    Ok(XlsxViewInfo {
        sheet_index,
        frozen,
        auto_filter: auto_filter_ref.is_some(),
        auto_filter_ref,
        print_title_rows,
    })
}

//! DOCX 只读抽取：word/document.xml 单遍扫描（标题大纲 + 段落纯文本流），
//! word/styles.xml 解析样式继承链与中文标题样式。

use std::collections::HashMap;

use quire_core::AppError;
use quick_xml::events::Event;

use crate::limits::OfficeLimits;
use crate::outline::{
    build_outline_tree, docx_anchor_json, DocumentOutline, OfficeTextUnit, OutlineItem,
};
use crate::zip_util::{attr_val_ci_ok, check_depth, open_zip, read_entry, text_content, xml_err, xml_reader};

const DOC_PART: &str = "word/document.xml";

#[derive(Debug, Clone, Default, PartialEq)]
pub struct DocxExtract {
    pub items: Vec<OutlineItem>,
    pub units: Vec<OfficeTextUnit>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Default)]
struct StyleDef {
    name: String,
    based_on: Option<String>,
    outline_lvl: Option<u8>,
}

fn truncate_chars(s: &str, max: usize) -> (String, bool) {
    let mut out = String::new();
    for (i, ch) in s.chars().enumerate() {
        if i >= max {
            return (out, true);
        }
        out.push(ch);
    }
    (out, false)
}

fn parse_heading_number(rest: &str) -> Option<u8> {
    if rest.is_empty() || rest.chars().count() > 1 {
        if rest.is_empty() {
            return None;
        }
    }
    let mut digits = String::new();
    for ch in rest.chars() {
        let ascii = match ch {
            '0'..='9' => ch,
            '０'..='９' => char::from_u32(ch as u32 - 0xFF10 + '0' as u32)?,
            _ => return None,
        };
        digits.push(ascii);
    }
    let n: u8 = digits.parse().ok()?;
    if (1..=6).contains(&n) {
        Some(n)
    } else {
        None
    }
}

/// 样式名 / 样式 ID 匹配 `heading 1..6` 或 `标题 1..6`。
fn heading_from_style_name(raw: &str) -> Option<u8> {
    let compact: String = raw
        .trim()
        .to_lowercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if let Some(rest) = compact.strip_prefix("heading") {
        if let Some(level) = parse_heading_number(rest) {
            return Some(level);
        }
    }
    if let Some(rest) = compact.strip_prefix("标题") {
        if let Some(level) = parse_heading_number(rest) {
            return Some(level);
        }
    }
    None
}

fn parse_styles(xml: &[u8], limits: &OfficeLimits) -> Result<HashMap<String, StyleDef>, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut styles: HashMap<String, StyleDef> = HashMap::new();
    let mut current_id: Option<String> = None;
    let mut current: StyleDef = StyleDef::default();
    let mut current_is_paragraph = true;

    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                let local: &[u8] = ln.as_ref();
                match local {
                    b"style" => {
                        current_id = attr_val_ci_ok(&e, b"styleId");
                        current_is_paragraph = attr_val_ci_ok(&e, b"type")
                            .map(|t| t == "paragraph")
                            .unwrap_or(true);
                        current = StyleDef::default();
                    }
                    b"name" => {
                        if current_id.is_some() {
                            if let Some(v) = attr_val_ci_ok(&e, b"val") {
                                current.name = v;
                            }
                        }
                    }
                    b"basedOn" => {
                        if current_id.is_some() {
                            current.based_on = attr_val_ci_ok(&e, b"val");
                        }
                    }
                    b"outlineLvl" => {
                        if current_id.is_some() {
                            if let Some(v) = attr_val_ci_ok(&e, b"val").and_then(|s| s.parse::<u8>().ok()) {
                                current.outline_lvl = if v <= 8 { Some(v) } else { None };
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                let local: &[u8] = ln.as_ref();
                match local {
                    b"name" => {
                        if current_id.is_some() {
                            if let Some(v) = attr_val_ci_ok(&e, b"val") {
                                current.name = v;
                            }
                        }
                    }
                    b"basedOn" => {
                        if current_id.is_some() {
                            current.based_on = attr_val_ci_ok(&e, b"val");
                        }
                    }
                    b"outlineLvl" => {
                        if current_id.is_some() {
                            if let Some(v) = attr_val_ci_ok(&e, b"val").and_then(|s| s.parse::<u8>().ok()) {
                                current.outline_lvl = if v <= 8 { Some(v) } else { None };
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                let qn = e.name();
                let ln = qn.local_name();
                if ln.as_ref() == b"style" {
                    if let Some(id) = current_id.take() {
                        if current_is_paragraph {
                            styles.insert(id, std::mem::take(&mut current));
                        }
                    }
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(styles)
}

fn style_level(styles: &HashMap<String, StyleDef>, style_id: &str) -> Option<u8> {
    // 沿 basedOn 链收集（最多 8 层，防止循环）。
    let mut chain: Vec<String> = Vec::new();
    let mut cur = Some(style_id.to_string());
    while let Some(id) = cur {
        if chain.len() >= 8 || chain.contains(&id) {
            break;
        }
        cur = styles.get(&id).and_then(|s| s.based_on.clone());
        chain.push(id);
    }
    // 1) 样式 outlineLvl（含继承）。
    for id in &chain {
        if let Some(def) = styles.get(id) {
            if let Some(lvl) = def.outline_lvl {
                return if lvl <= 5 { Some(lvl + 1) } else { None };
            }
        }
    }
    // 2) 样式名 / 样式 ID 匹配 heading 1..6 / 标题 1..6。
    for id in &chain {
        if let Some(def) = styles.get(id) {
            if let Some(level) = heading_from_style_name(&def.name) {
                return Some(level);
            }
        }
        if let Some(level) = heading_from_style_name(id) {
            return Some(level);
        }
    }
    None
}

#[derive(Default)]
struct PendingPara {
    index: u32,
    style: Option<String>,
    outline_lvl: Option<u8>,
    text: String,
    in_t: bool,
    del_depth: usize,
}

pub fn extract_docx(bytes: &[u8], limits: &OfficeLimits) -> Result<DocxExtract, AppError> {
    let mut zip = open_zip(bytes, limits)?;
    let mut total_read = 0u64;
    let doc_xml = read_entry(&mut zip, DOC_PART, limits, &mut total_read)?
        .ok_or_else(|| AppError::parse_failed("DOCX 缺少 word/document.xml"))?;
    let styles = match read_entry(&mut zip, "word/styles.xml", limits, &mut total_read)? {
        Some(xml) => parse_styles(&xml, limits)?,
        None => HashMap::new(),
    };
    parse_document(&doc_xml, &styles, limits)
}

fn parse_document(
    xml: &[u8],
    styles: &HashMap<String, StyleDef>,
    limits: &OfficeLimits,
) -> Result<DocxExtract, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut next_index: u32 = 0;
    let mut cur: Option<PendingPara> = None;
    let mut flat: Vec<(u8, OutlineItem)> = Vec::new();
    let mut units: Vec<OfficeTextUnit> = Vec::new();
    let mut total_chars = 0usize;
    let mut truncated = false;

    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                let local: &[u8] = ln.as_ref();
                match local {
                    b"p" => {
                        if next_index as usize >= limits.max_paragraphs {
                            truncated = true;
                            break;
                        }
                        cur = Some(PendingPara {
                            index: next_index,
                            ..Default::default()
                        });
                        next_index += 1;
                    }
                    b"pStyle" => {
                        if let Some(p) = cur.as_mut() {
                            p.style = attr_val_ci_ok(&e, b"val");
                        }
                    }
                    b"outlineLvl" => {
                        if let Some(p) = cur.as_mut() {
                            if let Some(v) =
                                attr_val_ci_ok(&e, b"val").and_then(|s| s.parse::<u8>().ok())
                            {
                                p.outline_lvl = if v <= 8 { Some(v) } else { None };
                            }
                        }
                    }
                    b"t" => {
                        if let Some(p) = cur.as_mut() {
                            p.in_t = true;
                        }
                    }
                    b"del" => {
                        if let Some(p) = cur.as_mut() {
                            p.del_depth += 1;
                        }
                    }
                    b"tab" => {
                        if let Some(p) = cur.as_mut() {
                            if p.del_depth == 0 {
                                p.text.push('\t');
                            }
                        }
                    }
                    b"br" => {
                        if let Some(p) = cur.as_mut() {
                            if p.del_depth == 0 {
                                p.text.push('\n');
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                let local: &[u8] = ln.as_ref();
                match local {
                    b"p" => {
                        if next_index as usize >= limits.max_paragraphs {
                            truncated = true;
                            break;
                        }
                        next_index += 1;
                    }
                    b"pStyle" => {
                        if let Some(p) = cur.as_mut() {
                            p.style = attr_val_ci_ok(&e, b"val");
                        }
                    }
                    b"outlineLvl" => {
                        if let Some(p) = cur.as_mut() {
                            if let Some(v) =
                                attr_val_ci_ok(&e, b"val").and_then(|s| s.parse::<u8>().ok())
                            {
                                p.outline_lvl = if v <= 8 { Some(v) } else { None };
                            }
                        }
                    }
                    b"tab" => {
                        if let Some(p) = cur.as_mut() {
                            if p.del_depth == 0 {
                                p.text.push('\t');
                            }
                        }
                    }
                    b"br" => {
                        if let Some(p) = cur.as_mut() {
                            if p.del_depth == 0 {
                                p.text.push('\n');
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                let qn = e.name();
                let ln = qn.local_name();
                let local: &[u8] = ln.as_ref();
                match local {
                    b"t" => {
                        if let Some(p) = cur.as_mut() {
                            p.in_t = false;
                        }
                    }
                    b"del" => {
                        if let Some(p) = cur.as_mut() {
                            p.del_depth = p.del_depth.saturating_sub(1);
                        }
                    }
                    b"p" => {
                        let Some(p) = cur.take() else { continue };
                        let text = p.text.trim().to_string();
                        if text.is_empty() {
                            continue;
                        }
                        let level = match p.outline_lvl {
                            Some(v) => {
                                if v <= 5 {
                                    Some(v + 1)
                                } else {
                                    None
                                }
                            }
                            None => p
                                .style
                                .as_deref()
                                .and_then(|sid| style_level(styles, sid)),
                        };
                        if let Some(level) = level {
                            if flat.len() >= limits.max_outline_items {
                                truncated = true;
                            } else {
                                let char_end = text.chars().count() as u32;
                                flat.push((
                                    level,
                                    OutlineItem {
                                        level,
                                        title: text.clone(),
                                        locator: docx_anchor_json(DOC_PART, p.index, 0, char_end),
                                        children: Vec::new(),
                                    },
                                ));
                            }
                        }
                        let remaining = limits.max_text_chars.saturating_sub(total_chars);
                        let (body, cut) = truncate_chars(&text, remaining);
                        if cut {
                            truncated = true;
                        }
                        let char_end = body.chars().count() as u32;
                        total_chars += char_end as usize;
                        units.push(OfficeTextUnit {
                            unit_kind: "paragraph".to_string(),
                            unit_index: p.index,
                            locator: docx_anchor_json(DOC_PART, p.index, 0, char_end),
                            body,
                        });
                        if cut || total_chars >= limits.max_text_chars {
                            truncated = true;
                            break;
                        }
                    }
                    _ => {}
                }
            }
            Event::Text(t) => {
                if let Some(p) = cur.as_mut() {
                    if p.in_t && p.del_depth == 0 {
                        let s = text_content(&t)?;
                        p.text.push_str(&s);
                    }
                }
            }
            Event::CData(c) => {
                if let Some(p) = cur.as_mut() {
                    if p.in_t && p.del_depth == 0 {
                        p.text.push_str(&String::from_utf8_lossy(c.as_ref()));
                    }
                }
            }
            Event::DocType(_) => { /* 忽略 DTD，不做实体扩展 */ }
            Event::Eof => break,
            _ => {}
        }
    }

    Ok(DocxExtract {
        items: build_outline_tree(flat),
        units,
        truncated,
    })
}

pub fn docx_outline(extract: DocxExtract) -> DocumentOutline {
    DocumentOutline {
        kind: "docx".into(),
        items: extract.items,
        slides: None,
        sheets: None,
        truncated: extract.truncated,
    }
}
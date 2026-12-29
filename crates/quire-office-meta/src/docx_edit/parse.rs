//! DOCX document.xml 字节区间解析与 styles.xml 样式表。

use std::collections::{BTreeMap, BTreeSet, HashMap};

use quick_xml::events::Event;
use quire_core::AppError;

use super::{
    text_hash, DocxBlock, DocxParagraphFormat, DocxRun, DocxTablePosition,
};
use crate::limits::OfficeLimits;
use crate::zip_util::{attr_raw, attr_val_ci_ok, check_depth, text_content, xml_err, xml_reader};

#[derive(Debug, Clone, Default)]
pub struct StyleDef {
    pub name: String,
    pub based_on: Option<String>,
    pub outline_lvl: Option<u8>,
    pub is_paragraph: bool,
}

#[derive(Debug, Clone, Default)]
pub struct StyleSet {
    pub ids: BTreeSet<String>,
    pub defs: HashMap<String, StyleDef>,
}

fn parse_heading_number(rest: &str) -> Option<u8> {
    if rest.is_empty() {
        return None;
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
    if rest.chars().count() > 1 {
        return None;
    }
    let n: u8 = digits.parse().ok()?;
    if (1..=6).contains(&n) {
        Some(n)
    } else {
        None
    }
}

pub fn heading_from_style_name(raw: &str) -> Option<u8> {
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

pub fn parse_styles(xml: &[u8], limits: &OfficeLimits) -> Result<StyleSet, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut set = StyleSet::default();
    let mut current_id: Option<String> = None;
    let mut current: StyleDef = StyleDef::default();

    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        let is_start = matches!(&ev, Event::Start(_));
        let is_empty = matches!(&ev, Event::Empty(_));
        match ev {
            Event::Start(e) | Event::Empty(e) => {
                if is_start {
                    depth += 1;
                    check_depth(depth, limits)?;
                } else {
                    check_depth(depth + 1, limits)?;
                }
                let qn = e.name();
                let local = qn.local_name();
                match local.as_ref() {
                    b"style" => {
                        current_id = attr_raw(&e, b"w:styleId")
                            .or_else(|| attr_val_ci_ok(&e, b"styleId"));
                        let ty = attr_raw(&e, b"w:type").or_else(|| attr_val_ci_ok(&e, b"type"));
                        current = StyleDef {
                            is_paragraph: ty.as_deref().map(|t| t == "paragraph").unwrap_or(true),
                            ..Default::default()
                        };
                    }
                    b"name" => {
                        if current_id.is_some() {
                            if let Some(v) = attr_raw(&e, b"w:val")
                                .or_else(|| attr_val_ci_ok(&e, b"val"))
                            {
                                current.name = v;
                            }
                        }
                    }
                    b"basedOn" => {
                        if current_id.is_some() {
                            current.based_on = attr_raw(&e, b"w:val")
                                .or_else(|| attr_val_ci_ok(&e, b"val"));
                        }
                    }
                    b"outlineLvl" => {
                        if current_id.is_some() {
                            if let Some(v) = attr_raw(&e, b"w:val")
                                .or_else(|| attr_val_ci_ok(&e, b"val"))
                                .and_then(|s| s.parse::<u8>().ok())
                            {
                                current.outline_lvl = if v <= 8 { Some(v) } else { None };
                            }
                        }
                    }
                    _ => {}
                }
                if is_empty && local.as_ref() == b"style" {
                    if let Some(id) = current_id.take() {
                        if current.is_paragraph {
                            set.ids.insert(id.clone());
                            set.defs.insert(id, std::mem::take(&mut current));
                        }
                    }
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                let qn = e.name();
                if qn.local_name().as_ref() == b"style" {
                    if let Some(id) = current_id.take() {
                        if current.is_paragraph {
                            set.ids.insert(id.clone());
                            set.defs.insert(id, std::mem::take(&mut current));
                        }
                    }
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(set)
}

impl StyleSet {
    pub fn heading_level(&self, style_id: &str) -> Option<u8> {
        let mut chain: Vec<String> = Vec::new();
        let mut cur = Some(style_id.to_string());
        while let Some(id) = cur {
            if chain.len() >= 8 || chain.contains(&id) {
                break;
            }
            cur = self.defs.get(&id).and_then(|s| s.based_on.clone());
            chain.push(id);
        }
        for id in &chain {
            if let Some(def) = self.defs.get(id) {
                if let Some(lvl) = def.outline_lvl {
                    return if lvl <= 5 { Some(lvl + 1) } else { None };
                }
            }
        }
        for id in &chain {
            if let Some(def) = self.defs.get(id) {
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

    pub fn contains(&self, style_id: &str) -> bool {
        self.ids.contains(style_id)
    }
}

#[derive(Debug, Clone, Default)]
pub struct RunStyle {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub font_family: Option<String>,
    pub font_size_pt: Option<f64>,
    pub color: Option<String>,
}

fn bool_val(e: &quick_xml::events::BytesStart<'_>, default: bool) -> bool {
    match attr_raw(e, b"w:val").or_else(|| attr_val_ci_ok(e, b"val")) {
        None => default,
        Some(v) => !matches!(v.to_ascii_lowercase().as_str(), "0" | "false" | "off" | "none"),
    }
}

pub fn parse_rpr_style(xml: &[u8], span: Option<(usize, usize)>) -> RunStyle {
    let mut style = RunStyle::default();
    let Some((start, end)) = span else {
        return style;
    };
    if start >= end || end > xml.len() {
        return style;
    }
    let slice = &xml[start..end];
    let mut reader = xml_reader(slice);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let ev = match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(e) => e,
        };
        let e = match &ev {
            Event::Start(e) | Event::Empty(e) => e,
            _ => continue,
        };
        match e.name().local_name().as_ref() {
            b"b" => style.bold = bool_val(e, true),
            b"i" => style.italic = bool_val(e, true),
            b"strike" => style.strike = bool_val(e, true),
            b"u" => {
                style.underline = match attr_raw(e, b"w:val").or_else(|| attr_val_ci_ok(e, b"val")) {
                    None => true,
                    Some(v) => v.to_ascii_lowercase() != "none",
                };
            }
            b"rFonts" => {
                let pick = |local: &[u8]| attr_raw(e, local).filter(|s| !s.trim().is_empty());
                style.font_family = pick(b"w:ascii")
                    .or_else(|| pick(b"w:eastAsia"))
                    .or_else(|| pick(b"w:hAnsi"))
                    .or_else(|| pick(b"w:cs"));
            }
            b"sz" => {
                if let Some(v) = attr_raw(e, b"w:val")
                    .or_else(|| attr_val_ci_ok(e, b"val"))
                    .and_then(|s| s.parse::<f64>().ok())
                {
                    style.font_size_pt = Some(v / 2.0);
                }
            }
            b"color" => {
                if let Some(v) = attr_raw(e, b"w:val").or_else(|| attr_val_ci_ok(e, b"val")) {
                    let v = v.trim().trim_start_matches('#').to_ascii_uppercase();
                    if v.len() == 6 && v.chars().all(|c| c.is_ascii_hexdigit()) {
                        style.color = Some(v);
                    }
                }
            }
            _ => {}
        }
    }
    style
}

fn attr_local_map(e: &quick_xml::events::BytesStart<'_>) -> BTreeMap<String, String> {
    let mut m = BTreeMap::new();
    for a in e.attributes().flatten() {
        if let Ok(v) = a.unescape_value() {
            m.insert(String::from_utf8_lossy(a.key.local_name().as_ref()).into_owned(), v.into_owned());
        }
    }
    m
}

pub fn parse_ppr(
    xml: &[u8],
    span: Option<(usize, usize)>,
    styles: &StyleSet,
) -> (Option<String>, Option<u8>, Option<DocxParagraphFormat>) {
    let Some((start, end)) = span else {
        return (None, None, Some(DocxParagraphFormat::default()));
    };
    if start >= end || end > xml.len() {
        return (None, None, Some(DocxParagraphFormat::default()));
    }
    let slice = &xml[start..end];
    let mut reader = xml_reader(slice);
    let mut buf = Vec::new();
    let mut fmt = DocxParagraphFormat::default();
    let mut style_id: Option<String> = None;
    loop {
        buf.clear();
        let ev = match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(e) => e,
        };
        let e = match &ev {
            Event::Start(e) | Event::Empty(e) => e,
            _ => continue,
        };
        match e.name().local_name().as_ref() {
            b"pStyle" => {
                style_id = attr_raw(e, b"w:val").or_else(|| attr_val_ci_ok(e, b"val"));
            }
            b"jc" => {
                if let Some(v) = attr_raw(e, b"w:val").or_else(|| attr_val_ci_ok(e, b"val")) {
                    fmt.align = match v.as_str() {
                        "left" | "start" => Some("left".into()),
                        "center" => Some("center".into()),
                        "right" | "end" => Some("right".into()),
                        "both" | "justify" => Some("both".into()),
                        _ => None,
                    };
                }
            }
            b"spacing" => {
                let m = attr_local_map(e);
                if let Some(v) = m.get("before").and_then(|s| s.parse::<f64>().ok()) {
                    fmt.space_before_pt = Some(v / 20.0);
                }
                if let Some(v) = m.get("after").and_then(|s| s.parse::<f64>().ok()) {
                    fmt.space_after_pt = Some(v / 20.0);
                }
                if let Some(v) = m.get("line").and_then(|s| s.parse::<f64>().ok()) {
                    let rule = m.get("lineRule").map(|s| s.as_str()).unwrap_or("auto");
                    if rule == "auto" {
                        fmt.line_spacing = Some(v / 240.0);
                    }
                }
            }
            b"ind" => {
                let m = attr_local_map(e);
                if let Some(v) = m.get("firstLine").and_then(|s| s.parse::<f64>().ok()) {
                    fmt.first_line_indent_pt = Some(v / 20.0);
                }
                if let Some(v) = m.get("left").or_else(|| m.get("start")).and_then(|s| s.parse::<f64>().ok()) {
                    fmt.left_indent_pt = Some(v / 20.0);
                }
                if let Some(v) = m.get("right").or_else(|| m.get("end")).and_then(|s| s.parse::<f64>().ok()) {
                    fmt.right_indent_pt = Some(v / 20.0);
                }
            }
            _ => {}
        }
    }
    let heading = style_id.as_deref().and_then(|id| styles.heading_level(id));
    (style_id, heading, Some(fmt))
}

fn complex_reason(local: &[u8]) -> Option<&'static str> {
    match local {
        b"ins" | b"del" | b"moveFrom" | b"moveTo" => Some("revision"),
        b"oMath" | b"oMathPara" => Some("math"),
        b"fldChar" | b"instrText" | b"fldSimple" => Some("field"),
        b"sdt" => Some("sdt"),
        b"hyperlink" => Some("hyperlink"),
        b"bookmarkStart" | b"bookmarkEnd" => Some("bookmark"),
        b"footnoteReference" | b"endnoteReference" => Some("noteRef"),
        b"drawing" | b"pict" | b"txbxContent" => Some("drawing"),
        b"object" => Some("object"),
        b"altChunk" => Some("altChunk"),
        b"customXml" | b"smartTag" | b"subDoc" | b"ruby" | b"bdo" | b"dir" => Some("unknown"),
        _ => None,
    }
}

#[derive(Debug, Clone)]
pub struct ParaSpan {
    pub paragraph_index: u32,
    pub start: usize,
    pub end: usize,
    pub open_end: usize,
    pub close_start: usize,
    pub p_pr: Option<(usize, usize)>,
}

#[derive(Debug, Clone)]
pub struct ParsedDocument {
    pub blocks: Vec<DocxBlock>,
    pub spans: Vec<ParaSpan>,
    pub has_alt_chunk: bool,
    pub track_revisions: bool,
    pub bookmarks: Vec<super::DocxBookmark>,
}

#[derive(Debug, Clone)]
struct RunDraft {
    start: usize,
    end: usize,
    rpr: Option<(usize, usize)>,
    text: String,
}

#[derive(Debug, Clone)]
struct ParaDraft {
    index: u32,
    span_start: usize,
    open_end: usize,
    p_pr: Option<(usize, usize)>,
    ppr_start: Option<usize>,
    reasons: BTreeSet<String>,
    table: Option<DocxTablePosition>,
    runs: Vec<RunDraft>,
    current_run: Option<RunDraft>,
    rpr_start: Option<usize>,
    r_run_start: Option<usize>,
    in_t: bool,
    t_start: usize,
    hyperlinks: Vec<HyperlinkDraft>,
    cur_link: Option<HyperlinkDraft>,
}

#[derive(Debug, Clone)]
struct HyperlinkDraft {
    char_start: u32,
    char_end: u32,
    rid: Option<String>,
    anchor: Option<String>,
}

fn draft_chars(p: &ParaDraft) -> u32 {
    let done: u32 = p.runs.iter().map(|r| r.text.chars().count() as u32).sum();
    let cur = p
        .current_run
        .as_ref()
        .map(|r| r.text.chars().count() as u32)
        .unwrap_or(0);
    done + cur
}

#[derive(Debug, Clone)]
struct TableFrame {
    table_index: u32,
    row: u32,
    row_count: u32,
    col: u32,
    col_count: u32,
}

pub fn parse_document(
    xml: &[u8],
    styles: &StyleSet,
    limits: &OfficeLimits,
    track_revisions: bool,
) -> Result<ParsedDocument, AppError> {
    parse_document_with_numbering(xml, styles, None, limits, track_revisions)
}

pub fn parse_document_with_numbering(
    xml: &[u8],
    styles: &StyleSet,
    numbering_xml: Option<&[u8]>,
    limits: &OfficeLimits,
    track_revisions: bool,
) -> Result<ParsedDocument, AppError> {
    parse_document_full(xml, styles, numbering_xml, None, limits, track_revisions)
}

/// 解析 document.xml 的全部段落，并携带 numbering.xml 与 rels 解析列表与超链接目标。
pub fn parse_document_full(
    xml: &[u8],
    styles: &StyleSet,
    numbering_xml: Option<&[u8]>,
    rels_xml: Option<&[u8]>,
    limits: &OfficeLimits,
    track_revisions: bool,
) -> Result<ParsedDocument, AppError> {
    let numbering = super::numbering::NumberingSet::parse(numbering_xml);
    let rels = rels_map(rels_xml);
    parse_document_inner(xml, styles, &numbering, &rels, limits, track_revisions)
}

/// 从 document.xml.rels 解析 Id -> Target。
pub fn rels_map(rels_xml: Option<&[u8]>) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let Some(xml) = rels_xml else { return map };
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Empty(e)) | Ok(Event::Start(e)) => {
                if e.name().local_name().as_ref() == b"Relationship" {
                    let mut id = None;
                    let mut target = None;
                    for a in e.attributes().flatten() {
                        let k = a.key.local_name();
                        if let Ok(v) = a.unescape_value() {
                            if k.as_ref() == b"Id" {
                                id = Some(v.into_owned());
                            } else if k.as_ref() == b"Target" {
                                target = Some(v.into_owned());
                            }
                        }
                    }
                    if let (Some(i), Some(t)) = (id, target) {
                        map.insert(i, t);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    map
}

fn parse_document_inner(
    xml: &[u8],
    styles: &StyleSet,
    numbering: &super::numbering::NumberingSet,
    rels: &std::collections::HashMap<String, String>,
    limits: &OfficeLimits,
    track_revisions: bool,
) -> Result<ParsedDocument, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut stack: Vec<ParaDraft> = Vec::new();
    let mut completed: Vec<(DocxBlock, ParaSpan)> = Vec::new();
    let mut next_index: u32 = 0;
    let mut tables: Vec<TableFrame> = Vec::new();
    let mut next_table_index: u32 = 0;
    let mut active_reasons: BTreeMap<&'static str, usize> = BTreeMap::new();
    let mut has_alt_chunk = false;
    let mut bookmarks: Vec<super::DocxBookmark> = Vec::new();

    loop {
        let prev = reader.buffer_position() as usize;
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        let after = reader.buffer_position() as usize;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                let local = e.name().local_name();
                let local = local.as_ref();
                if let Some(reason) = complex_reason(local) {
                    *active_reasons.entry(reason).or_insert(0) += 1;
                    if let Some(p) = stack.last_mut() {
                        p.reasons.insert(reason.to_string());
                    }
                    if reason == "altChunk" {
                        has_alt_chunk = true;
                    }
                }
                match local {
                    b"tbl" => {
                        tables.push(TableFrame {
                            table_index: next_table_index,
                            row: 0,
                            row_count: 0,
                            col: 0,
                            col_count: 0,
                        });
                        next_table_index += 1;
                    }
                    b"tr" => {
                        if let Some(t) = tables.last_mut() {
                            t.row = t.row_count;
                            t.row_count += 1;
                            t.col = 0;
                            t.col_count = 0;
                        }
                    }
                    b"tc" => {
                        if let Some(t) = tables.last_mut() {
                            t.col = t.col_count;
                            t.col_count += 1;
                        }
                    }
                    b"p" => {
                        if next_index as usize >= limits.max_paragraphs {
                            return Err(AppError::budget_exceeded(
                                next_index as u64,
                                limits.max_paragraphs as u64,
                            ));
                        }
                        let mut reasons: BTreeSet<String> = active_reasons
                            .iter()
                            .filter(|(_, n)| **n > 0)
                            .map(|(k, _)| (*k).to_string())
                            .collect();
                        if track_revisions {
                            reasons.insert("revision".into());
                        }
                        let table = tables.last().map(|t| DocxTablePosition {
                            table_index: t.table_index,
                            row: t.row,
                            col: t.col,
                        });
                        stack.push(ParaDraft {
                            index: next_index,
                            span_start: prev,
                            open_end: after,
                            p_pr: None,
                            ppr_start: None,
                            reasons,
                            table,
                            runs: Vec::new(),
                            current_run: None,
                            rpr_start: None,
                            r_run_start: None,
                            in_t: false,
                            t_start: 0,
                            hyperlinks: Vec::new(),
                            cur_link: None,
                        });
                        next_index += 1;
                    }
                    b"hyperlink" => {
                        if let Some(p) = stack.last_mut() {
                            let m = attr_local_map(&e);
                            let start = draft_chars(p);
                            p.cur_link = Some(HyperlinkDraft {
                                char_start: start,
                                char_end: start,
                                rid: m.get("id").cloned(),
                                anchor: m.get("anchor").cloned(),
                            });
                        }
                    }
                    b"bookmarkStart" => {
                        let m = attr_local_map(&e);
                        if let Some(name) = m.get("name") {
                            if !name.is_empty() {
                                bookmarks.push(super::DocxBookmark {
                                    name: name.clone(),
                                    paragraph_index: stack.last().map(|p| p.index).unwrap_or(next_index),
                                });
                            }
                        }
                    }
                    b"pPr" => {
                        if let Some(p) = stack.last_mut() {
                            if p.ppr_start.is_none() && p.current_run.is_none() {
                                p.ppr_start = Some(prev);
                            }
                        }
                    }
                    b"r" => {
                        if let Some(p) = stack.last_mut() {
                            let run_start = prev;
                            p.current_run = Some(RunDraft {
                                start: run_start,
                                end: after,
                                rpr: None,
                                text: String::new(),
                            });
                            p.r_run_start = Some(run_start);
                        }
                    }
                    b"rPr" => {
                        if let Some(p) = stack.last_mut() {
                            if p.current_run.is_some() {
                                p.rpr_start = Some(prev);
                            }
                        }
                    }
                    b"t" => {
                        if let Some(p) = stack.last_mut() {
                            if p.current_run.is_some() {
                                p.in_t = true;
                                p.t_start = prev;
                            }
                        }
                    }
                    b"tab" | b"br" | b"cr" => {
                        if let Some(p) = stack.last_mut() {
                            if let Some(r) = p.current_run.as_mut() {
                                r.text.push(if local == b"tab" { '\t' } else { '\n' });
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                let local = e.name().local_name();
                let local = local.as_ref();
                if let Some(reason) = complex_reason(local) {
                    if let Some(p) = stack.last_mut() {
                        p.reasons.insert(reason.to_string());
                    }
                    if reason == "altChunk" {
                        has_alt_chunk = true;
                    }
                }
                match local {
                    b"bookmarkStart" => {
                        let m = attr_local_map(&e);
                        if let Some(name) = m.get("name") {
                            if !name.is_empty() {
                                bookmarks.push(super::DocxBookmark {
                                    name: name.clone(),
                                    paragraph_index: stack.last().map(|p| p.index).unwrap_or(next_index),
                                });
                            }
                        }
                    }
                    b"p" => {
                        if next_index as usize >= limits.max_paragraphs {
                            return Err(AppError::budget_exceeded(
                                next_index as u64,
                                limits.max_paragraphs as u64,
                            ));
                        }
                        let mut reasons: BTreeSet<String> = active_reasons
                            .iter()
                            .filter(|(_, n)| **n > 0)
                            .map(|(k, _)| (*k).to_string())
                            .collect();
                        if track_revisions {
                            reasons.insert("revision".into());
                        }
                        let block = build_plain_block(next_index, reasons.into_iter().collect());
                        let span = ParaSpan {
                            paragraph_index: next_index,
                            start: prev,
                            end: after,
                            open_end: after,
                            close_start: after,
                            p_pr: None,
                        };
                        completed.push((block, span));
                        next_index += 1;
                    }
                    b"tab" | b"br" | b"cr" => {
                        if let Some(p) = stack.last_mut() {
                            if let Some(r) = p.current_run.as_mut() {
                                r.text.push(if local == b"tab" { '\t' } else { '\n' });
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                let local = e.name().local_name();
                let local = local.as_ref();
                match local {
                    b"rPr" => {
                        if let Some(p) = stack.last_mut() {
                            if let (Some(start), Some(run)) = (p.rpr_start.take(), p.current_run.as_mut()) {
                                run.rpr = Some((start, after));
                            }
                        }
                    }
                    b"t" => {
                        if let Some(p) = stack.last_mut() {
                            p.in_t = false;
                            let _ = p.t_start;
                        }
                    }
                    b"r" => {
                        if let Some(p) = stack.last_mut() {
                            if let Some(mut run) = p.current_run.take() {
                                run.end = after;
                                p.runs.push(run);
                            }
                            p.r_run_start = None;
                            p.rpr_start = None;
                            p.in_t = false;
                        }
                    }
                    b"hyperlink" => {
                        if let Some(n) = active_reasons.get_mut("hyperlink") {
                            *n = n.saturating_sub(1);
                        }
                        if let Some(p) = stack.last_mut() {
                            if let Some(mut link) = p.cur_link.take() {
                                link.char_end = draft_chars(p);
                                p.hyperlinks.push(link);
                            }
                        }
                    }
                    b"pPr" => {
                        if let Some(p) = stack.last_mut() {
                            if let Some(start) = p.ppr_start.take() {
                                p.p_pr = Some((start, after));
                            }
                        }
                    }
                    b"p" => {
                        if let Some(p) = stack.pop() {
                            let p_pr = p.p_pr;
                            let (style_id, heading_level, paragraph_format) =
                                parse_ppr(xml, p_pr, styles);
                            let mut runs = Vec::new();
                            let mut offset = 0u32;
                            let mut text = String::new();
                            for r in &p.runs {
                                let len = r.text.chars().count() as u32;
                                if len == 0 {
                                    continue;
                                }
                                let st = parse_rpr_style(xml, r.rpr);
                                runs.push(DocxRun {
                                    char_start: offset,
                                    char_end: offset + len,
                                    bold: st.bold,
                                    italic: st.italic,
                                    underline: st.underline,
                                    strike: st.strike,
                                    font_family: st.font_family,
                                    font_size_pt: st.font_size_pt,
                                    color: st.color,
                                });
                                offset += len;
                                text.push_str(&r.text);
                            }
                            let reasons: Vec<String> = p.reasons.into_iter().collect();
                            let editable = reasons.is_empty();
                            let kind = if p.table.is_some() {
                                "tableCell"
                            } else if heading_level.is_some() {
                                "heading"
                            } else {
                                "paragraph"
                            };
                            let hyperlinks: Vec<super::DocxHyperlink> = p
                                .hyperlinks
                                .iter()
                                .map(|h| {
                                    let target = if let Some(rid) = &h.rid {
                                        super::DocxHyperlinkTarget::External {
                                            url: rels.get(rid).cloned().unwrap_or_default(),
                                        }
                                    } else if let Some(anchor) = &h.anchor {
                                        super::DocxHyperlinkTarget::Anchor {
                                            bookmark: anchor.clone(),
                                        }
                                    } else {
                                        super::DocxHyperlinkTarget::External {
                                            url: String::new(),
                                        }
                                    };
                                    super::DocxHyperlink {
                                        char_start: h.char_start,
                                        char_end: h.char_end,
                                        target,
                                    }
                                })
                                .collect();
                            let list = p_pr
                                .and_then(|(s, e)| {
                                    if s < e && e <= xml.len() {
                                        super::numbering::parse_num_pr(&xml[s..e])
                                    } else {
                                        None
                                    }
                                })
                                .map(|(nid, lvl)| super::DocxListInfo {
                                    list_kind: numbering.list_kind(&nid, lvl),
                                    num_id: nid,
                                    level: lvl,
                                });
                            let block = DocxBlock {
                                paragraph_index: p.index,
                                kind: kind.into(),
                                heading_level,
                                style_id,
                                text_hash: text_hash(&text),
                                text,
                                table: p.table,
                                editable,
                                read_only_reasons: reasons,
                                runs,
                                paragraph_format,
                                list,
                                hyperlinks,
                            };
                            completed.push((
                                block,
                                ParaSpan {
                                    paragraph_index: p.index,
                                    start: p.span_start,
                                    end: after,
                                    open_end: p.open_end,
                                    close_start: prev,
                                    p_pr,
                                },
                            ));
                        }
                    }
                    other => {
                        if let Some(reason) = complex_reason(other) {
                            if let Some(n) = active_reasons.get_mut(reason) {
                                *n = n.saturating_sub(1);
                            }
                        }
                        if other == b"tbl" {
                            tables.pop();
                        }
                    }
                }
            }
            Event::Text(t) => {
                if let Some(p) = stack.last_mut() {
                    if p.in_t {
                        if let Some(r) = p.current_run.as_mut() {
                            r.text.push_str(&text_content(&t)?);
                        }
                    }
                }
            }
            Event::CData(c) => {
                if let Some(p) = stack.last_mut() {
                    if p.in_t {
                        if let Some(r) = p.current_run.as_mut() {
                            r.text.push_str(&String::from_utf8_lossy(c.as_ref()));
                        }
                    }
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    completed.sort_by_key(|(b, _)| b.paragraph_index);
    let mut blocks = Vec::with_capacity(completed.len());
    let mut spans = Vec::with_capacity(completed.len());
    for (b, s) in completed {
        blocks.push(b);
        spans.push(s);
    }
    Ok(ParsedDocument {
        blocks,
        spans,
        has_alt_chunk,
        track_revisions,
        bookmarks,
    })
}

fn build_plain_block(index: u32, reasons: Vec<String>) -> DocxBlock {
    DocxBlock {
        paragraph_index: index,
        kind: "paragraph".into(),
        heading_level: None,
        style_id: None,
        text: String::new(),
        text_hash: text_hash(""),
        table: None,
        editable: reasons.is_empty(),
        read_only_reasons: reasons,
        runs: Vec::new(),
        paragraph_format: None,
        list: None,
        hyperlinks: Vec::new(),
    }
}

pub fn parse_blocks(
    xml: &[u8],
    styles: &StyleSet,
    limits: &OfficeLimits,
) -> Result<Vec<DocxBlock>, AppError> {
    Ok(parse_document(xml, styles, limits, false)?.blocks)
}

#[derive(Debug, Clone)]
pub struct TNode {
    pub tag_start: usize,
    pub tag_end: usize,
}

#[derive(Debug, Clone)]
pub struct ParaRun {
    pub start: usize,
    pub end: usize,
    pub open_end: usize,
    pub rpr: Option<(usize, usize)>,
    pub text: String,
    pub t_nodes: Vec<TNode>,
}

#[derive(Debug, Clone, Default)]
pub struct ParagraphDetail {
    pub runs: Vec<ParaRun>,
    pub p_pr: Option<(usize, usize)>,
    pub open_end: usize,
    pub close_start: usize,
    pub hyperlinks: Vec<ParaHyperlink>,
}

#[derive(Debug, Clone, Default)]
pub struct ParaHyperlink {
    pub start: usize,
    pub end: usize,
    pub open_end: usize,
    pub close_start: usize,
    pub char_start: u32,
    pub char_end: u32,
    pub rid: Option<String>,
    pub anchor: Option<String>,
}

fn detail_chars(runs: &[ParaRun], current: &Option<ParaRun>) -> u32 {
    let done: u32 = runs.iter().map(|r| r.text.chars().count() as u32).sum();
    let cur = current
        .as_ref()
        .map(|r| r.text.chars().count() as u32)
        .unwrap_or(0);
    done + cur
}

/// 对单个 `<w:p>...</w:p>` 字节切片建立 run / 文本节点 / pPr 的精确字节区间。
pub fn inspect_paragraph(para: &[u8]) -> Result<ParagraphDetail, AppError> {
    let mut reader = xml_reader(para);
    let mut buf = Vec::new();
    let mut detail = ParagraphDetail::default();
    let mut runs: Vec<ParaRun> = Vec::new();
    let mut current: Option<ParaRun> = None;
    let mut rpr_start: Option<usize> = None;
    let mut ppr_start: Option<usize> = None;
    let mut in_t = false;
    let mut t_tag_start = 0usize;
    let mut t_content_start = 0usize;
    let mut cur_tidx: Option<usize> = None;
    let mut cur_hlink: Option<ParaHyperlink> = None;
    loop {
        let prev = reader.buffer_position() as usize;
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        let after = reader.buffer_position() as usize;
        match ev {
            Event::Start(e) => {
                let local = e.name().local_name();
                match local.as_ref() {
                    b"p" => detail.open_end = after,
                    b"pPr" if current.is_none() => ppr_start = Some(prev),
                    b"hyperlink" => {
                        let m = attr_local_map(&e);
                        cur_hlink = Some(ParaHyperlink {
                            start: prev,
                            end: after,
                            open_end: after,
                            close_start: after,
                            char_start: detail_chars(&runs, &current),
                            char_end: detail_chars(&runs, &current),
                            rid: m.get("id").cloned(),
                            anchor: m.get("anchor").cloned(),
                        });
                    }
                    b"r" => {
                        current = Some(ParaRun {
                            start: prev,
                            end: after,
                            open_end: after,
                            rpr: None,
                            text: String::new(),
                            t_nodes: Vec::new(),
                        });
                    }
                    b"rPr" if current.is_some() => rpr_start = Some(prev),
                    b"t" if current.is_some() => {
                        in_t = true;
                        t_tag_start = prev;
                        t_content_start = after;
                    }
                    b"tab" | b"br" | b"cr" => {
                        if let Some(r) = current.as_mut() {
                            r.text.push(if local.as_ref() == b"tab" { '\t' } else { '\n' });
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(e) => {
                let local = e.name().local_name();
                match local.as_ref() {
                    b"r" => {
                        runs.push(ParaRun {
                            start: prev,
                            end: after,
                            open_end: after,
                            rpr: None,
                            text: String::new(),
                            t_nodes: Vec::new(),
                        });
                    }
                    b"pPr" if current.is_none() => {
                        detail.p_pr = Some((prev, after));
                    }
                    b"tab" | b"br" | b"cr" => {
                        if let Some(r) = current.as_mut() {
                            r.text.push(if local.as_ref() == b"tab" { '\t' } else { '\n' });
                        }
                    }
                    _ => {}
                }
            }
            Event::End(e) => {
                let local = e.name().local_name();
                match local.as_ref() {
                    b"p" => detail.close_start = prev,
                    b"hyperlink" => {
                        if let Some(mut h) = cur_hlink.take() {
                            h.close_start = prev;
                            h.end = after;
                            h.char_end = detail_chars(&runs, &current);
                            detail.hyperlinks.push(h);
                        }
                    }
                    b"pPr" if current.is_none() => {
                        if let Some(s) = ppr_start.take() {
                            detail.p_pr = Some((s, after));
                        }
                    }
                    b"rPr" => {
                        if let (Some(start), Some(r)) = (rpr_start.take(), current.as_mut()) {
                            r.rpr = Some((start, after));
                        }
                    }
                    b"t" => {
                        if in_t {
                            if let Some(r) = current.as_mut() {
                                r.t_nodes.push(TNode {
                                    tag_start: t_tag_start,
                                    tag_end: after,
                                });
                            }
                            in_t = false;
                            cur_tidx = None;
                        }
                    }
                    b"r" => {
                        if let Some(mut r) = current.take() {
                            r.end = after;
                            runs.push(r);
                        }
                        rpr_start = None;
                        in_t = false;
                    }
                    _ => {}
                }
            }
            Event::Text(t) => {
                if in_t {
                    if let Some(r) = current.as_mut() {
                        r.text.push_str(&text_content(&t)?);
                    }
                }
            }
            Event::CData(c) => {
                if in_t {
                    if let Some(r) = current.as_mut() {
                        r.text.push_str(&String::from_utf8_lossy(c.as_ref()));
                    }
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    detail.runs = runs;
    let _ = (t_content_start, cur_tidx);
    Ok(detail)
}

/// 从 settings.xml 检测 `<w:trackRevisions/>`。
pub fn settings_track_revisions(xml: &[u8], limits: &OfficeLimits) -> bool {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                depth += 1;
                if depth > limits.max_xml_depth {
                    return false;
                }
                if e.name().local_name().as_ref() == b"trackRevisions" {
                    let val = attr_raw(&e, b"w:val").or_else(|| attr_val_ci_ok(&e, b"val"));
                    if val.as_deref() != Some("0")
                        && val.as_deref() != Some("false")
                        && val.as_deref() != Some("off")
                    {
                        return true;
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                if e.name().local_name().as_ref() == b"trackRevisions" {
                    let val = attr_raw(&e, b"w:val").or_else(|| attr_val_ci_ok(&e, b"val"));
                    if val.as_deref() != Some("0")
                        && val.as_deref() != Some("false")
                        && val.as_deref() != Some("off")
                    {
                        return true;
                    }
                }
            }
            Ok(Event::End(_)) => depth = depth.saturating_sub(1),
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    false
}
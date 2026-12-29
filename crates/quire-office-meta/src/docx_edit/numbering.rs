//! DOCX 编号定义（word/numbering.xml）解析与列表写入辅助（v0.4.0 B5）。

use std::collections::BTreeMap;

use quick_xml::events::Event;
use quire_core::AppError;
use quick_xml::Reader;

use crate::zip_util::xml_reader;

#[derive(Debug, Clone, Default)]
pub struct NumberingSet {
    /// abstractNumId -> (ilvl -> numFmt)
    pub abstracts: BTreeMap<String, BTreeMap<u8, String>>,
    /// numId -> (abstractNumId, 是否有 startOverride)
    pub nums: BTreeMap<String, String>,
    pub max_abstract: u32,
    pub max_num: u32,
}

fn attr_val(e: &quick_xml::events::BytesStart<'_>, key: &str) -> Option<String> {
    for a in e.attributes().flatten() {
        if a.key.local_name().as_ref() == key.as_bytes() {
            if let Ok(v) = a.unescape_value() {
                return Some(v.into_owned());
            }
        }
    }
    None
}

impl NumberingSet {
    pub fn parse(xml: Option<&[u8]>) -> Self {
        let Some(xml) = xml else {
            return Self::default();
        };
        let mut set = NumberingSet::default();
        let mut reader = xml_reader(xml);
        let mut buf = Vec::new();
        let mut cur_abs: Option<String> = None;
        let mut cur_num: Option<String> = None;
        let mut cur_lvl: Option<u8> = None;
        loop {
            buf.clear();
            match reader.read_event_into(&mut buf) {
                Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                    let local = e.name().local_name();
                    match local.as_ref() {
                        b"abstractNum" => {
                            if let Some(id) = attr_val(&e, "abstractNumId") {
                                if let Ok(n) = id.parse::<u32>() {
                                    set.max_abstract = set.max_abstract.max(n);
                                }
                                set.abstracts.entry(id.clone()).or_default();
                                cur_abs = Some(id);
                            }
                        }
                        b"lvl" => {
                            if let Some(v) = attr_val(&e, "ilvl").and_then(|v| v.parse::<u8>().ok()) {
                                cur_lvl = Some(v);
                            }
                        }
                        b"numFmt" => {
                            if let (Some(a), Some(l), Some(v)) =
                                (cur_abs.as_ref(), cur_lvl, attr_val(&e, "val"))
                            {
                                set.abstracts.entry(a.clone()).or_default().insert(l, v);
                            }
                        }
                        b"num" => {
                            if let Some(id) = attr_val(&e, "numId") {
                                if let Ok(n) = id.parse::<u32>() {
                                    set.max_num = set.max_num.max(n);
                                }
                                cur_num = Some(id);
                            }
                        }
                        b"abstractNumId" => {
                            if let (Some(n), Some(v)) = (cur_num.as_ref(), attr_val(&e, "val")) {
                                set.nums.insert(n.clone(), v);
                            }
                        }
                        _ => {}
                    }
                }
                Ok(Event::End(e)) => match e.name().local_name().as_ref() {
                    b"abstractNum" => cur_abs = None,
                    b"lvl" => cur_lvl = None,
                    b"num" => cur_num = None,
                    _ => {}
                },
                Ok(Event::Eof) | Err(_) => break,
                _ => {}
            }
        }
        set
    }

    pub fn list_kind(&self, num_id: &str, level: u8) -> String {
        if let Some(abs) = self.nums.get(num_id) {
            if let Some(lvls) = self.abstracts.get(abs) {
                let fmt = lvls
                    .get(&level)
                    .or_else(|| lvls.get(&0))
                    .map(|s| s.as_str())
                    .unwrap_or("decimal");
                return if fmt == "bullet" { "bullet".into() } else { "numbered".into() };
            }
        }
        "numbered".into()
    }
}

fn kind_fmt(kind: &str) -> &'static str {
    if kind == "bullet" {
        "bullet"
    } else {
        "decimal"
    }
}

fn abstract_xml(abs_id: u32, kind: &str) -> String {
    let fmt = kind_fmt(kind);
    let mut s = format!(
        "<w:abstractNum w:abstractNumId=\"{abs_id}\"><w:multiLevelType w:val=\"hybridMultilevel\"/>"
    );
    for lvl in 0u8..9 {
        let text = if fmt == "bullet" {
            match lvl % 3 {
                0 => "•",
                1 => "o",
                _ => "▪",
            }
        } else {
            "%{}.%{}.x"
        };
        if fmt == "decimal" {
            let idx = lvl as u32 + 1;
            let left = idx * 720;
            s.push_str(&format!(
                "<w:lvl w:ilvl=\"{lvl}\"><w:start w:val=\"1\"/><w:numFmt w:val=\"decimal\"/><w:lvlText w:val=\"%{idx}.\"/><w:lvlJc w:val=\"left\"/><w:pPr><w:ind w:left=\"{left}\" w:hanging=\"360\"/></w:pPr></w:lvl>"
            ));
        } else {
            s.push_str(&format!(
                "<w:lvl w:ilvl=\"{lvl}\"><w:start w:val=\"1\"/><w:numFmt w:val=\"bullet\"/><w:lvlText w:val=\"{text}\"/><w:lvlJc w:val=\"left\"/><w:pPr><w:ind w:left=\"{}\" w:hanging=\"360\"/></w:pPr></w:lvl>",
                (lvl as u32 + 1) * 720
            ));
        }
    }
    s.push_str("</w:abstractNum>");
    s
}

fn num_xml(num_id: u32, abs_id: &str, restart: bool) -> String {
    if restart {
        format!(
            "<w:num w:numId=\"{num_id}\"><w:abstractNumId w:val=\"{abs_id}\"/><w:lvlOverride w:ilvl=\"0\"><w:startOverride w:val=\"1\"/></w:lvlOverride></w:num>"
        )
    } else {
        format!("<w:num w:numId=\"{num_id}\"><w:abstractNumId w:val=\"{abs_id}\"/></w:num>")
    }
}

/// 在 numbering.xml 中取得（必要时新建）符合 kind 的 numId。
/// 优先复用已有定义；没有合适 abstractNum 时追加新的 abstractNum（在首个 w:num 之前）与 num（末尾）。
pub fn ensure_num(xml: &mut Vec<u8>, kind: &str, restart: bool) -> Result<String, AppError> {
    if xml.is_empty() {
        *xml = br#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"></w:numbering>"#.to_vec();
    }
    let text = String::from_utf8_lossy(xml).into_owned();
    let set = NumberingSet::parse(Some(xml));
    let want = kind_fmt(kind);
    // 已有匹配的 abstractNum（检查 level 0 的 numFmt）。
    let matching_abs = set
        .abstracts
        .iter()
        .find(|(_, lvls)| {
            lvls.get(&0)
                .map(|f| if f == "bullet" { "bullet" } else { "decimal" })
                .unwrap_or("decimal")
                == want
        })
        .map(|(id, _)| id.clone());
    let (abs_id, new_abstract) = match matching_abs {
        Some(id) => (id, false),
        None => {
            let id = (set.max_abstract + 1).to_string();
            (id, true)
        }
    };
    let mut out = text.clone();
    if new_abstract {
        let abs = abstract_xml(abs_id.parse().unwrap_or(0), kind);
        if let Some(pos) = out.find("<w:num ") {
            out.insert_str(pos, &abs);
        } else if let Some(pos) = out.rfind("</w:numbering>") {
            out.insert_str(pos, &abs);
        } else {
            return Err(AppError::parse_failed("numbering.xml 结构异常"));
        }
    }
    // 不 restart 且已有匹配 abstract 的 num：直接复用。
    if !restart {
        if let Some((num_id, _)) = set.nums.iter().find(|(_, abs)| **abs == abs_id) {
            *xml = out.into_bytes();
            return Ok(num_id.clone());
        }
    }
    let new_num_id = set.max_num + 1;
    let num = num_xml(new_num_id, &abs_id, restart);
    if let Some(pos) = out.rfind("</w:numbering>") {
        out.insert_str(pos, &num);
    } else {
        return Err(AppError::parse_failed("numbering.xml 结构异常"));
    }
    *xml = out.into_bytes();
    Ok(new_num_id.to_string())
}

/// 确保 rels 与 [Content_Types].xml 登记了 word/numbering.xml。
pub fn ensure_numbering_registered(
    rels: &mut Option<Vec<u8>>,
    content_types: &mut Option<Vec<u8>>,
) -> Result<(), AppError> {
    if let Some(rel) = rels {
        let text = String::from_utf8_lossy(rel).into_owned();
        let has_rel = text.contains("relationships/numbering");
        if !has_rel {
            let new_rel = if text.contains("rIdQuireNum") {
                format!(
                    "<Relationship Id=\"rIdQuireNum{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering\" Target=\"numbering.xml\"/>",
                    std::process::id()
                )
            } else {
                "<Relationship Id=\"rIdQuireNum\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering\" Target=\"numbering.xml\"/>".to_string()
            };
            let mut out = text;
            if let Some(pos) = out.rfind("</Relationships>") {
                out.insert_str(pos, &new_rel);
            } else {
                return Err(AppError::parse_failed("document.xml.rels 结构异常"));
            }
            *rel = out.into_bytes();
        }
    }
    if let Some(ct) = content_types {
        let text = String::from_utf8_lossy(ct).into_owned();
        if !text.contains("/word/numbering.xml") {
            let over = "<Override PartName=\"/word/numbering.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml\"/>";
            let mut out = text;
            if let Some(pos) = out.rfind("</Types>") {
                out.insert_str(pos, over);
            } else {
                return Err(AppError::parse_failed("[Content_Types].xml 结构异常"));
            }
            *ct = out.into_bytes();
        }
    }
    Ok(())
}

/// 从 pPr 切片解析 `w:numPr` → (numId, ilvl)。numId 为 0 视为非列表。
pub fn parse_num_pr(p_pr: &[u8]) -> Option<(String, u8)> {
    let mut reader = Reader::from_reader(p_pr);
    let mut buf = Vec::new();
    let mut in_num_pr = false;
    let mut num_id: Option<String> = None;
    let mut ilvl: Option<u8> = None;
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                let local = e.name().local_name();
                match local.as_ref() {
                    b"numPr" => in_num_pr = true,
                    b"numId" if in_num_pr => num_id = attr_val(&e, "val"),
                    b"ilvl" if in_num_pr => {
                        ilvl = attr_val(&e, "val").and_then(|v| v.parse::<u8>().ok());
                    }
                    _ => {}
                }
            }
            Ok(Event::End(e)) => {
                if e.name().local_name().as_ref() == b"numPr" {
                    in_num_pr = false;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    let nid = num_id?;
    if nid == "0" {
        return None;
    }
    Some((nid, ilvl.unwrap_or(0).min(8)))
}
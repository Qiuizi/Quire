//! PPTX 只读抽取：按 presentation.xml 的 `p:sldIdLst` 顺序读取幻灯片，
//! 标题优先 title / ctrTitle 占位符，否则第一段非空文本；备注预览取自 notesSlide。

use quire_core::AppError;
use quick_xml::events::Event;

use crate::limits::OfficeLimits;
use crate::outline::{pptx_anchor_json, DocumentOutline, OfficeTextUnit, SlideItem};
use crate::zip_util::{attr_raw, attr_val_ci_ok, check_depth, open_zip, read_entry, text_content, xml_err, xml_reader};

#[derive(Debug, Clone, Default, PartialEq)]
pub struct PptxExtract {
    pub slides: Vec<SlideItem>,
    pub units: Vec<OfficeTextUnit>,
    pub truncated: bool,
}

struct Rel {
    id: String,
    typ: String,
    target: String,
}

fn parse_sld_id_lst(xml: &[u8], limits: &OfficeLimits) -> Result<Vec<String>, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut in_list = false;
    let mut rids = Vec::new();
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                match ln.as_ref() {
                    b"sldIdLst" => in_list = true,
                    b"sldId" if in_list => {
                        if let Some(rid) = attr_raw(&e, b"r:id") {
                            rids.push(rid);
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                if in_list && ln.as_ref() == b"sldId" {
                    if let Some(rid) = attr_raw(&e, b"r:id") {
                        rids.push(rid);
                    }
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                let qn = e.name();
                let ln = qn.local_name();
                if ln.as_ref() == b"sldIdLst" {
                    in_list = false;
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(rids)
}

fn parse_rels(xml: &[u8], limits: &OfficeLimits) -> Result<Vec<Rel>, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut rels = Vec::new();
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
                let qn = e.name();
                let ln = qn.local_name();
                if ln.as_ref() == b"Relationship" {
                    let id = attr_raw(&e, b"Id").or_else(|| attr_val_ci_ok(&e, b"Id"));
                    let typ = attr_raw(&e, b"Type").or_else(|| attr_val_ci_ok(&e, b"Type")).unwrap_or_default();
                    let target = attr_raw(&e, b"Target").or_else(|| attr_val_ci_ok(&e, b"Target")).unwrap_or_default();
                    if let Some(id) = id {
                        rels.push(Rel { id, typ, target });
                    }
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(rels)
}

/// 解析相对路径：`base_dir` 如 `ppt` / `ppt/slides`；`target` 可含 `../` 或前导 `/`。
pub fn resolve_target(base_dir: &str, target: &str) -> String {
    let target = target.replace('\\', "/");
    if let Some(stripped) = target.strip_prefix('/') {
        return normalize_segments(stripped);
    }
    let combined = if base_dir.is_empty() {
        target
    } else {
        format!("{base_dir}/{target}")
    };
    normalize_segments(&combined)
}

fn normalize_segments(path: &str) -> String {
    let mut out: Vec<&str> = Vec::new();
    for seg in path.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out.join("/")
}

#[derive(Default)]
struct ShapeState {
    id: Option<u32>,
    ph_type: Option<String>,
    paragraphs: Vec<String>,
}

#[derive(Default)]
struct SlideParse {
    title: String,
    /// 全幻灯片段落（按文档顺序）：(段落下标 0 基, 文本)。
    paragraphs: Vec<(u32, String)>,
}

fn parse_slide(xml: &[u8], limits: &OfficeLimits) -> Result<SlideParse, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut shapes: Vec<ShapeState> = Vec::new();
    let mut cur_shape: Option<ShapeState> = None;
    let mut cur_para: Option<String> = None;
    let mut in_t = false;
    let mut next_para_idx: u32 = 0;
    let mut all_paras: Vec<(u32, String)> = Vec::new();
    let mut shape_para_count = 0u32;

    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                match ln.as_ref() {
                    b"sp" => {
                        cur_shape = Some(ShapeState::default());
                        shape_para_count = 0;
                    }
                    b"ph" => {
                        if let Some(s) = cur_shape.as_mut() {
                            if cur_shape_ph_empty(s) {
                                s.ph_type = Some(
                                    attr_val_ci_ok(&e, b"type").unwrap_or_else(|| "obj".into()),
                                );
                            }
                        }
                    }
                    b"p" => {
                        cur_para = Some(String::new());
                    }
                    b"t" => in_t = true,
                    b"br" => {
                        if let Some(p) = cur_para.as_mut() {
                            p.push('\n');
                        }
                    }
                    _ => {}
                }
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                match ln.as_ref() {
                    b"cNvPr" => {
                        if let Some(s) = cur_shape.as_mut() {
                            if s.id.is_none() {
                                s.id = attr_val_ci_ok(&e, b"id").and_then(|v| v.parse::<u32>().ok());
                            }
                        }
                    }
                    b"ph" => {
                        if let Some(s) = cur_shape.as_mut() {
                            if cur_shape_ph_empty(s) {
                                s.ph_type = Some(
                                    attr_val_ci_ok(&e, b"type").unwrap_or_else(|| "obj".into()),
                                );
                            }
                        }
                    }
                    b"p" => {
                        // 空段落也计一个段落下标。
                        next_para_idx += 1;
                    }
                    b"br" => {
                        if let Some(p) = cur_para.as_mut() {
                            p.push('\n');
                        }
                    }
                    _ => {}
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                let qn = e.name();
                let ln = qn.local_name();
                match ln.as_ref() {
                    b"t" => in_t = false,
                    b"p" => {
                        if let Some(p) = cur_para.take() {
                            let text = p.trim().to_string();
                            let idx = next_para_idx;
                            next_para_idx += 1;
                            if !text.is_empty() {
                                if let Some(s) = cur_shape.as_mut() {
                                    s.paragraphs.push(text.clone());
                                }
                                let _ = shape_para_count;
                                all_paras.push((idx, text));
                            }
                        }
                    }
                    b"sp" => {
                        if let Some(s) = cur_shape.take() {
                            shapes.push(s);
                        }
                    }
                    _ => {}
                }
            }
            Event::Text(t) => {
                if in_t {
                    if let Some(p) = cur_para.as_mut() {
                        let s = text_content(&t)?;
                        p.push_str(&s);
                    }
                }
            }
            Event::CData(c) => {
                if in_t {
                    if let Some(p) = cur_para.as_mut() {
                        p.push_str(&String::from_utf8_lossy(c.as_ref()));
                    }
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }

    // 标题：优先 title / ctrTitle 占位符，否则第一段非空文本。
    let mut title = String::new();
    for s in &shapes {
        if matches!(s.ph_type.as_deref(), Some("title") | Some("ctrTitle")) {
            if let Some(first) = s.paragraphs.iter().find(|p| !p.trim().is_empty()) {
                title = first.trim().to_string();
                break;
            }
        }
    }
    if title.is_empty() {
        if let Some((_, first)) = all_paras.first() {
            title = first.clone();
        }
    }

    Ok(SlideParse {
        title,
        paragraphs: all_paras,
    })
}

fn cur_shape_ph_empty(s: &ShapeState) -> bool {
    s.ph_type.is_none()
}

fn parse_notes_preview(xml: &[u8], limits: &OfficeLimits) -> Result<Option<String>, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut in_t = false;
    let mut cur_para: Option<String> = None;
    let mut paras: Vec<String> = Vec::new();
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                match ln.as_ref() {
                    b"p" => cur_para = Some(String::new()),
                    b"t" => in_t = true,
                    _ => {}
                }
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                let qn = e.name();
                let ln = qn.local_name();
                if ln.as_ref() == b"t" {
                    // 空 a:t 无内容
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                let qn = e.name();
                let ln = qn.local_name();
                match ln.as_ref() {
                    b"t" => in_t = false,
                    b"p" => {
                        if let Some(p) = cur_para.take() {
                            let t = p.trim();
                            if !t.is_empty() {
                                paras.push(t.to_string());
                            }
                        }
                    }
                    _ => {}
                }
            }
            Event::Text(t) => {
                if in_t {
                    if let Some(p) = cur_para.as_mut() {
                        let s = text_content(&t)?;
                        p.push_str(&s);
                    }
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    let joined = paras.join(" ");
    let compact: String = joined.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.is_empty() {
        return Ok(None);
    }
    let preview: String = compact.chars().take(80).collect();
    Ok(Some(preview))
}

fn find_notes_path(
    zip: &mut crate::zip_util::OfficeZip<'_>,
    slide_path: &str,
    limits: &OfficeLimits,
    total_read: &mut u64,
) -> Result<Option<String>, AppError> {
    let (dir, file) = match slide_path.rsplit_once('/') {
        Some((d, f)) => (d, f),
        None => ("", slide_path),
    };
    let rels_path = if dir.is_empty() {
        format!("_rels/{file}.rels")
    } else {
        format!("{dir}/_rels/{file}.rels")
    };
    let Some(rels_xml) = read_entry(zip, &rels_path, limits, total_read)? else {
        return Ok(None);
    };
    let rels = parse_rels(&rels_xml, limits)?;
    for rel in rels {
        if rel.typ.ends_with("/notesSlide") {
            return Ok(Some(resolve_target(dir, &rel.target)));
        }
    }
    Ok(None)
}

pub fn extract_pptx(bytes: &[u8], limits: &OfficeLimits) -> Result<PptxExtract, AppError> {
    let mut zip = open_zip(bytes, limits)?;
    let mut total_read = 0u64;
    let pres_xml = read_entry(&mut zip, "ppt/presentation.xml", limits, &mut total_read)?
        .ok_or_else(|| AppError::parse_failed("PPTX 缺少 ppt/presentation.xml"))?;
    let rels = match read_entry(&mut zip, "ppt/_rels/presentation.xml.rels", limits, &mut total_read)? {
        Some(xml) => parse_rels(&xml, limits)?,
        None => Vec::new(),
    };
    let rids = parse_sld_id_lst(&pres_xml, limits)?;

    let mut slides = Vec::new();
    let mut units: Vec<OfficeTextUnit> = Vec::new();
    let mut truncated = false;
    let mut total_chars = 0usize;

    for (i, rid) in rids.iter().enumerate() {
        if i >= limits.max_slides {
            truncated = true;
            break;
        }
        let index = (i + 1) as u32;
        let mut title = String::new();
        let mut notes_preview = None;
        if let Some(rel) = rels.iter().find(|r| &r.id == rid) {
            let slide_path = resolve_target("ppt", &rel.target);
            if let Some(xml) = read_entry(&mut zip, &slide_path, limits, &mut total_read)? {
                let parsed = parse_slide(&xml, limits)?;
                title = parsed.title;
                if total_chars < limits.max_text_chars {
                    for (para_idx, text) in parsed.paragraphs {
                        if total_chars >= limits.max_text_chars {
                            truncated = true;
                            break;
                        }
                        let remaining = limits.max_text_chars - total_chars;
                        let mut body = text;
                        let mut cut = false;
                        if body.chars().count() > remaining {
                            body = body.chars().take(remaining).collect();
                            cut = true;
                        }
                        if body.is_empty() {
                            if cut {
                                truncated = true;
                                break;
                            }
                            continue;
                        }
                        let char_end = body.chars().count() as u32;
                        total_chars += char_end as usize;
                        units.push(OfficeTextUnit {
                            unit_kind: "slide".to_string(),
                            unit_index: index - 1,
                            locator: pptx_anchor_json(index, None, Some(para_idx), 0, char_end),
                            body,
                        });
                        if cut {
                            truncated = true;
                            break;
                        }
                    }
                } else {
                    truncated = true;
                }
                if let Some(notes_path) =
                    find_notes_path(&mut zip, &slide_path, limits, &mut total_read)?
                {
                    if let Some(notes_xml) =
                        read_entry(&mut zip, &notes_path, limits, &mut total_read)?
                    {
                        notes_preview = parse_notes_preview(&notes_xml, limits)?;
                    }
                }
            }
        }
        slides.push(SlideItem {
            index,
            title,
            notes_preview,
        });
    }

    Ok(PptxExtract {
        slides,
        units,
        truncated,
    })
}

pub fn pptx_outline(extract: PptxExtract) -> DocumentOutline {
    DocumentOutline {
        kind: "pptx".into(),
        items: Vec::new(),
        slides: Some(extract.slides),
        sheets: None,
        truncated: extract.truncated,
    }
}
//! DOCX 分节与页边距（v0.4.0 B7）。

use quick_xml::events::Event;
use quire_core::AppError;
use serde::{Deserialize, Serialize};

use crate::limits::OfficeLimits;
use crate::zip_util::xml_reader;

const TWIPS_PER_CM: f64 = 1440.0 / 2.54;
const DEFAULT_PAGE_W: f64 = 11906.0;
const DEFAULT_PAGE_H: f64 = 16838.0;
const DEFAULT_MARGIN: f64 = 1440.0;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocxSectionSetup {
    pub index: u32,
    pub page_width_cm: f64,
    pub page_height_cm: f64,
    pub margin_top_cm: f64,
    pub margin_bottom_cm: f64,
    pub margin_left_cm: f64,
    pub margin_right_cm: f64,
    pub orientation: String,
}

pub(crate) struct SectSpan {
    pub start: usize,
    pub end: usize,
    pub open_end: usize,
    pub close_start: usize,
    pub self_closing: bool,
    pub pg_mar: Option<(usize, usize)>,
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

pub(crate) fn find_sections(xml: &[u8], limits: &OfficeLimits) -> Vec<SectSpan> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut out: Vec<SectSpan> = Vec::new();
    let mut cur: Option<SectSpan> = None;
    loop {
        let prev = reader.buffer_position() as usize;
        buf.clear();
        let ev = match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(e) => e,
        };
        let after = reader.buffer_position() as usize;
        match ev {
            Event::Start(e) => {
                depth += 1;
                if depth > limits.max_xml_depth {
                    break;
                }
                let local = e.name().local_name();
                if local.as_ref() == b"sectPr" {
                    cur = Some(SectSpan {
                        start: prev,
                        end: after,
                        open_end: after,
                        close_start: after,
                        self_closing: false,
                        pg_mar: None,
                    });
                } else if local.as_ref() == b"pgMar" {
                    if let Some(c) = cur.as_mut() {
                        c.pg_mar = Some((prev, after));
                    }
                }
            }
            Event::Empty(e) => {
                let local = e.name().local_name();
                if local.as_ref() == b"sectPr" {
                    out.push(SectSpan {
                        start: prev,
                        end: after,
                        open_end: after,
                        close_start: after,
                        self_closing: true,
                        pg_mar: None,
                    });
                } else if local.as_ref() == b"pgMar" {
                    if let Some(c) = cur.as_mut() {
                        c.pg_mar = Some((prev, after));
                    }
                }
            }
            Event::End(e) => {
                if e.name().local_name().as_ref() == b"sectPr" {
                    if let Some(mut c) = cur.take() {
                        c.close_start = prev;
                        c.end = after;
                        out.push(c);
                    }
                }
                depth = depth.saturating_sub(1);
            }
            _ => {}
        }
    }
    out.sort_by_key(|s| s.start);
    out
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn tw_to_cm(v: f64) -> f64 {
    round2(v * 2.54 / 1440.0)
}

fn setup_from_slice(index: u32, slice: &[u8]) -> DocxSectionSetup {
    let mut w = DEFAULT_PAGE_W;
    let mut h = DEFAULT_PAGE_H;
    let mut orient: Option<String> = None;
    let mut mt = DEFAULT_MARGIN;
    let mut mb = DEFAULT_MARGIN;
    let mut ml = DEFAULT_MARGIN;
    let mut mr = DEFAULT_MARGIN;
    // 扫描 sectPr 直接子元素 pgSz / pgMar。
    let mut reader = xml_reader(slice);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    loop {
        buf.clear();
        let ev = match reader.read_event_into(&mut buf) {
            Ok(Event::Eof) | Err(_) => break,
            Ok(e) => e,
        };
        match ev {
            Event::Start(e) => {
                depth += 1;
                if depth == 2 && e.name().local_name().as_ref() == b"pgSz" {
                    if let Some(v) = attr_val(&e, "w").and_then(|s| s.parse::<f64>().ok()) {
                        w = v;
                    }
                    if let Some(v) = attr_val(&e, "h").and_then(|s| s.parse::<f64>().ok()) {
                        h = v;
                    }
                    orient = attr_val(&e, "orient");
                } else if depth == 2 && e.name().local_name().as_ref() == b"pgMar" {
                    if let Some(v) = attr_val(&e, "top").and_then(|s| s.parse::<f64>().ok()) {
                        mt = v;
                    }
                    if let Some(v) = attr_val(&e, "bottom").and_then(|s| s.parse::<f64>().ok()) {
                        mb = v;
                    }
                    if let Some(v) = attr_val(&e, "left").and_then(|s| s.parse::<f64>().ok()) {
                        ml = v;
                    }
                    if let Some(v) = attr_val(&e, "right").and_then(|s| s.parse::<f64>().ok()) {
                        mr = v;
                    }
                }
            }
            Event::Empty(e) => {
                if depth == 1 && e.name().local_name().as_ref() == b"pgSz" {
                    if let Some(v) = attr_val(&e, "w").and_then(|s| s.parse::<f64>().ok()) {
                        w = v;
                    }
                    if let Some(v) = attr_val(&e, "h").and_then(|s| s.parse::<f64>().ok()) {
                        h = v;
                    }
                    orient = attr_val(&e, "orient");
                } else if depth == 1 && e.name().local_name().as_ref() == b"pgMar" {
                    if let Some(v) = attr_val(&e, "top").and_then(|s| s.parse::<f64>().ok()) {
                        mt = v;
                    }
                    if let Some(v) = attr_val(&e, "bottom").and_then(|s| s.parse::<f64>().ok()) {
                        mb = v;
                    }
                    if let Some(v) = attr_val(&e, "left").and_then(|s| s.parse::<f64>().ok()) {
                        ml = v;
                    }
                    if let Some(v) = attr_val(&e, "right").and_then(|s| s.parse::<f64>().ok()) {
                        mr = v;
                    }
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    let orientation = match orient.as_deref() {
        Some("landscape") => "landscape".to_string(),
        _ => {
            if w > h {
                "landscape".to_string()
            } else {
                "portrait".to_string()
            }
        }
    };
    DocxSectionSetup {
        index,
        page_width_cm: tw_to_cm(w),
        page_height_cm: tw_to_cm(h),
        margin_top_cm: tw_to_cm(mt),
        margin_bottom_cm: tw_to_cm(mb),
        margin_left_cm: tw_to_cm(ml),
        margin_right_cm: tw_to_cm(mr),
        orientation,
    }
}

pub fn page_setup(xml: &[u8], limits: &OfficeLimits) -> Vec<DocxSectionSetup> {
    let spans = find_sections(xml, limits);
    if spans.is_empty() {
        return vec![DocxSectionSetup {
            index: 0,
            page_width_cm: tw_to_cm(DEFAULT_PAGE_W),
            page_height_cm: tw_to_cm(DEFAULT_PAGE_H),
            margin_top_cm: tw_to_cm(DEFAULT_MARGIN),
            margin_bottom_cm: tw_to_cm(DEFAULT_MARGIN),
            margin_left_cm: tw_to_cm(DEFAULT_MARGIN),
            margin_right_cm: tw_to_cm(DEFAULT_MARGIN),
            orientation: "portrait".into(),
        }];
    }
    spans
        .iter()
        .enumerate()
        .map(|(i, s)| setup_from_slice(i as u32, &xml[s.start..s.end]))
        .collect()
}

fn margin_twips(cm: f64) -> i64 {
    (cm * TWIPS_PER_CM).round() as i64
}

fn rebuild_pg_mar(orig: Option<&[u8]>, top: i64, bottom: i64, left: i64, right: i64) -> Vec<u8> {
    let mut attrs: Vec<(String, String)> = Vec::new();
    if let Some(o) = orig {
        let text = String::from_utf8_lossy(o).into_owned();
        if let Some(lt) = text.find('<') {
            if let Some(gt) = text[lt..].find('>') {
                let tag = &text[lt + 1..lt + gt];
                let mut first = true;
                for part in tag.split_whitespace() {
                    if first {
                        first = false;
                        continue;
                    }
                    if let Some(eq) = part.find('=') {
                        let k = part[..eq].to_string();
                        let v = part[eq + 1..].trim_end_matches('/').trim_matches('"').trim_matches('\'').to_string();
                        attrs.push((k, v));
                    }
                }
            }
        }
    }
    let set = |attrs: &mut Vec<(String, String)>, key: &str, val: String| {
        if let Some(a) = attrs.iter_mut().find(|(k, _)| k == key || k.ends_with(&format!(":{key}"))) {
            a.1 = val;
        } else if !attrs.iter().any(|(k, _)| k == key || k.ends_with(&format!(":{key}"))) {
            attrs.push((format!("w:{key}"), val));
        }
    };
    if orig.is_none() {
        attrs.push(("w:header".into(), "720".into()));
        attrs.push(("w:footer".into(), "720".into()));
        attrs.push(("w:gutter".into(), "0".into()));
    }
    set(&mut attrs, "top", top.to_string());
    set(&mut attrs, "bottom", bottom.to_string());
    set(&mut attrs, "left", left.to_string());
    set(&mut attrs, "right", right.to_string());
    let mut s = String::from("<w:pgMar");
    for (k, v) in attrs {
        s.push_str(&format!(" {k}=\"{v}\""));
    }
    s.push_str("/>");
    s.into_bytes()
}

/// B7：设置单节或全文页边距。
pub fn apply_margins_patch(
    xml: &[u8],
    limits: &OfficeLimits,
    apply_to: &str,
    section_index: Option<u32>,
    top_cm: f64,
    bottom_cm: f64,
    left_cm: f64,
    right_cm: f64,
) -> Result<(Vec<u8>, Vec<u32>), AppError> {
    if !matches!(apply_to, "section" | "document") {
        return Err(AppError::invalid_argument("applyTo 只能是 section 或 document"));
    }
    if apply_to == "section" && section_index.is_none() {
        return Err(AppError::invalid_argument("applyTo=section 时必须提供 sectionIndex"));
    }
    let margins = [top_cm, bottom_cm, left_cm, right_cm];
    for m in margins {
        if !m.is_finite() || m < 0.0 || m > 55.88 {
            return Err(AppError::invalid_argument_reason(
                format!("页边距超出允许范围 0–55.88 cm：{m}"),
                "marginTooLarge",
            ));
        }
    }
    let spans = find_sections(xml, limits);
    let setups = page_setup(xml, limits);
    let targets: Vec<usize> = if apply_to == "document" {
        (0..spans.len()).collect()
    } else {
        let idx = section_index.unwrap() as usize;
        if idx >= spans.len() {
            return Err(AppError::invalid_argument(format!("节序号越界：{idx}")));
        }
        vec![idx]
    };
    if apply_to == "document" && spans.is_empty() {
        return Err(AppError::invalid_argument("文档没有可修改的节"));
    }
    let t_tw = margin_twips(top_cm);
    let b_tw = margin_twips(bottom_cm);
    let l_tw = margin_twips(left_cm);
    let r_tw = margin_twips(right_cm);
    let mut edits: Vec<(usize, usize, Vec<u8>)> = Vec::new();
    let mut changed: Vec<u32> = Vec::new();
    for ti in targets {
        let span = &spans[ti];
        let setup = &setups[ti];
        let pw_tw = margin_twips(setup.page_width_cm);
        let ph_tw = margin_twips(setup.page_height_cm);
        // 页宽/页高以原始 twips 比较更精确。
        let slice = &xml[span.start..span.end];
        let mut raw_w = DEFAULT_PAGE_W;
        let mut raw_h = DEFAULT_PAGE_H;
        {
            let mut reader = xml_reader(slice);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match reader.read_event_into(&mut buf) {
                    Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                        if e.name().local_name().as_ref() == b"pgSz" {
                            if let Some(v) = attr_val(&e, "w").and_then(|s| s.parse::<f64>().ok()) {
                                raw_w = v;
                            }
                            if let Some(v) = attr_val(&e, "h").and_then(|s| s.parse::<f64>().ok()) {
                                raw_h = v;
                            }
                        }
                    }
                    Ok(Event::Eof) | Err(_) => break,
                    _ => {}
                }
            }
        }
        let _ = (pw_tw, ph_tw);
        if (l_tw + r_tw) as f64 >= raw_w || (t_tw + b_tw) as f64 >= raw_h {
            return Err(AppError::invalid_argument_reason(
                "页边距过大：左右之和须小于页宽、上下之和须小于页高",
                "marginTooLarge",
            ));
        }
        let new_mar = rebuild_pg_mar(span.pg_mar.map(|(s, e)| &xml[s..e]), t_tw, b_tw, l_tw, r_tw);
        let new_sect = if let Some((ps, pe)) = span.pg_mar {
            let mut local: Vec<u8> = Vec::new();
            local.extend_from_slice(&xml[span.start..ps]);
            local.extend_from_slice(&new_mar);
            local.extend_from_slice(&xml[pe..span.end]);
            local
        } else if span.self_closing {
            let open = String::from_utf8_lossy(&xml[span.start..span.open_end]).into_owned();
            let inner = open.trim_end().trim_end_matches("/>").to_string() + ">";
            let mut v = inner.into_bytes();
            v.extend_from_slice(&new_mar);
            v.extend_from_slice(b"</w:sectPr>");
            v
        } else {
            let mut local: Vec<u8> = Vec::new();
            local.extend_from_slice(&xml[span.start..span.close_start]);
            local.extend_from_slice(&new_mar);
            local.extend_from_slice(&xml[span.close_start..span.end]);
            local
        };
        edits.push((span.start, span.end, new_sect));
        changed.push(ti as u32);
    }
    edits.sort_by_key(|(s, _, _)| *s);
    let mut out = Vec::with_capacity(xml.len() + 128);
    let mut pos = 0usize;
    for (s, e, rep) in edits {
        if s < pos || e < s || e > xml.len() {
            continue;
        }
        out.extend_from_slice(&xml[pos..s]);
        out.extend_from_slice(&rep);
        pos = e;
    }
    out.extend_from_slice(&xml[pos..]);
    Ok((out, changed))
}
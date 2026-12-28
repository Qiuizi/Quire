//! DOCX 段落级字节区间补丁：只改被选中的 `w:p`，绝不触碰 `w:sectPr` 以外的结构。

use quick_xml::events::Event;
use quire_core::AppError;

use super::parse::{
    parse_document, parse_rpr_style, ParagraphDetail, ParsedDocument, StyleSet,
};
use super::DocxPatch;
use crate::limits::OfficeLimits;
use crate::zip_util::{xml_reader};

fn escape_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(c),
        }
    }
    out
}

fn escape_attr(s: &str) -> String {
    escape_text(s).replace('"', "&quot;")
}

fn splice_bytes(xml: &mut Vec<u8>, start: usize, end: usize, replacement: &[u8]) {
    xml.splice(start..end, replacement.iter().copied());
}

fn apply_edits(base: &[u8], mut edits: Vec<(usize, usize, Vec<u8>)>) -> Vec<u8> {
    edits.sort_by_key(|(s, _, _)| *s);
    let mut out = Vec::with_capacity(base.len() + 64);
    let mut pos = 0usize;
    for (s, e, rep) in edits {
        if s < pos || e < s || e > base.len() {
            continue;
        }
        out.extend_from_slice(&base[pos..s]);
        out.extend_from_slice(&rep);
        pos = e;
    }
    out.extend_from_slice(&base[pos..]);
    out
}

fn t_element(text: &str) -> Vec<u8> {
    format!("<w:t xml:space=\"preserve\">{}</w:t>", escape_text(text)).into_bytes()
}

fn run_open_and_rpr(run: &super::parse::ParaRun, xml_para: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let open = xml_para[run.start..run.open_end].to_vec();
    let rpr = run
        .rpr
        .map(|(s, e)| xml_para[s..e].to_vec())
        .unwrap_or_default();
    (open, rpr)
}

fn build_run(open: &[u8], rpr: &[u8], text: &str) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(open);
    out.extend_from_slice(rpr);
    out.extend_from_slice(&t_element(text));
    out.extend_from_slice(b"</w:r>");
    out
}

fn replace_text(
    para: &[u8],
    detail: &ParagraphDetail,
    new_text: &str,
) -> Result<(Vec<u8>, Vec<String>), AppError> {
    let mut warnings = Vec::new();
    let text_runs: Vec<&super::parse::ParaRun> = detail
        .runs
        .iter()
        .filter(|r| !r.text.is_empty())
        .collect();
    if text_runs.len() > 1 {
        let mut sigs: Vec<(bool, bool, bool, bool, Option<String>, Option<String>)> = Vec::new();
        for r in &text_runs {
            let st = parse_rpr_style(para, r.rpr);
            let sig = (
                st.bold,
                st.italic,
                st.underline,
                st.strike,
                st.font_family,
                st.color,
            );
            if !sigs.contains(&sig) {
                sigs.push(sig);
            }
        }
        if sigs.len() > 1 {
            warnings.push("mixedRunsCollapsed".to_string());
        }
    }
    let mut edits: Vec<(usize, usize, Vec<u8>)> = Vec::new();
    match text_runs.first() {
        Some(first) => {
            if first.t_nodes.is_empty() {
                // 运行里有 tab/br 等文本但没有 w:t：直接在段尾追加新 run。
                if !new_text.is_empty() {
                    let ins = format!(
                        "<w:r><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                        escape_text(new_text)
                    );
                    edits.push((detail.close_start, detail.close_start, ins.into_bytes()));
                }
            } else {
                for (i, tn) in first.t_nodes.iter().enumerate() {
                    if i == 0 {
                        edits.push((tn.tag_start, tn.tag_end, t_element(new_text)));
                    } else {
                        edits.push((tn.tag_start, tn.tag_end, t_element("")));
                    }
                }
            }
            for run in text_runs.iter().skip(1) {
                for tn in &run.t_nodes {
                    edits.push((tn.tag_start, tn.tag_end, t_element("")));
                }
            }
        }
        None => {
            if !new_text.is_empty() {
                let ins = format!(
                    "<w:r><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                    escape_text(new_text)
                );
                edits.push((detail.close_start, detail.close_start, ins.into_bytes()));
            }
        }
    }
    Ok((apply_edits(para, edits), warnings))
}

#[derive(Debug, Default)]
struct RprChanges {
    bold: Option<bool>,
    italic: Option<bool>,
    underline: Option<bool>,
    strike: Option<bool>,
    font_family: Option<Option<String>>,
    font_size_pt: Option<Option<f64>>,
    color: Option<Option<String>>,
}

fn parse_tag_children(orig: &[u8], outer: &[u8]) -> Vec<(String, Vec<u8>)> {
    // 解析 `<w:rPr>...</w:rPr>` 或 `<w:pPr>...</w:pPr>` 的顶层子元素。
    let outer_name = outer;
    let mut reader = xml_reader(orig);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut children: Vec<(String, Vec<u8>)> = Vec::new();
    let mut cur: Option<(String, usize)> = None;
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
                if depth == 2 {
                    let local = String::from_utf8_lossy(e.name().local_name().as_ref()).into_owned();
                    cur = Some((local, prev));
                }
            }
            Event::Empty(e) => {
                if depth == 1 && e.name().local_name().as_ref() == outer_name {
                    // 自闭合外层标签（如 <w:rPr/>）
                } else if depth == 1 {
                    let local = String::from_utf8_lossy(e.name().local_name().as_ref()).into_owned();
                    children.push((local, orig[prev..after.min(orig.len())].to_vec()));
                }
            }
            Event::End(_) => {
                if depth == 2 {
                    if let Some((name, start)) = cur.take() {
                        children.push((name, orig[start..after.min(orig.len())].to_vec()));
                    }
                }
                depth = depth.saturating_sub(1);
            }
            _ => {}
        }
    }
    children
}

fn attr_pairs_from_tag(raw: &[u8]) -> Vec<(String, String)> {
    let mut reader = xml_reader(raw);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let ev = match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => e,
            _ => return Vec::new(),
        };
        let mut out = Vec::new();
        for a in ev.attributes().flatten() {
            if let Ok(v) = a.unescape_value() {
                let key = String::from_utf8_lossy(a.key.local_name().as_ref()).into_owned();
                out.push((key, v.into_owned()));
            }
        }
        return out;
    }
}

fn normalize_color(v: &str) -> Result<String, AppError> {
    let hex = v.trim().trim_start_matches('#').to_ascii_uppercase();
    if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(AppError::invalid_argument(format!(
            "颜色必须是 6 位十六进制 RGB：{v}"
        )));
    }
    Ok(hex)
}

fn updated_rpr(orig: Option<&[u8]>, ch: &RprChanges) -> Result<Vec<u8>, AppError> {
    let orig_bytes = orig.unwrap_or(&[]);
    let mut children = if orig_bytes.is_empty() {
        Vec::new()
    } else {
        parse_tag_children(orig_bytes, b"rPr")
    };
    let mut handled: Vec<&str> = Vec::new();

    let bool_tag = |_name: &str, val: Option<bool>, true_xml: &str, false_xml: &str| -> Option<Vec<u8>> {
        val.map(|b| if b { true_xml } else { false_xml }.as_bytes().to_vec())
    };
    let font_tag = match &ch.font_family {
        None => None,
        Some(None) => Some(Vec::new()),
        Some(Some(s)) => {
            let s = s.trim();
            if s.is_empty() {
                return Err(AppError::invalid_argument("字体名不能为空"));
            }
            let e = escape_attr(s);
            Some(
                format!(
                    "<w:rFonts w:ascii=\"{e}\" w:hAnsi=\"{e}\" w:eastAsia=\"{e}\" w:cs=\"{e}\"/>",
                )
                .into_bytes(),
            )
        }
    };
    let size_tag = match &ch.font_size_pt {
        None => None,
        Some(None) => Some(Vec::new()),
        Some(Some(pt)) => {
            if !pt.is_finite() || *pt <= 0.0 || *pt > 1638.0 {
                return Err(AppError::invalid_argument("字号必须在 0–1638 pt 之间"));
            }
            let half = (*pt * 2.0).round() as i64;
            Some(format!("<w:sz w:val=\"{half}\"/><w:szCs w:val=\"{half}\"/>").into_bytes())
        }
    };
    let color_tag = match &ch.color {
        None => None,
        Some(None) => Some(Vec::new()),
        Some(Some(v)) => {
            let hex = normalize_color(v)?;
            Some(format!("<w:color w:val=\"{hex}\"/>").into_bytes())
        }
    };

    let mut new_children: Vec<(String, Vec<u8>)> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for (name, raw) in children.drain(..) {
        let lower_name = name.clone();
        let lower = lower_name.as_str();
        let replacement: Option<Option<Vec<u8>>> = match lower {
            "b" => {
                handled.push("b");
                bool_tag("b", ch.bold, "<w:b/>", "<w:b w:val=\"0\"/>").map(Some)
            }
            "i" => {
                handled.push("i");
                bool_tag("i", ch.italic, "<w:i/>", "<w:i w:val=\"0\"/>").map(Some)
            }
            "u" => {
                handled.push("u");
                bool_tag(
                    "u",
                    ch.underline,
                    "<w:u w:val=\"single\"/>",
                    "<w:u w:val=\"none\"/>",
                )
                .map(Some)
            }
            "strike" => {
                handled.push("strike");
                bool_tag("strike", ch.strike, "<w:strike/>", "<w:strike w:val=\"0\"/>").map(Some)
            }
            "rFonts" => {
                handled.push("rFonts");
                font_tag.clone().map(Some)
            }
            "sz" => {
                handled.push("sz");
                size_tag.as_ref().map(|v| {
                    if v.is_empty() {
                        None
                    } else {
                        let half = (*ch.font_size_pt.as_ref().unwrap().as_ref().unwrap() * 2.0).round() as i64;
                        Some(format!("<w:sz w:val=\"{half}\"/>").into_bytes())
                    }
                })
            }
            "szCs" => {
                handled.push("szCs");
                size_tag.as_ref().map(|v| {
                    if v.is_empty() {
                        None
                    } else {
                        let half = (*ch.font_size_pt.as_ref().unwrap().as_ref().unwrap() * 2.0).round() as i64;
                        Some(format!("<w:szCs w:val=\"{half}\"/>").into_bytes())
                    }
                })
            }
            "color" => {
                handled.push("color");
                color_tag.clone().map(Some)
            }
            _ => None,
        };
        match replacement {
            None => new_children.push((name, raw)),
            Some(Some(bytes)) => {
                seen.push(lower_name.clone());
                new_children.push((name, bytes));
            }
            Some(None) => {
                seen.push(lower_name);
            }
        }
    }
    let append_if_new = |new_children: &mut Vec<(String, Vec<u8>)>, name: &str, bytes: Option<&Vec<u8>>| {
        if !seen.iter().any(|s| s == name) {
            if let Some(b) = bytes {
                if !b.is_empty() {
                    new_children.push((name.to_string(), b.clone()));
                }
            }
        }
    };
    if let Some(v) = bool_tag("b", ch.bold, "<w:b/>", "<w:b w:val=\"0\"/>") {
        append_if_new(&mut new_children, "b", Some(&v));
    }
    if let Some(v) = bool_tag("i", ch.italic, "<w:i/>", "<w:i w:val=\"0\"/>") {
        append_if_new(&mut new_children, "i", Some(&v));
    }
    if let Some(v) = bool_tag(
        "u",
        ch.underline,
        "<w:u w:val=\"single\"/>",
        "<w:u w:val=\"none\"/>",
    ) {
        append_if_new(&mut new_children, "u", Some(&v));
    }
    if let Some(v) = bool_tag("strike", ch.strike, "<w:strike/>", "<w:strike w:val=\"0\"/>") {
        append_if_new(&mut new_children, "strike", Some(&v));
    }
    if let Some(v) = &font_tag {
        append_if_new(&mut new_children, "rFonts", Some(v));
    }
    if let Some(v) = &size_tag {
        if !v.is_empty() {
            append_if_new(&mut new_children, "sz", Some(v));
            append_if_new(&mut new_children, "szCs", Some(v));
        }
    }
    if let Some(v) = &color_tag {
        append_if_new(&mut new_children, "color", Some(v));
    }
    if new_children.is_empty() {
        return Ok(Vec::new());
    }
    let mut out = b"<w:rPr>".to_vec();
    for (_, raw) in new_children {
        out.extend_from_slice(&raw);
    }
    out.extend_from_slice(b"</w:rPr>");
    Ok(out)
}

fn split_run_offset(text: &str, idx: usize) -> (String, String) {
    let mut before = String::new();
    let mut after = String::new();
    for (i, ch) in text.chars().enumerate() {
        if i < idx {
            before.push(ch);
        } else {
            after.push(ch);
        }
    }
    (before, after)
}

fn patch_runs(
    para: &[u8],
    detail: &ParagraphDetail,
    char_start: u32,
    char_end: u32,
    ch: &RprChanges,
) -> Result<Vec<u8>, AppError> {
    let total_chars = detail.runs.iter().map(|r| r.text.chars().count()).sum::<usize>();
    let start = char_start as usize;
    let end = char_end as usize;
    if start >= end || end > total_chars {
        return Err(AppError::invalid_argument(format!(
            "字符范围越界：{char_start}..{char_end}（段长 {total_chars}）"
        )));
    }
    let mut edits: Vec<(usize, usize, Vec<u8>)> = Vec::new();
    let mut offset = 0usize;
    for run in &detail.runs {
        let len = run.text.chars().count();
        let run_start = offset;
        let run_end = offset + len;
        if len > 0 && run_start < end && run_end > start {
            let lo = start.max(run_start) - run_start;
            let hi = end.min(run_end) - run_start;
            let (before, rest) = split_run_offset(&run.text, lo);
            let (mid, after) = split_run_offset(&rest, hi - lo);
            let (orig_open, orig_rpr) = run_open_and_rpr(run, para);
            let new_rpr = updated_rpr(
                if orig_rpr.is_empty() {
                    None
                } else {
                    Some(orig_rpr.as_slice())
                },
                ch,
            )?;
            let mut replacement = Vec::new();
            if !before.is_empty() {
                replacement.extend_from_slice(&build_run(&orig_open, &orig_rpr, &before));
            }
            if !mid.is_empty() {
                replacement.extend_from_slice(&build_run(&orig_open, &new_rpr, &mid));
            }
            if !after.is_empty() {
                replacement.extend_from_slice(&build_run(&orig_open, &orig_rpr, &after));
            }
            edits.push((run.start, run.end, replacement));
        }
        offset = run_end;
    }
    if edits.is_empty() {
        return Err(AppError::invalid_argument("字符范围未命中任何文本 run"));
    }
    Ok(apply_edits(para, edits))
}

#[derive(Debug, Default)]
struct PPrOps {
    style_id: Option<String>,
    align: Option<String>,
    line_spacing: Option<Option<f64>>,
    space_before_pt: Option<Option<f64>>,
    space_after_pt: Option<Option<f64>>,
    first_line_indent_pt: Option<Option<f64>>,
    left_indent_pt: Option<Option<f64>>,
    right_indent_pt: Option<Option<f64>>,
}

fn rebuild_ppr(orig: Option<&[u8]>, ops: &PPrOps) -> Result<Option<Vec<u8>>, AppError> {
    let orig_bytes = orig.unwrap_or(&[]);
    let mut children = if orig_bytes.is_empty() {
        Vec::new()
    } else {
        parse_tag_children(orig_bytes, b"pPr")
    };
    let mut out_children: Vec<(String, Vec<u8>)> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let mut changed_existing = false;
    for (name, raw) in children.drain(..) {
        match name.as_str() {
            "pStyle" if ops.style_id.is_some() => {
                let v = escape_attr(ops.style_id.as_ref().unwrap());
                out_children.push((name, format!("<w:pStyle w:val=\"{v}\"/>").into_bytes()));
                seen.push("pStyle".into());
                changed_existing = true;
            }
            "jc" if ops.align.is_some() => {
                let v = ops.align.as_ref().unwrap();
                out_children.push((name, format!("<w:jc w:val=\"{v}\"/>").into_bytes()));
                seen.push("jc".into());
                changed_existing = true;
            }
            "spacing"
                if ops.line_spacing.is_some()
                    || ops.space_before_pt.is_some()
                    || ops.space_after_pt.is_some() =>
            {
                let mut attrs: Vec<(String, String)> = attr_pairs_from_tag(&raw);
                let mut map: std::collections::BTreeMap<String, String> = attrs.drain(..).collect();
                if let Some(v) = &ops.line_spacing {
                    match v {
                        None => {
                            map.remove("line");
                            map.remove("lineRule");
                        }
                        Some(mult) => {
                            if !mult.is_finite() || *mult <= 0.0 {
                                return Err(AppError::invalid_argument("行距倍数必须大于 0"));
                            }
                            let line = (*mult * 240.0).round() as i64;
                            map.insert("line".into(), line.to_string());
                            map.insert("lineRule".into(), "auto".into());
                        }
                    }
                }
                if let Some(v) = &ops.space_before_pt {
                    match v {
                        None => {
                            map.remove("before");
                        }
                        Some(pt) => {
                            if !pt.is_finite() {
                                return Err(AppError::invalid_argument("段前距非法"));
                            }
                            map.insert("before".into(), (pt * 20.0).round().to_string());
                        }
                    }
                }
                if let Some(v) = &ops.space_after_pt {
                    match v {
                        None => {
                            map.remove("after");
                        }
                        Some(pt) => {
                            if !pt.is_finite() {
                                return Err(AppError::invalid_argument("段后距非法"));
                            }
                            map.insert("after".into(), (pt * 20.0).round().to_string());
                        }
                    }
                }
                seen.push("spacing".into());
                changed_existing = true;
                if !map.is_empty() {
                    let mut tag = String::from("<w:spacing");
                    for (k, v) in map {
                        tag.push_str(&format!(" w:{k}=\"{}\"", escape_attr(&v)));
                    }
                    tag.push_str("/>");
                    out_children.push((name, tag.into_bytes()));
                }
            }
            "ind"
                if ops.first_line_indent_pt.is_some()
                    || ops.left_indent_pt.is_some()
                    || ops.right_indent_pt.is_some() =>
            {
                let attrs = attr_pairs_from_tag(&raw);
                let mut map: std::collections::BTreeMap<String, String> = attrs.into_iter().collect();
                if let Some(v) = &ops.first_line_indent_pt {
                    match v {
                        None => {
                            map.remove("firstLine");
                        }
                        Some(pt) => {
                            if !pt.is_finite() {
                                return Err(AppError::invalid_argument("首行缩进非法"));
                            }
                            map.insert("firstLine".into(), (pt * 20.0).round().to_string());
                        }
                    }
                }
                if let Some(v) = &ops.left_indent_pt {
                    map.remove("start");
                    match v {
                        None => {
                            map.remove("left");
                        }
                        Some(pt) => {
                            if !pt.is_finite() {
                                return Err(AppError::invalid_argument("左缩进非法"));
                            }
                            map.insert("left".into(), (pt * 20.0).round().to_string());
                        }
                    }
                }
                if let Some(v) = &ops.right_indent_pt {
                    map.remove("end");
                    match v {
                        None => {
                            map.remove("right");
                        }
                        Some(pt) => {
                            if !pt.is_finite() {
                                return Err(AppError::invalid_argument("右缩进非法"));
                            }
                            map.insert("right".into(), (pt * 20.0).round().to_string());
                        }
                    }
                }
                seen.push("ind".into());
                changed_existing = true;
                if !map.is_empty() {
                    let mut tag = String::from("<w:ind");
                    for (k, v) in map {
                        tag.push_str(&format!(" w:{k}=\"{}\"", escape_attr(&v)));
                    }
                    tag.push_str("/>");
                    out_children.push((name, tag.into_bytes()));
                }
            }
            _ => out_children.push((name, raw)),
        }
    }
    let _ = changed_existing;
    if let Some(style_id) = &ops.style_id {
        if !seen.iter().any(|s| s == "pStyle") {
            let v = escape_attr(style_id);
            out_children.insert(0, ("pStyle".into(), format!("<w:pStyle w:val=\"{v}\"/>").into_bytes()));
        }
    }
    if let Some(align) = &ops.align {
        if !matches!(align.as_str(), "left" | "center" | "right" | "both") {
            return Err(AppError::invalid_argument("对齐方式只能是 left/center/right/both"));
        }
        if !seen.iter().any(|s| s == "jc") {
            out_children.push(("jc".into(), format!("<w:jc w:val=\"{align}\"/>").into_bytes()));
        }
    }
    if !seen.iter().any(|s| s == "spacing") {
        let mut map = std::collections::BTreeMap::new();
        if let Some(Some(mult)) = ops.line_spacing {
            if !mult.is_finite() || mult <= 0.0 {
                return Err(AppError::invalid_argument("行距倍数必须大于 0"));
            }
            map.insert("line", (mult * 240.0).round().to_string());
            map.insert("lineRule", "auto".into());
        }
        if let Some(Some(pt)) = ops.space_before_pt {
            map.insert("before", (pt * 20.0).round().to_string());
        }
        if let Some(Some(pt)) = ops.space_after_pt {
            map.insert("after", (pt * 20.0).round().to_string());
        }
        if !map.is_empty() {
            let mut tag = String::from("<w:spacing");
            for (k, v) in map {
                tag.push_str(&format!(" w:{k}=\"{}\"", escape_attr(&v)));
            }
            tag.push_str("/>");
            out_children.push(("spacing".into(), tag.into_bytes()));
        }
    }
    if !seen.iter().any(|s| s == "ind") {
        let mut map = std::collections::BTreeMap::new();
        if let Some(Some(pt)) = ops.first_line_indent_pt {
            map.insert("firstLine", (pt * 20.0).round().to_string());
        }
        if let Some(Some(pt)) = ops.left_indent_pt {
            map.insert("left", (pt * 20.0).round().to_string());
        }
        if let Some(Some(pt)) = ops.right_indent_pt {
            map.insert("right", (pt * 20.0).round().to_string());
        }
        if !map.is_empty() {
            let mut tag = String::from("<w:ind");
            for (k, v) in map {
                tag.push_str(&format!(" w:{k}=\"{}\"", escape_attr(&v)));
            }
            tag.push_str("/>");
            out_children.push(("ind".into(), tag.into_bytes()));
        }
    }
    if out_children.is_empty() {
        return Ok(None);
    }
    let mut out = b"<w:pPr>".to_vec();
    for (_, raw) in out_children {
        out.extend_from_slice(&raw);
    }
    out.extend_from_slice(b"</w:pPr>");
    Ok(Some(out))
}

fn apply_ppr(
    para: &[u8],
    detail: &ParagraphDetail,
    ops: &PPrOps,
) -> Result<Vec<u8>, AppError> {
    let orig = detail.p_pr.map(|(s, e)| &para[s..e]);
    let new_ppr = rebuild_ppr(orig, ops)?;
    match (detail.p_pr, new_ppr) {
        (Some((s, e)), Some(bytes)) => Ok(apply_edits(para, vec![(s, e, bytes)])),
        (Some((s, e)), None) => Ok(apply_edits(para, vec![(s, e, Vec::new())])),
        (None, Some(bytes)) => Ok(apply_edits(para, vec![(detail.open_end, detail.open_end, bytes)])),
        (None, None) => Ok(para.to_vec()),
    }
}

fn patch_one(
    para: &[u8],
    detail: &ParagraphDetail,
    patch: &DocxPatch,
    styles: &StyleSet,
) -> Result<(Vec<u8>, Vec<String>), AppError> {
    match patch {
        DocxPatch::ReplaceText { text, .. } => replace_text(para, detail, text),
        DocxPatch::SetRunStyle {
            char_start,
            char_end,
            bold,
            italic,
            underline,
            ..
        } => {
            let ch = RprChanges {
                bold: *bold,
                italic: *italic,
                underline: *underline,
                ..Default::default()
            };
            Ok((patch_runs(para, detail, *char_start, *char_end, &ch)?, Vec::new()))
        }
        DocxPatch::SetRunFormat {
            char_start,
            char_end,
            bold,
            italic,
            underline,
            strike,
            font_family,
            font_size_pt,
            color,
            ..
        } => {
            let ch = RprChanges {
                bold: *bold,
                italic: *italic,
                underline: *underline,
                strike: *strike,
                font_family: font_family.clone(),
                font_size_pt: *font_size_pt,
                color: color.clone(),
            };
            Ok((patch_runs(para, detail, *char_start, *char_end, &ch)?, Vec::new()))
        }
        DocxPatch::SetParagraphStyle { style_id, .. } => {
            if !styles.contains(style_id) {
                return Err(AppError::invalid_argument(format!(
                    "样式不存在于 styles.xml：{style_id}"
                )));
            }
            let ops = PPrOps {
                style_id: Some(style_id.clone()),
                ..Default::default()
            };
            Ok((apply_ppr(para, detail, &ops)?, Vec::new()))
        }
        DocxPatch::SetParagraphFormat {
            align,
            line_spacing,
            space_before_pt,
            space_after_pt,
            first_line_indent_pt,
            left_indent_pt,
            right_indent_pt,
            ..
        } => {
            let ops = PPrOps {
                style_id: None,
                align: align.clone(),
                line_spacing: *line_spacing,
                space_before_pt: *space_before_pt,
                space_after_pt: *space_after_pt,
                first_line_indent_pt: *first_line_indent_pt,
                left_indent_pt: *left_indent_pt,
                right_indent_pt: *right_indent_pt,
            };
            Ok((apply_ppr(para, detail, &ops)?, Vec::new()))
        }
    }
}

/// 对内存 document.xml 应用单个补丁；返回新 document.xml、被改段落与告警（不做整批回滚）。
pub fn apply_patch_to_xml(
    xml: &[u8],
    styles: &StyleSet,
    limits: &OfficeLimits,
    track_revisions: bool,
    patch: &DocxPatch,
) -> Result<(Vec<u8>, super::DocxBlock, Vec<String>), AppError> {
    let parsed: ParsedDocument = parse_document(xml, styles, limits, track_revisions)?;
    let idx = patch.paragraph_index();
    let block = parsed
        .blocks
        .iter()
        .find(|b| b.paragraph_index == idx)
        .ok_or_else(|| AppError::invalid_argument(format!("段落序号越界：{idx}")))?;
    if !block.editable {
        return Err(AppError::docx_read_only_node(
            format!("段落 {idx} 含只读复杂节点"),
            block.read_only_reasons.clone(),
        ));
    }
    if block.text_hash != patch.base_text_hash() {
        return Err(AppError::conflict(block.text_hash.clone()));
    }
    let span = parsed
        .spans
        .iter()
        .find(|s| s.paragraph_index == idx)
        .ok_or_else(|| AppError::invalid_argument(format!("段落区间缺失：{idx}")))?;
    let para = &xml[span.start..span.end];
    let detail = super::parse::inspect_paragraph(para)?;
    let (new_para, warnings) = patch_one(para, &detail, patch, styles)?;
    let mut out = xml.to_vec();
    splice_bytes(&mut out, span.start, span.end, &new_para);
    // 立即重解析，确保字节修改保持良构且段落序号稳定。
    let reparsed = parse_document(&out, styles, limits, track_revisions)?;
    let changed = reparsed
        .blocks
        .iter()
        .find(|b| b.paragraph_index == idx)
        .cloned()
        .ok_or_else(|| AppError::docx_validation_failed("补丁后段落丢失"))?;
    if reparsed.blocks.len() != parsed.blocks.len() {
        return Err(AppError::docx_validation_failed("补丁后段落数量发生变化"));
    }
    Ok((out, changed, warnings))
}
//! DOCX 段落级字节区间补丁：只改被选中的 `w:p`，绝不触碰 `w:sectPr` 以外的结构。

use quick_xml::events::Event;
use quire_core::AppError;

use super::parse::{
    parse_rpr_style, ParagraphDetail, StyleSet,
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

fn replace_text_plain(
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

fn replace_text(
    para: &[u8],
    detail: &ParagraphDetail,
    new_text: &str,
) -> Result<(Vec<u8>, Vec<String>), AppError> {
    if detail.hyperlinks.is_empty() {
        return replace_text_plain(para, detail, new_text);
    }
    let old_chars: Vec<char> = detail.runs.iter().flat_map(|r| r.text.chars()).collect();
    let mut links: Vec<(usize, usize, String, usize)> = Vec::new();
    for h in &detail.hyperlinks {
        let start = h.char_start as usize;
        let end = h.char_end as usize;
        if start < end && end <= old_chars.len() {
            links.push((start, end, old_chars[start..end].iter().collect(), h.start));
        }
    }
    if links.is_empty() {
        return replace_text_plain(para, detail, new_text);
    }
    links.sort_by_key(|(start, _, _, _)| *start);
    // Determine which runs are inside hyperlinks (hyperlink XML stays untouched).
    let mut run_ranges: Vec<(usize, usize)> = Vec::with_capacity(detail.runs.len());
    let mut cursor = 0usize;
    for r in &detail.runs {
        let len = r.text.chars().count();
        run_ranges.push((cursor, cursor + len));
        cursor += len;
    }
    let overlaps_link = |rs: usize, re: usize| -> bool {
        links.iter().any(|(ls, le, _, _)| {
            if rs == re {
                rs > *ls && rs < *le
            } else {
                rs < *le && re > *ls
            }
        })
    };
    let outside_text_runs: Vec<(&super::parse::ParaRun, usize, usize)> = detail
        .runs
        .iter()
        .enumerate()
        .filter(|(i, r)| {
            let (rs, re) = run_ranges[*i];
            !r.text.is_empty() && !r.t_nodes.is_empty() && !overlaps_link(rs, re)
        })
        .map(|(i, r)| {
            let (rs, _) = run_ranges[i];
            let region = links.iter().filter(|(_, le, _, _)| *le <= rs).count();
            (r, region, rs)
        })
        .collect();
    if outside_text_runs.is_empty() {
        // Pure-hyperlink paragraph: keep the legacy behavior (text edits only the link runs).
        return replace_text_plain(para, detail, new_text);
    }
    // New text must retain every link's visible text in order; surrounding/plain text is replaceable.
    let new_chars: Vec<char> = new_text.chars().collect();
    let mut segments: Vec<String> = Vec::with_capacity(links.len() + 1);
    let mut new_pos = 0usize;
    for (_, _, link_text, _) in &links {
        let needle: Vec<char> = link_text.chars().collect();
        let mut found = None;
        if !needle.is_empty() && new_pos + needle.len() <= new_chars.len() {
            for pos in new_pos..=(new_chars.len() - needle.len()) {
                if new_chars[pos..pos + needle.len()] == needle[..] {
                    found = Some(pos);
                    break;
                }
            }
        }
        let Some(pos) = found else {
            return Err(AppError::invalid_argument_reason(
                "超链接文字不可修改，仅可编辑链接以外的文字",
                "docxLinkLocked",
            ));
        };
        segments.push(new_chars[new_pos..pos].iter().collect());
        new_pos = pos + needle.len();
    }
    segments.push(new_chars[new_pos..].iter().collect());

    let mut warnings = Vec::new();
    if outside_text_runs.len() > 1 {
        let mut sigs: Vec<(bool, bool, bool, bool, Option<String>, Option<String>)> = Vec::new();
        for (r, _, _) in &outside_text_runs {
            let st = parse_rpr_style(para, r.rpr);
            let sig = (st.bold, st.italic, st.underline, st.strike, st.font_family, st.color);
            if !sigs.contains(&sig) {
                sigs.push(sig);
            }
        }
        if sigs.len() > 1 {
            warnings.push("mixedRunsCollapsed".to_string());
        }
    }
    let mut edits: Vec<(usize, usize, Vec<u8>)> = Vec::new();
    for (region, segment) in segments.iter().enumerate() {
        let runs_in_region: Vec<&super::parse::ParaRun> = outside_text_runs
            .iter()
            .filter(|(_, reg, _)| *reg == region)
            .map(|(r, _, _)| *r)
            .collect();
        if let Some(first) = runs_in_region.first() {
            for (i, tn) in first.t_nodes.iter().enumerate() {
                if i == 0 {
                    edits.push((tn.tag_start, tn.tag_end, t_element(segment)));
                } else {
                    edits.push((tn.tag_start, tn.tag_end, t_element("")));
                }
            }
            for run in runs_in_region.iter().skip(1) {
                for tn in &run.t_nodes {
                    edits.push((tn.tag_start, tn.tag_end, t_element("")));
                }
            }
        } else if !segment.is_empty() {
            let insert_at = if region < links.len() {
                links[region].3
            } else {
                detail.close_start
            };
            let ins = format!(
                "<w:r><w:t xml:space=\"preserve\">{}</w:t></w:r>",
                escape_text(segment)
            );
            edits.push((insert_at, insert_at, ins.into_bytes()));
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
    /// Some(None) 删除 numPr；Some(Some((numId, ilvl))) 写入 numPr。
    num_pr: Option<Option<(String, u8)>>,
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
    if ops.num_pr.is_some() {
        // 先移除已有 numPr（若上方未单独处理；此处按名字过滤）。
        out_children.retain(|(n, _)| n != "numPr");
        if let Some(Some((num_id, lvl))) = &ops.num_pr {
            let lvl = (*lvl).min(8);
            let tag = format!(
                "<w:numPr><w:ilvl w:val=\"{lvl}\"/><w:numId w:val=\"{}\"/></w:numPr>",
                escape_attr(num_id)
            )
            .into_bytes();
            // numPr 位于 pStyle 之后、spacing/ind/jc 之前。
            let pos = out_children
                .iter()
                .position(|(n, _)| matches!(n.as_str(), "spacing" | "ind" | "jc"))
                .unwrap_or(out_children.len());
            // 保持在 pStyle / keepNext 等早期元素之后：若首位是 pStyle 则后移一位。
            let pos = if pos == 1 && out_children.first().map(|(n, _)| n == "pStyle").unwrap_or(false) {
                // pStyle 之后已经是最合适的位置。
                1
            } else {
                pos
            };
            out_children.insert(pos.min(out_children.len()), ("numPr".into(), tag));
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
                num_pr: None,
            };
            Ok((apply_ppr(para, detail, &ops)?, Vec::new()))
        }
        _ => Err(AppError::invalid_argument("补丁类型暂未实现")),
    }
}

/// DOCX 会话内的部件状态：document.xml + 可能被补丁改动的三个辅助部件。
#[derive(Debug, Clone, Default)]
pub struct DocxState {
    pub xml: Vec<u8>,
    pub rels: Option<Vec<u8>>,
    pub numbering: Option<Vec<u8>>,
    pub content_types: Option<Vec<u8>>,
}

fn parse_for_state(
    state: &DocxState,
    styles: &StyleSet,
    limits: &OfficeLimits,
    track_revisions: bool,
) -> Result<super::parse::ParsedDocument, AppError> {
    super::parse::parse_document_full(
        &state.xml,
        styles,
        state.numbering.as_deref(),
        state.rels.as_deref(),
        limits,
        track_revisions,
    )
}

fn apply_multi_list_patch(
    state: &DocxState,
    styles: &StyleSet,
    limits: &OfficeLimits,
    track_revisions: bool,
    patch: &DocxPatch,
) -> Result<(DocxState, Vec<u32>, Vec<String>), AppError> {
    let parsed = parse_for_state(state, styles, limits, track_revisions)?;
    let mut warnings: Vec<String> = Vec::new();
    let mut next = state.clone();
    let mut new_para_edits: Vec<(usize, usize, Vec<u8>)> = Vec::new();
    let mut changed: Vec<u32> = Vec::new();
    match patch {
        DocxPatch::SetList {
            paragraph_indexes,
            base_text_hashes,
            list_kind,
            numbering_mode,
        } => {
            if paragraph_indexes.len() != base_text_hashes.len() {
                return Err(AppError::invalid_argument(
                    "paragraphIndexes 与 baseTextHashes 长度不一致",
                ));
            }
            if !matches!(list_kind.as_str(), "bullet" | "numbered" | "none") {
                return Err(AppError::invalid_argument(
                    "listKind 只能是 bullet/numbered/none",
                ));
            }
            let mode = numbering_mode.as_deref().unwrap_or("continue");
            if !matches!(mode, "continue" | "restart") {
                return Err(AppError::invalid_argument(
                    "numberingMode 只能是 continue/restart",
                ));
            }
            // 先整批校验（越界 / 只读 / hash 冲突），任何一项失败整批不写。
            for (idx, hash) in paragraph_indexes.iter().zip(base_text_hashes.iter()) {
                let block = parsed
                    .blocks
                    .iter()
                    .find(|b| b.paragraph_index == *idx)
                    .ok_or_else(|| AppError::invalid_argument(format!("段落序号越界：{idx}")))?;
                if block.list.is_none() && would_be_read_only(block, patch) {
                    return Err(AppError::docx_read_only_node(
                        format!("段落 {idx} 含只读复杂节点"),
                        block.read_only_reasons.clone(),
                    ));
                }
                if !would_be_editable(block, patch) {
                    return Err(AppError::docx_read_only_node(
                        format!("段落 {idx} 含只读复杂节点"),
                        block.read_only_reasons.clone(),
                    ));
                }
                if block.text_hash != *hash {
                    return Err(AppError::conflict(block.text_hash.clone()));
                }
            }
            let mut num_id: Option<String> = None;
            if list_kind != "none" {
                let mut numbering = next.numbering.clone().unwrap_or_default();
                let id = super::numbering::ensure_num(&mut numbering, list_kind, mode == "restart")?;
                let was_missing = next.numbering.is_none();
                next.numbering = Some(numbering);
                if was_missing || is_numbering_not_registered(&next) {
                    super::numbering::ensure_numbering_registered(
                        &mut next.rels,
                        &mut next.content_types,
                    )?;
                }
                num_id = Some(id);
            }
            for (idx, _) in paragraph_indexes.iter().zip(base_text_hashes.iter()) {
                let block = parsed
                    .blocks
                    .iter()
                    .find(|b| b.paragraph_index == *idx)
                    .unwrap();
                let span = parsed
                    .spans
                    .iter()
                    .find(|s| s.paragraph_index == *idx)
                    .ok_or_else(|| AppError::invalid_argument(format!("段落区间缺失：{idx}")))?;
                let para = &state.xml[span.start..span.end];
                let detail = super::parse::inspect_paragraph(para)?;
                let ops = if let Some(nid) = &num_id {
                    let level = block.list.as_ref().map(|l| l.level).unwrap_or(0).min(8);
                    PPrOps {
                        num_pr: Some(Some((nid.clone(), level))),
                        ..Default::default()
                    }
                } else {
                    PPrOps {
                        num_pr: Some(None),
                        ..Default::default()
                    }
                };
                let new_para = apply_ppr(para, &detail, &ops)?;
                new_para_edits.push((span.start, span.end, new_para));
                if !changed.contains(idx) {
                    changed.push(*idx);
                }
            }
        }
        DocxPatch::ChangeListLevel {
            paragraph_indexes,
            base_text_hashes,
            delta,
        } => {
            if paragraph_indexes.len() != base_text_hashes.len() {
                return Err(AppError::invalid_argument(
                    "paragraphIndexes 与 baseTextHashes 长度不一致",
                ));
            }
            if !matches!(*delta, -1 | 1) {
                return Err(AppError::invalid_argument("delta 只能是 -1 或 1"));
            }
            let mut targets: Vec<(u32, Option<(String, u8)>)> = Vec::new();
            for (idx, hash) in paragraph_indexes.iter().zip(base_text_hashes.iter()) {
                let block = parsed
                    .blocks
                    .iter()
                    .find(|b| b.paragraph_index == *idx)
                    .ok_or_else(|| AppError::invalid_argument(format!("段落序号越界：{idx}")))?;
                if !would_be_editable(block, patch) {
                    return Err(AppError::docx_read_only_node(
                        format!("段落 {idx} 含只读复杂节点"),
                        block.read_only_reasons.clone(),
                    ));
                }
                if block.text_hash != *hash {
                    return Err(AppError::conflict(block.text_hash.clone()));
                }
                let Some(lst) = block.list.as_ref() else {
                    return Err(AppError::invalid_argument_reason(
                        format!("段落 {idx} 不是列表段落"),
                        "notListParagraph",
                    ));
                };
                let new_level = lst.level as i32 + *delta;
                if !(0..=8).contains(&new_level) {
                    if !warnings.iter().any(|w| w == "listLevelLimit") {
                        warnings.push("listLevelLimit".into());
                    }
                    targets.push((*idx, None));
                } else {
                    targets.push((*idx, Some((lst.num_id.clone(), new_level as u8))));
                }
            }
            for (idx, target) in targets {
                let Some((nid, lvl)) = target else { continue };
                let span = parsed
                    .spans
                    .iter()
                    .find(|s| s.paragraph_index == idx)
                    .ok_or_else(|| AppError::invalid_argument(format!("段落区间缺失：{idx}")))?;
                let para = &state.xml[span.start..span.end];
                let detail = super::parse::inspect_paragraph(para)?;
                let ops = PPrOps {
                    num_pr: Some(Some((nid, lvl))),
                    ..Default::default()
                };
                let new_para = apply_ppr(para, &detail, &ops)?;
                new_para_edits.push((span.start, span.end, new_para));
                if !changed.contains(&idx) {
                    changed.push(idx);
                }
            }
        }
        _ => unreachable!(),
    }
    if !new_para_edits.is_empty() {
        next.xml = apply_edits(&state.xml, new_para_edits);
        let reparsed = parse_for_state(&next, styles, limits, track_revisions)?;
        if reparsed.blocks.len() != parsed.blocks.len() {
            return Err(AppError::docx_validation_failed("补丁后段落数量发生变化"));
        }
    }
    Ok((next, changed, warnings))
}

fn would_be_editable(block: &super::DocxBlock, patch: &DocxPatch) -> bool {
    if block.editable {
        return true;
    }
    // B6：只读原因只有 hyperlink 的段落允许文字/样式/链接补丁；含书签等其他原因仍只读。
    if is_hyperlink_only(block) {
        return matches!(
            patch,
            DocxPatch::ReplaceText { .. }
                | DocxPatch::SetRunStyle { .. }
                | DocxPatch::SetRunFormat { .. }
                | DocxPatch::SetHyperlink { .. }
                | DocxPatch::RemoveHyperlink { .. }
        );
    }
    false
}

fn would_be_read_only(block: &super::DocxBlock, _patch: &DocxPatch) -> bool {
    !would_be_editable(block, _patch)
}

pub(crate) fn is_hyperlink_only(block: &super::DocxBlock) -> bool {
    !block.read_only_reasons.is_empty()
        && block
            .read_only_reasons
            .iter()
            .all(|r| r == "hyperlink")
        && !block.editable
}

fn is_numbering_not_registered(_state: &DocxState) -> bool {
    // 新建 numbering 部件后总是重新走登记检查（幂等）。
    true
}

/// 对会话部件状态应用单个补丁；返回新状态、被改段落序号与告警（不做整批回滚）。
pub fn apply_patch_to_state(
    state: &DocxState,
    styles: &StyleSet,
    limits: &OfficeLimits,
    track_revisions: bool,
    patch: &DocxPatch,
) -> Result<(DocxState, Vec<u32>, Vec<String>), AppError> {
    if patch.is_multi() {
        return apply_multi_list_patch(state, styles, limits, track_revisions, patch);
    }
    if patch_is_hyperlink(patch) {
        return apply_hyperlink_patch(state, styles, limits, track_revisions, patch);
    }
    if let DocxPatch::SetSectionPageMargins {
        apply_to,
        section_index,
        margin_top_cm,
        margin_bottom_cm,
        margin_left_cm,
        margin_right_cm,
    } = patch
    {
        let parsed: super::parse::ParsedDocument =
            parse_for_state(state, styles, limits, track_revisions)?;
        let (new_xml, changed) = super::sections::apply_margins_patch(
            &state.xml,
            limits,
            apply_to,
            *section_index,
            *margin_top_cm,
            *margin_bottom_cm,
            *margin_left_cm,
            *margin_right_cm,
        )?;
        let mut next = state.clone();
        next.xml = new_xml;
        let reparsed = parse_for_state(&next, styles, limits, track_revisions)?;
        if reparsed.blocks.len() != parsed.blocks.len() {
            return Err(AppError::docx_validation_failed("补丁后段落数量发生变化"));
        }
        return Ok((next, changed, Vec::new()));
    }
    let xml = &state.xml;
    let parsed: super::parse::ParsedDocument = parse_for_state(state, styles, limits, track_revisions)?;
    let idx = patch.paragraph_index();
    let block = parsed
        .blocks
        .iter()
        .find(|b| b.paragraph_index == idx)
        .ok_or_else(|| AppError::invalid_argument(format!("段落序号越界：{idx}")))?;
    if !would_be_editable(block, patch) {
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
    let mut out = xml.clone();
    splice_bytes(&mut out, span.start, span.end, &new_para);
    let mut next = state.clone();
    next.xml = out;
    let reparsed = parse_for_state(&next, styles, limits, track_revisions)?;
    let _changed = reparsed
        .blocks
        .iter()
        .find(|b| b.paragraph_index == idx)
        .ok_or_else(|| AppError::docx_validation_failed("补丁后段落丢失"))?;
    if reparsed.blocks.len() != parsed.blocks.len() {
        return Err(AppError::docx_validation_failed("补丁后段落数量发生变化"));
    }
    Ok((next, vec![idx], warnings))
}

fn patch_is_hyperlink(patch: &DocxPatch) -> bool {
    matches!(
        patch,
        DocxPatch::SetHyperlink { .. } | DocxPatch::RemoveHyperlink { .. }
    )
}

/// 对内存 document.xml 应用单个补丁；返回新 document.xml、被改段落与告警（不做整批回滚）。
pub fn apply_patch_to_xml(
    xml: &[u8],
    styles: &StyleSet,
    limits: &OfficeLimits,
    track_revisions: bool,
    patch: &DocxPatch,
) -> Result<(Vec<u8>, super::DocxBlock, Vec<String>), AppError> {
    let state = DocxState {
        xml: xml.to_vec(),
        ..Default::default()
    };
    let (next, changed, warnings) = apply_patch_to_state(&state, styles, limits, track_revisions, patch)?;
    let parsed = parse_for_state(&next, styles, limits, track_revisions)?;
    let idx = changed.first().copied().unwrap_or_else(|| patch.paragraph_index());
    let block = parsed
        .blocks
        .iter()
        .find(|b| b.paragraph_index == idx)
        .cloned()
        .ok_or_else(|| AppError::docx_validation_failed("补丁后段落丢失"))?;
    Ok((next.xml, block, warnings))
}
// ===================== B6：DOCX 超链接 =====================

fn valid_external_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    ["http://", "https://", "mailto:"]
        .iter()
        .any(|scheme| lower.starts_with(scheme) && url.len() > scheme.len())
}

fn xml_attr_of_tag(tag: &str, name: &str) -> Option<String> {
    let pat_d = format!("{name}=\"");
    let pat_s = format!("{name}='");
    if let Some(pos) = tag.find(&pat_d) {
        let rest = &tag[pos + pat_d.len()..];
        return rest.find('"').map(|e| rest[..e].to_string());
    }
    if let Some(pos) = tag.find(&pat_s) {
        let rest = &tag[pos + pat_s.len()..];
        return rest.find('\'').map(|e| rest[..e].to_string());
    }
    None
}

fn rel_elements(rels: &str) -> Vec<(usize, usize, String)> {
    let bytes = rels.as_bytes();
    let mut out = Vec::new();
    let mut pos = 0usize;
    while let Some(rel) = rels[pos..].find("<Relationship") {
        let start = pos + rel;
        let Some(end_rel) = rels[start..].find("/>") else { break };
        let end = start + end_rel + 2;
        if end > bytes.len() {
            break;
        }
        let tag = &rels[start..end];
        let id = xml_attr_of_tag(tag, "Id").unwrap_or_default();
        out.push((start, end, id));
        pos = end;
    }
    out
}

fn ensure_hyperlink_rel(rels: &mut Option<Vec<u8>>, url: &str) -> Result<String, AppError> {
    let Some(existing) = rels.as_ref() else {
        return Err(AppError::parse_failed("DOCX 缺少 word/_rels/document.xml.rels"));
    };
    let text = String::from_utf8_lossy(existing).into_owned();
    let mut max_num: u32 = 0;
    for (_, _, id) in rel_elements(&text) {
        if let Some(rest) = id.strip_prefix("rId") {
            if let Ok(n) = rest.parse::<u32>() {
                max_num = max_num.max(n);
            }
        }
    }
    for (s, e, id) in rel_elements(&text) {
        let tag = &text[s..e];
        if tag.contains("/hyperlink")
            && xml_attr_of_tag(tag, "Target").as_deref() == Some(url)
            && xml_attr_of_tag(tag, "TargetMode").as_deref() == Some("External")
        {
            return Ok(id);
        }
    }
    let new_id = format!("rId{}", max_num + 1);
    let rel = format!(
        "<Relationship Id=\"{new_id}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink\" Target=\"{}\" TargetMode=\"External\"/>",
        escape_attr(url)
    );
    let Some(pos) = text.rfind("</Relationships>") else {
        return Err(AppError::parse_failed("document.xml.rels 结构异常"));
    };
    let mut out = text;
    out.insert_str(pos, &rel);
    *rels = Some(out.into_bytes());
    Ok(new_id)
}

fn remove_rel_by_id(rels: &mut Option<Vec<u8>>, id: &str) {
    let Some(existing) = rels.as_ref() else { return };
    let text = String::from_utf8_lossy(existing).into_owned();
    let elems = rel_elements(&text);
    for (s, e, rid) in elems.into_iter().rev() {
        if rid == id {
            let mut out = text.clone();
            out.replace_range(s..e, "");
            *rels = Some(out.into_bytes());
            return;
        }
    }
}

fn remove_xml_tags(s: &str, tag: &str) -> String {
    let prefix = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(pos) = rest.find(&prefix) {
        let after = &rest[pos + prefix.len()..];
        let next = after.chars().next().unwrap_or(' ');
        if !(next == ' ' || next == '/' || next == '>') {
            out.push_str(&rest[..pos + prefix.len()]);
            rest = after;
            continue;
        }
        out.push_str(&rest[..pos]);
        let Some(gt_rel) = after.find('>') else { return out; };
        let gt = pos + prefix.len() + gt_rel;
        if rest[..=gt].ends_with("/>") {
            rest = &rest[gt + 1..];
        } else if let Some(cpos) = rest[gt + 1..].find(&close) {
            rest = &rest[gt + 1 + cpos + close.len()..];
        } else {
            rest = &rest[gt + 1..];
        }
    }
    out.push_str(rest);
    out
}

/// 为超链接内的每个 run 显式写入蓝色 + 下划线，阅读视图（只读预览渲染器）无需依赖 styles.xml 的 Hyperlink 样式。
fn style_run_xml(run: &str) -> String {
    let Some(open_end) = run.find('>') else { return run.to_string(); };
    if run[..open_end].ends_with('/') { return run.to_string(); }
    let Some(close_at) = run.rfind("</w:r>") else { return run.to_string(); };
    let open = &run[..=open_end];
    let body = &run[open_end + 1..close_at];
    let tail = &run[close_at..];
    let link_props = "<w:color w:val=\"0563C1\"/><w:u w:val=\"single\"/>";
    let styled_body = if let Some(s) = body.find("<w:rPr>") {
        if let Some(e) = body[s + 7..].find("</w:rPr>") {
            let inner = remove_xml_tags(&remove_xml_tags(&body[s + 7..s + 7 + e], "w:color"), "w:u");
            format!("{}<w:rPr>{}{}</w:rPr>{}", &body[..s], inner, link_props, &body[s + 7 + e + 8..])
        } else {
            format!("{}{}{}", &body[..s], format!("<w:rPr>{}</w:rPr>", link_props), &body[s..])
        }
    } else if let Some(pos) = body.find("<w:rPr/>") {
        format!("{}<w:rPr>{}</w:rPr>{}", &body[..pos], link_props, &body[pos + 8..])
    } else {
        format!("<w:rPr>{}</w:rPr>{}", link_props, body)
    };
    format!("{}{}{}", open, styled_body, tail)
}

fn style_hyperlink_runs(inner: &str) -> String {
    let mut out = String::with_capacity(inner.len() + 64);
    let mut rest = inner;
    while let Some(pos) = rest.find("<w:r") {
        let after = &rest[pos + 4..];
        let next = after.chars().next().unwrap_or(' ');
        if !(next == ' ' || next == '>' || next == '/') {
            out.push_str(&rest[..pos + 4]);
            rest = after;
            continue;
        }
        let Some(close_rel) = rest[pos..].find("</w:r>") else { break; };
        let end = pos + close_rel + 6;
        out.push_str(&rest[..pos]);
        out.push_str(&style_run_xml(&rest[pos..end]));
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

fn style_paragraph_hyperlinks(para: &[u8]) -> Vec<u8> {
    let s = String::from_utf8_lossy(para).into_owned();
    let mut out = String::with_capacity(s.len() + 128);
    let mut rest = s.as_str();
    while let Some(pos) = rest.find("<w:hyperlink") {
        let after = &rest[pos + "<w:hyperlink".len()..];
        let next = after.chars().next().unwrap_or(' ');
        if !(next == ' ' || next == '>' || next == '/') {
            out.push_str(&rest[..pos + "<w:hyperlink".len()]);
            rest = after;
            continue;
        }
        let Some(open_rel) = after.find('>') else { break; };
        let open_end = pos + "<w:hyperlink".len() + open_rel;
        if rest[..=open_end].ends_with("/>") {
            out.push_str(&rest[..=open_end]);
            rest = &rest[open_end + 1..];
            continue;
        }
        let Some(close_rel) = rest[open_end + 1..].find("</w:hyperlink>") else { break; };
        let close_at = open_end + 1 + close_rel;
        out.push_str(&rest[..=open_end]);
        out.push_str(&style_hyperlink_runs(&rest[open_end + 1..close_at]));
        out.push_str("</w:hyperlink>");
        rest = &rest[close_at + "</w:hyperlink>".len()..];
    }
    out.push_str(rest);
    out.into_bytes()
}

fn strip_hyperlink_style(inner: &[u8]) -> Vec<u8> {
    let s = String::from_utf8_lossy(inner).into_owned();
    let mut out = s
        .replace("<w:rStyle w:val=\"Hyperlink\"/>", "")
        .replace("<w:rStyle w:val=\"Hyperlink\" />", "")
        .replace("<w:rStyle w:val='Hyperlink'/>", "");
    out = out
        .replace("<w:color w:val=\"0563C1\"/>", "")
        .replace("<w:color w:val=\"0563C1\" />", "")
        .replace("<w:u w:val=\"single\"/>", "")
        .replace("<w:u w:val=\"single\" />", "");
    out = out.replace("<w:rPr></w:rPr>", "<w:rPr/>");
    // 若 rPr 因此变空，保持空 rPr 也合法，无需处理。
    out.shrink_to_fit();
    out.into_bytes()
}

fn link_attr_str(target: &super::DocxHyperlinkTarget, rid: Option<&str>) -> String {
    match target {
        super::DocxHyperlinkTarget::External { url } => {
            let id = rid
                .map(|s| s.to_string())
                .unwrap_or_else(|| "rId1".to_string());
            let _ = url;
            format!(" r:id=\"{}\"", escape_attr(&id))
        }
        super::DocxHyperlinkTarget::Anchor { bookmark } => {
            format!(" w:anchor=\"{}\"", escape_attr(bookmark))
        }
    }
}

fn apply_hyperlink_patch(
    state: &DocxState,
    styles: &StyleSet,
    limits: &OfficeLimits,
    track_revisions: bool,
    patch: &DocxPatch,
) -> Result<(DocxState, Vec<u32>, Vec<String>), AppError> {
    let parsed = parse_for_state(state, styles, limits, track_revisions)?;
    let idx = patch.paragraph_index();
    let block = parsed
        .blocks
        .iter()
        .find(|b| b.paragraph_index == idx)
        .ok_or_else(|| AppError::invalid_argument(format!("段落序号越界：{idx}")))?;
    if !would_be_editable(block, patch) {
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
    let para = &state.xml[span.start..span.end];
    let detail = super::parse::inspect_paragraph(para)?;
    let total_chars: usize = detail.runs.iter().map(|r| r.text.chars().count()).sum();
    let mut next = state.clone();
    let new_para = match patch {
        DocxPatch::SetHyperlink {
            char_start,
            char_end,
            target,
            text,
            ..
        } => {
            let start = *char_start as usize;
            let end = *char_end as usize;
            if start >= end || end > total_chars {
                return Err(AppError::invalid_argument(format!(
                    "字符范围越界：{char_start}..{char_end}（段长 {total_chars}）"
                )));
            }
            // 协议与书签校验。
            let mut new_rid: Option<String> = None;
            match target {
                super::DocxHyperlinkTarget::External { url } => {
                    if !valid_external_url(url) {
                        return Err(AppError::invalid_argument_reason(
                            format!("不支持的链接协议：{url}"),
                            "unsupportedLinkScheme",
                        ));
                    }
                    let rid = ensure_hyperlink_rel(&mut next.rels, url)?;
                    new_rid = Some(rid);
                }
                super::DocxHyperlinkTarget::Anchor { bookmark } => {
                    if !parsed.bookmarks.iter().any(|b| &b.name == bookmark) {
                        return Err(AppError::invalid_argument_reason(
                            format!("书签不存在：{bookmark}"),
                            "bookmarkNotFound",
                        ));
                    }
                }
            }
            let open_tag = format!("<w:hyperlink{}>", link_attr_str(target, new_rid.as_deref()));
            let existing = detail
                .hyperlinks
                .iter()
                .find(|h| (h.char_start as usize) <= start && (h.char_end as usize) >= end)
                .cloned();
            if let Some(h) = existing {
                let mut edits: Vec<(usize, usize, Vec<u8>)> = Vec::new();
                edits.push((h.start, h.open_end, open_tag.into_bytes()));
                if let Some(new_text) = text {
                    let rpr = detail
                        .runs
                        .iter()
                        .find(|r| r.start >= h.open_end && r.end <= h.close_start && !r.text.is_empty())
                        .and_then(|r| r.rpr.map(|(s, e)| para[s..e].to_vec()))
                        .unwrap_or_default();
                    let run = build_run(b"<w:r>", &rpr, new_text);
                    edits.push((h.open_end, h.close_start, run));
                }
                let styled = apply_edits(para, edits);
                style_paragraph_hyperlinks(&styled)
            } else {
                if detail
                    .hyperlinks
                    .iter()
                    .any(|h| (h.char_start as usize) < end && (h.char_end as usize) > start)
                {
                    return Err(AppError::invalid_argument(
                        "选区与已有链接部分重叠，请完整选中链接或取消链接后再试",
                    ));
                }
                let overlaps: Vec<&super::parse::ParaRun> = detail
                    .runs
                    .iter()
                    .filter(|r| {
                        let len = r.text.chars().count();
                        len > 0
                    })
                    .collect();
                let mut offset = 0usize;
                let mut first_start: Option<usize> = None;
                let mut last_end: Option<usize> = None;
                let mut before_bytes: Vec<u8> = Vec::new();
                let mut mid_bytes: Vec<u8> = Vec::new();
                let mut after_bytes: Vec<u8> = Vec::new();
                let mut first_rpr: Option<Vec<u8>> = None;
                for run in overlaps {
                    let len = run.text.chars().count();
                    let rs = offset;
                    let re = offset + len;
                    offset = re;
                    if !(rs < end && re > start) {
                        continue;
                    }
                    if first_start.is_none() {
                        first_start = Some(run.start);
                    }
                    last_end = Some(run.end);
                    let lo = start.max(rs) - rs;
                    let hi = end.min(re) - rs;
                    let (before, rest) = split_run_offset(&run.text, lo);
                    let (mid, after) = split_run_offset(&rest, hi - lo);
                    let (orig_open, orig_rpr) = run_open_and_rpr(run, para);
                    if first_rpr.is_none() {
                        first_rpr = Some(orig_rpr.clone());
                    }
                    if !before.is_empty() {
                        before_bytes.extend_from_slice(&build_run(&orig_open, &orig_rpr, &before));
                    }
                    if let Some(new_text) = text {
                        if mid_bytes.is_empty() {
                            mid_bytes.extend_from_slice(&build_run(
                                b"<w:r>",
                                first_rpr.as_deref().unwrap_or(&[]),
                                new_text,
                            ));
                        }
                    } else if !mid.is_empty() {
                        mid_bytes.extend_from_slice(&build_run(b"<w:r>", &orig_rpr, &mid));
                    }
                    if !after.is_empty() {
                        after_bytes.extend_from_slice(&build_run(&orig_open, &orig_rpr, &after));
                    }
                }
                let (Some(fs), Some(le)) = (first_start, last_end) else {
                    return Err(AppError::invalid_argument("字符范围未命中任何文本 run"));
                };
                let mut replacement = Vec::new();
                replacement.extend_from_slice(&before_bytes);
                replacement.extend_from_slice(open_tag.as_bytes());
                replacement.extend_from_slice(&mid_bytes);
                replacement.extend_from_slice(b"</w:hyperlink>");
                replacement.extend_from_slice(&after_bytes);
                let styled = apply_edits(para, vec![(fs, le, replacement)]);
                style_paragraph_hyperlinks(&styled)
            }
        }
        DocxPatch::RemoveHyperlink {
            char_start,
            char_end,
            ..
        } => {
            let start = *char_start as usize;
            let end = *char_end as usize;
            if start >= end || end > total_chars {
                return Err(AppError::invalid_argument(format!(
                    "字符范围越界：{char_start}..{char_end}（段长 {total_chars}）"
                )));
            }
            let targets: Vec<_> = detail
                .hyperlinks
                .iter()
                .filter(|h| (h.char_start as usize) < end && (h.char_end as usize) > start)
                .cloned()
                .collect();
            if targets.is_empty() {
                return Err(AppError::invalid_argument("选区不在任何超链接内"));
            }
            let mut edits: Vec<(usize, usize, Vec<u8>)> = Vec::new();
            let mut removed_rids: Vec<String> = Vec::new();
            for h in &targets {
                if let Some(rid) = &h.rid {
                    removed_rids.push(rid.clone());
                }
                let inner = strip_hyperlink_style(&para[h.open_end..h.close_start]);
                edits.push((h.start, h.end, inner));
            }
            let out_para = apply_edits(para, edits);
            // 若某个关系不再被引用则移除。
            let mut out = state.xml.clone();
            splice_bytes(&mut out, span.start, span.end, &out_para);
            let xml_str = String::from_utf8_lossy(&out).into_owned();
            for rid in removed_rids {
                let still_ref = xml_str.contains(&format!("r:id=\"{rid}\""))
                    || xml_str.contains(&format!("r:id='{rid}'"));
                if !still_ref {
                    remove_rel_by_id(&mut next.rels, &rid);
                }
            }
            out_para
        }
        _ => unreachable!(),
    };
    let mut out_xml = state.xml.clone();
    splice_bytes(&mut out_xml, span.start, span.end, &new_para);
    next.xml = out_xml;
    let reparsed = parse_for_state(&next, styles, limits, track_revisions)?;
    if reparsed.blocks.len() != parsed.blocks.len() {
        return Err(AppError::docx_validation_failed("补丁后段落数量发生变化"));
    }
    Ok((next, vec![idx], Vec::new()))
}

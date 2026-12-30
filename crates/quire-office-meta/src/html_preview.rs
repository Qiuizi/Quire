//! HTML 安全预览净化器（v0.4.0 B2）。
//!
//! 复用 EPUB 净化规则：移除 script / iframe / object / embed / form / base / meta refresh、
//! `on*` 事件属性、`javascript:` 链接；把相对资源改写为 `quire-asset` 的
//! `/html/{docId}/{rev}/res/{rel}`；外链资源（http/https/协议相对）移除并计入 `blockedExternal`。

use std::collections::BTreeSet;

use quick_xml::events::{BytesStart, Event};

use crate::epub::{
    escape_attr, escape_text, is_blocked_tag, local_lower, looks_external_or_script, EPUB_CSP,
};
use crate::zip_util::{check_depth, text_content, xml_err, xml_reader};
use crate::OfficeLimits;
use quire_core::AppError;

/// 净化后的 HTML 预览结果。
#[derive(Debug, Clone, PartialEq)]
pub struct HtmlSanitizeResult {
    pub html: String,
    pub blocked_external: Vec<String>,
    pub stripped_scripts: usize,
    pub title: Option<String>,
}

/// HTML 预览里注入的 CSP meta。
pub fn csp_meta_tag() -> String {
    format!(
        "<meta http-equiv=\"Content-Security-Policy\" content=\"{}\">",
        EPUB_CSP.replace('"', "&quot;")
    )
}

/// `quire-asset` 资源 URL（与 `raw_doc_url` 保持同样的平台差异）。
pub fn html_resource_url(doc_id: u64, rev: u32, rel: &str) -> String {
    let encoded = rel
        .split('/')
        .map(percent_encode_segment)
        .collect::<Vec<_>>()
        .join("/");
    #[cfg(target_os = "windows")]
    {
        format!("http://quire-asset.localhost/html/{doc_id}/{rev}/res/{encoded}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("quire-asset://localhost/html/{doc_id}/{rev}/res/{encoded}")
    }
}

/// `quire-asset` 预览 URL。
pub fn html_preview_url(doc_id: u64, rev: u32) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://quire-asset.localhost/html/{doc_id}/{rev}/preview")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("quire-asset://localhost/html/{doc_id}/{rev}/preview")
    }
}

fn percent_encode_segment(seg: &str) -> String {
    let mut out = String::with_capacity(seg.len());
    for b in seg.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'!' | b'$'
            | b'&' | b'\'' | b'(' | b')' | b'*' | b'+' | b',' | b';' | b'=' | b':' | b'@' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

struct Ctx<'a> {
    doc_id: u64,
    rev: u32,
    blocked: &'a mut BTreeSet<String>,
    stripped_scripts: usize,
    /// 打印导出模式是否允许把相对路径改写为 quire-asset（HTML/EPUB 后端生成时允许，前端提交的 HTML 不允许）。
    rewrite_relative: bool,
}

fn normalize_quire_asset_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://quire-asset.localhost/")
        || lower.starts_with("https://quire-asset.localhost/")
    {
        return Some(trimmed.to_string());
    }
    if lower.starts_with("quire-asset://localhost/") {
        return Some(format!(
            "http://quire-asset.localhost/{}",
            &trimmed["quire-asset://localhost/".len()..]
        ));
    }
    if lower.starts_with("quire-asset:/") {
        let rest = trimmed["quire-asset:".len()..].trim_start_matches('/');
        return Some(format!("http://quire-asset.localhost/{rest}"));
    }
    None
}

impl Ctx<'_> {
    fn block(&mut self, raw: &str) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            self.blocked.insert(trimmed.to_string());
        }
    }
}

/// 把相对 URL 规范化为相对 HTML 所在目录的 POSIX 相对路径；越出根目录返回 None。
pub fn normalize_relative_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (path_part, suffix) = match trimmed.find(['?', '#']) {
        Some(idx) => (&trimmed[..idx], &trimmed[idx..]),
        None => (trimmed, ""),
    };
    if path_part.is_empty() {
        return None;
    }
    if path_part.starts_with('/') || path_part.starts_with('\\') || path_part.contains('\\') {
        return None;
    }
    if path_part.contains(':') {
        return None;
    }
    let mut stack: Vec<&str> = Vec::new();
    for seg in path_part.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                stack.pop()?;
            }
            other => stack.push(other),
        }
    }
    if stack.is_empty() {
        return None;
    }
    Some(format!("{}{}", stack.join("/"), suffix))
}

fn is_void_html_tag(local: &str) -> bool {
    matches!(
        local,
        "area" | "base" | "br" | "col" | "embed" | "hr" | "img" | "input" | "link" | "meta"
            | "param" | "source" | "track" | "wbr"
    )
}

fn is_external_url(value: &str) -> bool {
    let compact: String = value
        .chars()
        .filter(|c| !c.is_ascii_control() && !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    compact.starts_with("http://")
        || compact.starts_with("https://")
        || compact.starts_with("//")
        || compact.starts_with("ftp://")
        || compact.starts_with("file:")
        || compact.starts_with("javascript:")
        || compact.starts_with("vbscript:")
        || compact.starts_with("data:text/html")
        || compact.starts_with("data:application/xhtml")
}

/// 处理资源 URL：外链移除并记录，相对路径改写为 quire-asset，data: 位图保留。
fn rewrite_resource_url(ctx: &mut Ctx<'_>, raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower: String = trimmed
        .chars()
        .filter(|c| !c.is_ascii_control() && !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    if lower.starts_with("data:") {
        if looks_external_or_script(trimmed) {
            ctx.block(trimmed);
            return None;
        }
        return Some(trimmed.to_string());
    }
    if lower.starts_with('#') {
        return Some(trimmed.to_string());
    }
    if let Some(asset) = normalize_quire_asset_url(trimmed) {
        return Some(asset);
    }
    if is_external_url(trimmed) {
        ctx.block(trimmed);
        return None;
    }
    // 其它带协议的 URL 一律按外部资源处理
    if let Some(colon) = lower.find(':') {
        let before = &lower[..colon];
        if !before.is_empty()
            && before
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.')
            && !before.contains('/')
        {
            ctx.block(trimmed);
            return None;
        }
    }
    if !ctx.rewrite_relative {
        ctx.block(trimmed);
        return None;
    }
    let rel = normalize_relative_url(trimmed)?;
    Some(html_resource_url(ctx.doc_id, ctx.rev, &rel))
}

fn rewrite_css(ctx: &mut Ctx<'_>, css: &str) -> String {
    // 先去掉 @import 规则（与 EPUB 净化一致），再用统一规则处理 url(...)。
    let lower = css.to_ascii_lowercase();
    let bytes = css.as_bytes();
    let mut no_import = String::new();
    let mut i = 0usize;
    while i < bytes.len() {
        if lower[i..].starts_with("@import") {
            let mut j = i + 7;
            while j < bytes.len() && bytes[j] != b';' {
                j += 1;
            }
            if j < bytes.len() {
                j += 1;
            }
            i = j;
            continue;
        }
        let ch = css[i..].chars().next().unwrap();
        no_import.push(ch);
        i += ch.len_utf8();
    }
    let mut out = String::with_capacity(no_import.len());
    let mut rest = no_import.as_str();
    loop {
        let Some(pos) = rest.to_ascii_lowercase().find("url(") else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..pos]);
        let after = &rest[pos + 4..];
        let Some(end) = after.find(')') else {
            break;
        };
        let inner = after[..end].trim().trim_matches(['"', '\'']).trim();
        if inner.is_empty() {
            out.push_str("url(\"\")");
        } else if inner.to_ascii_lowercase().starts_with("data:") {
            if looks_external_or_script(inner) {
                ctx.block(inner);
                out.push_str("url(\"\")");
            } else {
                out.push_str(&rest[pos..pos + 4 + end + 1]);
            }
        } else if is_external_url(inner) {
            ctx.block(inner);
            out.push_str("url(\"\")");
        } else if let Some(rewritten) = rewrite_resource_url(ctx, inner) {
            out.push_str("url(\"");
            out.push_str(&rewritten.replace('"', "%22"));
            out.push_str("\")");
        } else {
            out.push_str("url(\"\")");
        }
        rest = &after[end + 1..];
    }
    out.replace("expression(", "(")
        .replace("EXPRESSION(", "(")
        .replace("JavaScript:", "")
        .replace("javascript:", "")
}
fn write_attr(out: &mut Vec<u8>, key: &[u8], value: &str) {
    out.push(b' ');
    out.extend_from_slice(key);
    out.extend_from_slice(b"=\"");
    out.extend_from_slice(&escape_attr(value.as_bytes()));
    out.push(b'"');
}

/// 写出净化后的开始标签；返回 false 表示整个标签应被丢弃。
fn write_sanitized_html_tag(
    out: &mut Vec<u8>,
    e: &BytesStart<'_>,
    tag: &str,
    self_closing: bool,
    ctx: &mut Ctx<'_>,
) -> bool {
    let mut attrs: Vec<(Vec<u8>, String)> = Vec::new();
    for a in e.attributes().flatten() {
        let key = a.key.as_ref().to_vec();
        let local = local_lower(&key);
        let decoded = match a.unescape_value() {
            Ok(v) => v.into_owned(),
            Err(_) => continue,
        };
        if local.starts_with("on") {
            ctx.stripped_scripts += 1;
            continue;
        }
        if matches!(
            local.as_str(),
            "srcdoc" | "formaction" | "action" | "integrity" | "crossorigin" | "ping"
        ) {
            continue;
        }
        match local.as_str() {
            "href" if tag == "a" => {
                let compact: String = decoded
                    .chars()
                    .filter(|c| !c.is_ascii_control() && !c.is_whitespace())
                    .collect::<String>()
                    .to_ascii_lowercase();
                if compact.starts_with("javascript:")
                    || compact.starts_with("vbscript:")
                    || compact.starts_with("data:text/html")
                {
                    ctx.stripped_scripts += 1;
                    continue;
                }
                attrs.push((key, decoded));
            }
            "href" | "src" | "poster" | "background" | "xlink:href" | "data" => {
                match rewrite_resource_url(ctx, &decoded) {
                    Some(v) => attrs.push((key, v)),
                    None => {
                        if tag == "link" {
                            return false;
                        }
                    }
                }
            }
            "srcset" => {
                let mut kept: Vec<String> = Vec::new();
                for part in decoded.split(',') {
                    let trimmed = part.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let mut pieces = trimmed.split_whitespace();
                    let url = pieces.next().unwrap_or("");
                    let rest: Vec<&str> = pieces.collect();
                    if let Some(rewritten) = rewrite_resource_url(ctx, url) {
                        if rest.is_empty() {
                            kept.push(rewritten);
                        } else {
                            kept.push(format!("{rewritten} {}", rest.join(" ")));
                        }
                    }
                }
                if !kept.is_empty() {
                    attrs.push((key, kept.join(", ")));
                }
            }
            "style" => {
                let rewritten = rewrite_css(ctx, &decoded);
                attrs.push((key, rewritten));
            }
            "http-equiv" => {
                if decoded.trim().eq_ignore_ascii_case("refresh") {
                    return false;
                }
                attrs.push((key, decoded));
            }
            _ => attrs.push((key, decoded)),
        }
    }
    out.push(b'<');
    out.extend_from_slice(e.name().as_ref());
    for (key, value) in attrs {
        write_attr(out, &key, &value);
    }
    if self_closing {
        out.extend_from_slice(b" />");
    } else {
        out.push(b'>');
    }
    true
}

/// 净化一段 HTML 文本（已解码为 UTF-8），相对资源按 HTML 所在目录解析。
pub fn sanitize_html_document(
    input: &str,
    limits: &OfficeLimits,
    doc_id: u64,
    rev: u32,
) -> Result<HtmlSanitizeResult, AppError> {
    sanitize_html_inner(input, limits, doc_id, rev, true)
}

/// 打印导出用净化：只允许 quire-asset 与 data: 资源。
/// `rewrite_relative = true` 用于后端生成的 HTML/EPUB（相对资源改写为 quire-asset）；
/// `false` 用于前端提交的 HTML（只保留已有的 quire-asset 与 data: 资源，其余相对路径移除并记入 blocked）。
pub fn sanitize_html_for_print(
    input: &str,
    limits: &OfficeLimits,
    doc_id: u64,
    rev: u32,
    rewrite_relative: bool,
) -> Result<HtmlSanitizeResult, AppError> {
    sanitize_html_inner(input, limits, doc_id, rev, rewrite_relative)
}

fn sanitize_html_inner(
    input: &str,
    limits: &OfficeLimits,
    doc_id: u64,
    rev: u32,
    rewrite_relative: bool,
) -> Result<HtmlSanitizeResult, AppError> {
    let mut reader = xml_reader(input.as_bytes());
    reader.config_mut().check_end_names = false;
    let mut buf = Vec::new();
    let mut out: Vec<u8> = Vec::with_capacity(input.len().min(16 * 1024 * 1024));
    out.extend_from_slice(b"<!DOCTYPE html>\n");
    let mut blocked = BTreeSet::new();
    let mut ctx = Ctx {
        doc_id,
        rev,
        blocked: &mut blocked,
        stripped_scripts: 0,
        rewrite_relative,
    };
    let mut depth = 0usize;
    let mut skip_depth: usize = 0;
    let mut style_depth = 0usize;
    let mut title_depth = 0usize;
    let mut title = String::new();
    let mut injected = false;
    let mut html_open_end: Option<usize> = None;
    let mut saw_root = false;
    let csp_meta = csp_meta_tag();

    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                if skip_depth > 0 {
                    skip_depth += 1;
                    continue;
                }
                let local = local_lower(e.name().as_ref());
                if is_blocked_tag(&local) {
                    if matches!(local.as_str(), "script" | "iframe" | "object" | "embed" | "applet") {
                        ctx.stripped_scripts += 1;
                    }
                    // HTML 空元素（embed/frame/base）没有结束标签，只丢弃自身，不能用 skip_depth。
                    if !matches!(local.as_str(), "embed" | "frame" | "base") {
                        skip_depth = 1;
                    }
                    continue;
                }
                if local == "meta" {
                    let refresh = e
                        .attributes()
                        .flatten()
                        .any(|a| {
                            a.key.local_name().as_ref() == b"http-equiv"
                                && a.unescape_value()
                                    .map(|v| v.trim().eq_ignore_ascii_case("refresh"))
                                    .unwrap_or(false)
                        });
                    if refresh {
                        continue;
                    }
                }
                if local == "style" {
                    style_depth += 1;
                }
                if local == "title" {
                    title_depth += 1;
                }
                if !write_sanitized_html_tag(&mut out, &e, &local, false, &mut ctx) {
                    if !is_void_html_tag(&local) {
                        skip_depth = 1;
                    }
                    continue;
                }
                saw_root = true;
                if local == "head" && !injected {
                    out.extend_from_slice(csp_meta.as_bytes());
                    injected = true;
                } else if local == "html" && html_open_end.is_none() {
                    html_open_end = Some(out.len());
                }
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                if skip_depth > 0 {
                    continue;
                }
                let local = local_lower(e.name().as_ref());
                if is_blocked_tag(&local) {
                    if matches!(local.as_str(), "script" | "iframe" | "object" | "embed" | "applet") {
                        ctx.stripped_scripts += 1;
                    }
                    continue;
                }
                if local == "meta" {
                    let refresh = e.attributes().flatten().any(|a| {
                        a.key.local_name().as_ref() == b"http-equiv"
                            && a.unescape_value()
                                .map(|v| v.trim().eq_ignore_ascii_case("refresh"))
                                .unwrap_or(false)
                    });
                    if refresh {
                        continue;
                    }
                }
                if !write_sanitized_html_tag(&mut out, &e, &local, true, &mut ctx) {
                    continue;
                }
                saw_root = true;
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                if skip_depth > 0 {
                    skip_depth -= 1;
                    continue;
                }
                let local = local_lower(e.name().as_ref());
                if local == "style" && style_depth > 0 {
                    style_depth -= 1;
                }
                if local == "title" && title_depth > 0 {
                    title_depth -= 1;
                }
                out.extend_from_slice(b"</");
                out.extend_from_slice(e.name().as_ref());
                out.push(b'>');
            }
            Event::Text(t) => {
                if skip_depth > 0 {
                    continue;
                }
                if style_depth > 0 {
                    let css = text_content(&t)?;
                    let clean = rewrite_css(&mut ctx, &css);
                    out.extend_from_slice(escape_text(&clean).as_bytes());
                } else {
                    if title_depth > 0 {
                        let text = text_content(&t)?;
                        if title.is_empty() || !text.trim().is_empty() {
                            title.push_str(&text);
                        }
                    }
                    out.extend_from_slice(t.into_inner().as_ref());
                }
            }
            Event::CData(c) => {
                if skip_depth > 0 {
                    continue;
                }
                if style_depth > 0 {
                    let css = String::from_utf8_lossy(c.as_ref());
                    let clean = rewrite_css(&mut ctx, &css);
                    out.extend_from_slice(escape_text(&clean).as_bytes());
                } else {
                    let text = String::from_utf8_lossy(c.as_ref());
                    out.extend_from_slice(escape_text(&text).as_bytes());
                }
            }
            Event::Decl(_) | Event::PI(_) | Event::DocType(_) | Event::Comment(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    if !saw_root {
        return Err(AppError::parse_failed("HTML 内容为空或无法解析"));
    }
    if !injected {
        let meta = csp_meta.as_bytes();
        match html_open_end {
            Some(pos) => {
                out.splice(pos..pos, meta.iter().copied());
            }
            None => {
                let prefix_len = b"<!DOCTYPE html>\n".len();
                out.splice(prefix_len..prefix_len, meta.iter().copied());
            }
        }
    }
    let title = {
        let t = title.trim().to_string();
        if t.is_empty() { None } else { Some(t) }
    };
    let stripped_scripts = ctx.stripped_scripts;
    let blocked_list: Vec<String> = std::mem::take(ctx.blocked).into_iter().collect();
    Ok(HtmlSanitizeResult {
        html: String::from_utf8_lossy(&out).into_owned(),
        blocked_external: blocked_list,
        stripped_scripts,
        title,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(html: &str) -> HtmlSanitizeResult {
        sanitize_html_document(html, &OfficeLimits::default(), 7, 2).unwrap()
    }

    #[test]
    fn strips_scripts_events_and_external_resources() {
        let html = r#"<!DOCTYPE html><html><head>
<title> 你好 页面 </title>
<meta http-equiv="refresh" content="0;url=http://evil.example">
<link rel="stylesheet" href="https://cdn.example/x.css">
<link rel="stylesheet" href="css/site.css">
<script>alert(1)</script>
</head><body onload="alert(2)">
<img src="img/a.png" onerror="x()">
<img src="https://cdn.example/a.png">
<img src="//cdn.example/b.png">
<img src="data:image/png;base64,AAAA">
<a href="https://example.com/page">out</a>
<a href="javascript:alert(3)">bad</a>
<div style="background:url('img/bg.png')">x</div>
<div style="background:url(https://cdn.example/bg.png)">y</div>
<style>@import url(http://x/a.css); p { background: url("pic.png"); } q { background:url(https://evil/x.png) }</style>
<iframe src="https://evil.example"></iframe>
</body></html>"#;
        let r = run(html);
        assert_eq!(r.title.as_deref(), Some("你好 页面"));
        assert!(!r.html.contains("<script"));
        assert!(!r.html.contains("alert(1)"));
        assert!(!r.html.contains("onload"));
        assert!(!r.html.contains("onerror"));
        assert!(!r.html.contains("https://cdn.example/a.png"));
        assert!(!r.html.contains("//cdn.example"));
        assert!(!r.html.contains("refresh"));
        assert!(!r.html.contains("<iframe"));
        assert!(!r.html.contains("javascript:"));
        assert!(r.html.contains("Content-Security-Policy"));
        assert!(r.html.contains("script-src &#39;none&#39;") || r.html.contains("script-src 'none'"));
        assert!(r.html.contains("http://quire-asset.localhost/html/7/2/res/css/site.css"));
        assert!(r.html.contains("http://quire-asset.localhost/html/7/2/res/img/a.png"));
        assert!(r.html.contains("http://quire-asset.localhost/html/7/2/res/img/bg.png"));
        assert!(r.html.contains("http://quire-asset.localhost/html/7/2/res/pic.png"));
        assert!(r.html.contains("data:image/png;base64,AAAA"));
        assert!(r.html.contains("href=\"https://example.com/page\""));
        assert!(r.blocked_external.contains(&"https://cdn.example/x.css".to_string()));
        assert!(r.blocked_external.contains(&"https://cdn.example/a.png".to_string()));
        assert!(r.blocked_external.contains(&"//cdn.example/b.png".to_string()));
        assert!(r.blocked_external.contains(&"https://cdn.example/bg.png".to_string()));
        // script + onload + onerror + javascript: 链接
        assert!(r.stripped_scripts >= 3);
    }

    #[test]
    fn injects_csp_when_no_head_and_handles_fragment_case() {
        let r = run("<html><body onmouseover=x><p>hi</p></body></html>");
        assert!(r.html.contains("Content-Security-Policy"));
        assert!(r.html.contains("http-equiv=\"Content-Security-Policy\""));
        assert!(!r.html.contains("onmouseover"));
        assert!(r.html.contains("<p>hi</p>"));
    }

    #[test]
    fn relative_url_normalization_rejects_escape() {
        assert_eq!(normalize_relative_url("./a/b.png"), Some("a/b.png".into()));
        assert_eq!(normalize_relative_url("a/../b.png"), Some("b.png".into()));
        assert_eq!(normalize_relative_url("../outside.png"), None);
        assert_eq!(normalize_relative_url("/abs.png"), None);
        assert_eq!(normalize_relative_url("C:/x.png"), None);
        assert_eq!(normalize_relative_url("a\\b.png"), None);
        assert_eq!(normalize_relative_url("a/b.png?v=1#f"), Some("a/b.png?v=1#f".into()));
    }
}
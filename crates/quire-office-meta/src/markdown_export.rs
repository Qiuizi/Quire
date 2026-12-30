//! V040-B13：正文导出 Markdown 的格式转换（DOCX / HTML / EPUB / XLSX / CSV / PPTX）。
//! 不引入 html2md，HTML → Markdown 自研，基于 quick-xml。

use std::collections::HashMap;
use std::io::Cursor;
use std::path::Path;

use calamine::{open_workbook_auto_from_rs, Data, Reader};
use quire_core::AppError;
use quick_xml::events::Event;

use crate::epub::{parse_epub, read_epub_resource, resolve_epub_rel, sanitize_epub_xhtml};
use crate::html_preview::sanitize_html_document;
use crate::limits::OfficeLimits;
use crate::zip_util::{attr_val_ci_ok, check_depth, open_zip, read_entry, text_content, xml_err, xml_reader};

#[derive(Debug, Clone, PartialEq)]
pub struct MdImage {
    pub name: String,
    pub mime: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct MarkdownConversion {
    pub markdown: String,
    pub images: Vec<MdImage>,
    pub warnings: Vec<String>,
}

impl MarkdownConversion {
    fn new() -> Self {
        Self::default()
    }

    fn warn(&mut self, w: &str) {
        if !self.warnings.iter().any(|x| x == w) {
            self.warnings.push(w.to_string());
        }
    }

    pub fn add_image(&mut self, alt: &str, bytes: Vec<u8>, ext_hint: &str) -> Option<String> {
        let ext = normalize_image_ext(ext_hint)?;
        let mime = match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "bmp" => "image/bmp",
            "svg" => "image/svg+xml",
            _ => "application/octet-stream",
        };
        let idx = self.images.len();
        let name = format!("image{}.{}", idx + 1, ext);
        self.images.push(MdImage {
            name,
            mime: mime.to_string(),
            bytes,
        });
        Some(format!("![{}](quire-image-export:{})", escape_alt(alt), idx))
    }
}

fn normalize_image_ext(ext: &str) -> Option<String> {
    let e = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    match e.as_str() {
        "png" | "gif" | "webp" | "bmp" | "svg" => Some(e),
        "jpg" | "jpeg" => Some("jpg".to_string()),
        _ => None,
    }
}

fn escape_alt(alt: &str) -> String {
    alt.replace('[', "\\[").replace(']', "\\]")
}

pub fn base64_encode(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    let mut i = 0;
    while i < data.len() {
        let a = data[i] as u32;
        let b = if i + 1 < data.len() { data[i + 1] as u32 } else { 0 };
        let c = if i + 2 < data.len() { data[i + 2] as u32 } else { 0 };
        let n = (a << 16) | (b << 8) | c;
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if i + 1 < data.len() { T[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if i + 2 < data.len() { T[(n & 63) as usize] as char } else { '=' });
        i += 3;
    }
    out
}

fn b64_val(c: u8) -> Option<u8> {
    match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    }
}

pub fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let mut vals = Vec::new();
    for c in s.bytes() {
        if c == b'=' {
            break;
        }
        if c.is_ascii_whitespace() {
            continue;
        }
        vals.push(b64_val(c)?);
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i + 3 < vals.len() {
        let n = ((vals[i] as u32) << 18) | ((vals[i + 1] as u32) << 12) | ((vals[i + 2] as u32) << 6) | vals[i + 3] as u32;
        out.push((n >> 16) as u8);
        out.push((n >> 8) as u8);
        out.push(n as u8);
        i += 4;
    }
    let rem = vals.len() - i;
    if rem == 1 {
        return None;
    }
    if rem == 2 {
        let n = ((vals[i] as u32) << 18) | ((vals[i + 1] as u32) << 12);
        out.push((n >> 16) as u8);
    } else if rem == 3 {
        let n = ((vals[i] as u32) << 18) | ((vals[i + 1] as u32) << 12) | ((vals[i + 2] as u32) << 6);
        out.push((n >> 16) as u8);
        out.push((n >> 8) as u8);
    }
    Some(out)
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hexv(b[i + 1]), hexv(b[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hexv(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

fn data_image(src: &str) -> Option<(Vec<u8>, String)> {
    let rest = src.strip_prefix("data:")?;
    let (meta, payload) = rest.split_once(',')?;
    let mime = meta.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    let ext = match mime.as_str() {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/svg+xml" => "svg",
        _ => return None,
    };
    if meta.to_ascii_lowercase().contains(";base64") {
        Some((base64_decode(payload)?, ext.to_string()))
    } else {
        None
    }
}

/* ============================ HTML 树解析与渲染 ============================ */

#[derive(Debug, Clone)]
enum Node {
    Text(String),
    Elem {
        tag: String,
        attrs: HashMap<String, String>,
        children: Vec<Node>,
    },
}

fn is_void_html(tag: &str) -> bool {
    matches!(
        tag,
        "area" | "base" | "br" | "col" | "embed" | "hr" | "img" | "input" | "link" | "meta" | "param" | "source" | "track" | "wbr"
    )
}

fn attr_of(e: &quick_xml::events::BytesStart<'_>, name: &str) -> Option<String> {
    for a in e.attributes().flatten() {
        if a.key.local_name().as_ref() == name.as_bytes() {
            return a.unescape_value().ok().map(|v| v.into_owned());
        }
    }
    None
}

struct TreeBuilder {
    root: Vec<Node>,
    stack: Vec<(String, HashMap<String, String>, Vec<Node>)>,
}

impl TreeBuilder {
    fn new() -> Self {
        Self {
            root: Vec::new(),
            stack: Vec::new(),
        }
    }

    fn push_node(&mut self, node: Node) {
        if let Some((_, _, children)) = self.stack.last_mut() {
            children.push(node);
        } else {
            self.root.push(node);
        }
    }

    fn finish(mut self) -> Vec<Node> {
        while let Some((tag, attrs, children)) = self.stack.pop() {
            self.push_node(Node::Elem { tag, attrs, children });
        }
        self.root
    }
}

fn parse_html_tree(input: &str) -> Result<Vec<Node>, AppError> {
    let mut reader = xml_reader(input.as_bytes());
    reader.config_mut().check_end_names = false;
    let mut buf = Vec::new();
    let mut b = TreeBuilder::new();
    let mut depth = 0usize;
    let limits = OfficeLimits::default();
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, &limits)?;
                let tag = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                let attrs: HashMap<String, String> = e
                    .attributes()
                    .flatten()
                    .filter_map(|a| {
                        let k = String::from_utf8_lossy(a.key.local_name().as_ref()).to_ascii_lowercase();
                        a.unescape_value().ok().map(|v| (k, v.into_owned()))
                    })
                    .collect();
                if is_void_html(&tag) {
                    b.push_node(Node::Elem { tag, attrs, children: Vec::new() });
                } else {
                    b.stack.push((tag, attrs, Vec::new()));
                }
            }
            Event::Empty(e) => {
                let tag = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                let attrs: HashMap<String, String> = e
                    .attributes()
                    .flatten()
                    .filter_map(|a| {
                        let k = String::from_utf8_lossy(a.key.local_name().as_ref()).to_ascii_lowercase();
                        a.unescape_value().ok().map(|v| (k, v.into_owned()))
                    })
                    .collect();
                b.push_node(Node::Elem { tag, attrs, children: Vec::new() });
            }
            Event::End(e) => {
                let tag = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                if let Some(pos) = b.stack.iter().rposition(|(t, _, _)| *t == tag) {
                    while b.stack.len() > pos {
                        let (t, a, c) = b.stack.pop().unwrap();
                        b.push_node(Node::Elem { tag: t, attrs: a, children: c });
                    }
                }
            }
            Event::Text(e) => {
                let t = text_content(&e)?;
                if !t.is_empty() {
                    b.push_node(Node::Text(t));
                }
            }
            Event::CData(e) => {
                let t = String::from_utf8_lossy(e.as_ref()).into_owned();
                if !t.is_empty() {
                    b.push_node(Node::Text(t));
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    Ok(b.finish())
}

fn collapse_ws(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for ch in s.chars() {
        if ch.is_whitespace() {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            out.push(ch);
            in_ws = false;
        }
    }
    out
}

fn raw_text(nodes: &[Node]) -> String {
    let mut s = String::new();
    for n in nodes {
        match n {
            Node::Text(t) => s.push_str(t),
            Node::Elem { tag, children, .. } => {
                if tag == "br" {
                    s.push('\n');
                } else {
                    s.push_str(&raw_text(children));
                }
            }
        }
    }
    s
}

struct HtmlRenderer<'a> {
    conv: &'a mut MarkdownConversion,
    loader: &'a dyn Fn(&str) -> Option<(Vec<u8>, String)>,
}

impl<'a> HtmlRenderer<'a> {
    fn img_token(&mut self, attrs: &HashMap<String, String>) -> String {
        let alt = attrs.get("alt").map(|s| s.as_str()).unwrap_or("");
        let Some(src) = attrs.get("src").or_else(|| attrs.get("href")) else {
            return if alt.is_empty() { String::new() } else { alt.to_string() };
        };
        if let Some((bytes, ext)) = data_image(src) {
            if let Some(tok) = self.conv.add_image(alt, bytes, &ext) {
                return tok;
            }
            return String::new();
        }
        match (self.loader)(src) {
            Some((bytes, ext)) => self
                .conv
                .add_image(alt, bytes, &ext)
                .unwrap_or_else(|| {
                    self.conv.warn("unsupportedImageFormat");
                    String::new()
                }),
            None => {
                self.conv.warn("unsupportedImageFormat");
                if alt.is_empty() {
                    String::new()
                } else {
                    alt.to_string()
                }
            }
        }
    }

    fn render_inline_node(&mut self, node: &Node) -> String {
        match node {
            Node::Text(t) => collapse_ws(t),
            Node::Elem { tag, attrs, children } => match tag.as_str() {
                "strong" | "b" => {
                    let inner = self.render_inline_children(children);
                    let t = inner.trim();
                    if t.is_empty() { String::new() } else { format!("**{t}**") }
                }
                "em" | "i" => {
                    let inner = self.render_inline_children(children);
                    let t = inner.trim();
                    if t.is_empty() { String::new() } else { format!("*{t}*") }
                }
                "del" | "s" | "strike" => {
                    let inner = self.render_inline_children(children);
                    let t = inner.trim();
                    if t.is_empty() { String::new() } else { format!("~~{t}~~") }
                }
                "code" => {
                    let raw = raw_text(children);
                    if raw.is_empty() { String::new() } else { format!("`{raw}`") }
                }
                "a" => {
                    let inner = self.render_inline_children(children);
                    let t = inner.trim();
                    let label = if t.is_empty() { attrs.get("href").cloned().unwrap_or_default() } else { t.to_string() };
                    match attrs.get("href") {
                        Some(href) if !href.trim().is_empty() && !href.trim().to_ascii_lowercase().starts_with("javascript:") => {
                            format!("[{label}]({})", href.trim())
                        }
                        _ => label,
                    }
                }
                "img" | "image" => self.img_token(attrs),
                "br" => "  \n".to_string(),
                _ => self.render_inline_children(children),
            },
        }
    }

    fn render_inline_children(&mut self, nodes: &[Node]) -> String {
        let mut s = String::new();
        for n in nodes {
            s.push_str(&self.render_inline_node(n));
        }
        s
    }

    fn render_block(&mut self, nodes: &[Node]) -> String {
        let mut blocks: Vec<String> = Vec::new();
        let mut inline = String::new();
        let flush = |blocks: &mut Vec<String>, inline: &mut String| {
            let t = inline.trim();
            if !t.is_empty() {
                blocks.push(t.to_string());
            }
            inline.clear();
        };
        for n in nodes {
            match n {
                Node::Text(t) => inline.push_str(&collapse_ws(t)),
                Node::Elem { tag, .. } if !is_inline_tag(tag) => {
                    flush(&mut blocks, &mut inline);
                    let rendered = self.render_block_node(n);
                    if !rendered.trim().is_empty() {
                        blocks.push(rendered.trim().to_string());
                    }
                }
                _ => inline.push_str(&self.render_inline_node(n)),
            }
        }
        flush(&mut blocks, &mut inline);
        blocks.join("\n\n")
    }

    fn render_block_node(&mut self, node: &Node) -> String {
        let Node::Elem { tag, attrs: _, children } = node else {
            return self.render_inline_node(node);
        };
        match tag.as_str() {
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let level = tag[1..].parse::<usize>().unwrap_or(1).clamp(1, 6);
                let text = self.render_inline_children(children);
                format!("{} {}", "#".repeat(level), text.trim())
            }
            "p" => self.render_inline_children(children).trim().to_string(),
            "pre" => {
                let raw = raw_text(children).replace("\r\n", "\n");
                let mut lang = String::new();
                for c in children {
                    if let Node::Elem { tag: t, attrs: a, .. } = c {
                        if t == "code" {
                            if let Some(cls) = a.get("class") {
                                for part in cls.split_whitespace() {
                                    if let Some(l) = part.strip_prefix("language-") {
                                        lang = l.to_string();
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
                let raw = raw.trim_end_matches('\n');
                if raw.is_empty() {
                    String::new()
                } else {
                    format!("```{lang}\n{raw}\n```")
                }
            }
            "blockquote" => {
                let inner = self.render_block(children);
                inner
                    .lines()
                    .map(|l| if l.is_empty() { ">".to_string() } else { format!("> {l}") })
                    .collect::<Vec<_>>()
                    .join("\n")
            }
            "ul" => self.render_list(children, false, 0),
            "ol" => self.render_list(children, true, 0),
            "table" => self.render_table(children),
            "hr" => "---".to_string(),
            "script" | "style" | "head" | "title" | "meta" | "link" => String::new(),
            _ => self.render_block(children),
        }
    }

    fn render_list(&mut self, nodes: &[Node], ordered: bool, depth: usize) -> String {
        let mut lines: Vec<String> = Vec::new();
        let mut counter = 0usize;
        let indent = "  ".repeat(depth);
        for n in nodes {
            let Node::Elem { tag, children, .. } = n else { continue };
            if tag != "li" {
                continue;
            }
            counter += 1;
            let marker = if ordered { format!("{counter}. ") } else { "- ".to_string() };
            let mut inline = String::new();
            let mut nested: Vec<String> = Vec::new();
            for c in children {
                match c {
                    Node::Elem { tag: t, .. } if t == "ul" || t == "ol" => {
                        nested.push(self.render_block_node(c));
                    }
                    _ => inline.push_str(&self.render_inline_node(c)),
                }
            }
            let first = inline.trim();
            if first.is_empty() {
                lines.push(format!("{indent}{marker}"));
            } else {
                lines.push(format!("{indent}{marker}{first}"));
            }
            for nl in nested {
                for l in nl.lines() {
                    lines.push(format!("{indent}  {l}"));
                }
            }
        }
        lines.join("\n")
    }

    fn collect_table_rows<'b>(&mut self, nodes: &'b [Node], rows: &mut Vec<Vec<String>>) {
        for n in nodes {
            let Node::Elem { tag, children, .. } = n else { continue };
            match tag.as_str() {
                "tr" => {
                    let mut row = Vec::new();
                    for c in children {
                        if let Node::Elem { tag: ct, children: cc, .. } = c {
                            if ct == "td" || ct == "th" {
                                let mut p = self.render_inline_children(cc);
                                p = p.replace('|', "\\|").replace('\n', "<br>");
                                row.push(p.trim().to_string());
                            }
                        }
                    }
                    if !row.is_empty() {
                        rows.push(row);
                    }
                }
                "thead" | "tbody" | "tfoot" => self.collect_table_rows(children, rows),
                _ => {}
            }
        }
    }

    fn render_table(&mut self, children: &[Node]) -> String {
        let mut rows = Vec::new();
        self.collect_table_rows(children, &mut rows);
        if rows.is_empty() {
            return String::new();
        }
        let cols = rows.iter().map(|r| r.len()).max().unwrap_or(0);
        let mut out = String::new();
        for (i, row) in rows.iter().enumerate() {
            let mut cells = row.clone();
            while cells.len() < cols {
                cells.push(String::new());
            }
            out.push_str(&format!("| {} |\n", cells.join(" | ")));
            if i == 0 {
                out.push_str(&format!("| {} |\n", vec!["---"; cols].join(" | ")));
            }
        }
        out.trim_end().to_string()
    }
}

fn is_inline_tag(tag: &str) -> bool {
    matches!(
        tag,
        "a" | "b" | "strong" | "i" | "em" | "del" | "s" | "strike" | "code" | "span" | "u" | "sub" | "sup" | "br" | "img" | "image" | "svg" | "small" | "mark" | "abbr" | "label"
    )
}

fn render_html_document(
    tree: &[Node],
    conv: &mut MarkdownConversion,
    loader: &dyn Fn(&str) -> Option<(Vec<u8>, String)>,
) {
    let mut r = HtmlRenderer { conv, loader };
    let body = r.render_block(tree);
    r.conv.markdown = body;
}

/* ============================ HTML 入口 ============================ */

pub fn convert_html(
    bytes: &[u8],
    limits: &OfficeLimits,
    source_path: &Path,
    doc_id: u64,
    rev: u32,
) -> Result<MarkdownConversion, AppError> {
    let decoded = quire_core::decode_text(bytes);
    let sanitized = sanitize_html_document(&decoded.text, limits, doc_id, rev)?;
    let tree = parse_html_tree(&sanitized.html)?;
    let base_dir = source_path.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let loader = |src: &str| -> Option<(Vec<u8>, String)> {
        let s = src.trim();
        let rel = if let Some(pos) = s.find("/res/") {
            let after = &s[pos + 5..];
            let after = after.split(['?', '#']).next().unwrap_or(after);
            percent_decode(after)
        } else {
            return None;
        };
        if rel.contains("..") || rel.starts_with('/') || rel.starts_with('\\') {
            return None;
        }
        let path = base_dir.join(&rel);
        let bytes = std::fs::read(&path).ok()?;
        let ext = path.extension()?.to_string_lossy().to_ascii_lowercase();
        Some((bytes, ext))
    };
    let mut conv = MarkdownConversion::new();
    render_html_document(&tree, &mut conv, &loader);
    Ok(conv)
}

/* ============================ EPUB 入口 ============================ */

fn is_html_href(href: &str) -> bool {
    let h = href.to_ascii_lowercase();
    h.ends_with(".xhtml") || h.ends_with(".html") || h.ends_with(".htm") || h.ends_with(".xml")
}

pub fn convert_epub(bytes: &[u8], limits: &OfficeLimits) -> Result<MarkdownConversion, AppError> {
    let book = parse_epub(bytes, limits)?;
    let mut conv = MarkdownConversion::new();
    let spine = book.spine.clone();
    let mut chapters: Vec<String> = Vec::new();
    for entry in &spine {
        let href = entry.href.clone();
        if !is_html_href(&href) {
            continue;
        }
        let Some(raw) = read_epub_resource(bytes, &book, &href, limits)? else {
            continue;
        };
        let sanitized = sanitize_epub_xhtml(&raw, limits)?;
        let text = String::from_utf8_lossy(&sanitized).into_owned();
        let tree = parse_html_tree(&text)?;
        let chapter_dir = href.rsplit_once('/').map(|(d, _)| d.to_string()).unwrap_or_default();
        let loader = |src: &str| -> Option<(Vec<u8>, String)> {
            let clean = src.split(['?', '#']).next().unwrap_or(src);
            let rel = resolve_epub_rel(&chapter_dir, clean)?;
            let data = read_epub_resource(bytes, &book, &rel, limits).ok()??;
            let ext = rel.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
            Some((data, ext))
        };
        let mut chapter = MarkdownConversion::new();
        {
            let mut r = HtmlRenderer {
                conv: &mut chapter,
                loader: &loader,
            };
            chapter.markdown = r.render_block(&tree);
        }
        // 图片 token 重新编号并入总集合
        let mut body = chapter.markdown;
        for (i, img) in chapter.images.into_iter().enumerate() {
            let new_idx = conv.images.len();
            let old = format!("quire-image-export:{i}");
            let new = format!("quire-image-export:{new_idx}");
            body = body.replace(&old, &new);
            conv.images.push(img);
        }
        for w in chapter.warnings {
            conv.warn(&w);
        }
        if !body.trim().is_empty() {
            chapters.push(body.trim().to_string());
        }
    }
    conv.markdown = chapters.join("\n\n---\n\n");
    Ok(conv)
}

/* ============================ XLSX 入口 ============================ */

fn cell_display(d: &Data) -> String {
    match d {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                let s = format!("{f}");
                s
            }
        }
        Data::Int(i) => i.to_string(),
        Data::Bool(b) => if *b { "TRUE".to_string() } else { "FALSE".to_string() },
        Data::DateTime(dt) => dt.to_string(),
        Data::DateTimeIso(s) => s.clone(),
        Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("{e:?}"),
    }
}

pub fn convert_xlsx(bytes: &[u8]) -> Result<MarkdownConversion, AppError> {
    let mut wb = open_workbook_auto_from_rs(Cursor::new(bytes.to_vec()))
        .map_err(|e| AppError::parse_failed(format!("XLSX 解析失败：{e}")))?;
    let names: Vec<String> = wb.sheet_names().to_vec();
    let mut conv = MarkdownConversion::new();
    let mut sections: Vec<String> = Vec::new();
    for name in names {
        let range = wb
            .worksheet_range(&name)
            .map_err(|e| AppError::parse_failed(format!("读取工作表失败：{e}")))?;
        let mut rows: Vec<Vec<String>> = Vec::new();
        for row in range.rows() {
            let cells: Vec<String> = row.iter().map(cell_display).collect();
            rows.push(cells);
        }
        // 去掉末尾全空行与列
        while rows.last().map(|r| r.iter().all(|c| c.is_empty())).unwrap_or(false) {
            rows.pop();
        }
        let mut max_col = rows.iter().map(|r| r.len()).max().unwrap_or(0);
        while max_col > 0
            && rows
                .iter()
                .all(|r| r.get(max_col - 1).map(|c| c.is_empty()).unwrap_or(true))
        {
            max_col -= 1;
        }
        let mut md = format!("## {}\n\n", name.trim());
        if rows.is_empty() || max_col == 0 {
            md.push_str("（空表）");
            sections.push(md);
            continue;
        }
        for (i, row) in rows.iter().enumerate() {
            let mut cells: Vec<String> = (0..max_col)
                .map(|c| {
                    row.get(c)
                        .cloned()
                        .unwrap_or_default()
                        .replace('|', "\\|")
                        .replace('\n', "<br>")
                })
                .collect();
            if cells.iter().all(|c| c.is_empty()) {
                cells = vec![String::new(); max_col];
            }
            md.push_str(&format!("| {} |\n", cells.join(" | ")));
            if i == 0 {
                md.push_str(&format!("| {} |\n", vec!["---"; max_col].join(" | ")));
            }
        }
        sections.push(md.trim_end().to_string());
    }
    conv.markdown = sections.join("\n\n");
    Ok(conv)
}

/* ============================ CSV / TSV 入口 ============================ */

fn parse_csv_rows(text: &str, delimiter: u8) -> Vec<Vec<String>> {
    let bytes = text.as_bytes();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell = Vec::new();
    let mut in_quotes = false;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if in_quotes {
            if b == b'"' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    cell.push(b'"');
                    i += 2;
                    continue;
                }
                in_quotes = false;
            } else {
                cell.push(b);
            }
        } else if b == b'"' && cell.is_empty() {
            in_quotes = true;
        } else if b == delimiter {
            row.push(String::from_utf8_lossy(&cell).into_owned());
            cell.clear();
        } else if b == b'\n' || b == b'\r' {
            if b == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                i += 1;
            }
            row.push(String::from_utf8_lossy(&cell).into_owned());
            cell.clear();
            if !(row.len() == 1 && row[0].is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else {
            cell.push(b);
        }
        i += 1;
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(String::from_utf8_lossy(&cell).into_owned());
        if !(row.len() == 1 && row[0].is_empty()) {
            rows.push(row);
        }
    }
    rows
}

pub fn convert_csv(bytes: &[u8], delimiter: u8) -> Result<MarkdownConversion, AppError> {
    let decoded = quire_core::decode_text(bytes);
    let text = decoded.text.strip_prefix('\u{feff}').unwrap_or(&decoded.text);
    let rows = parse_csv_rows(text, delimiter);
    let mut conv = MarkdownConversion::new();
    if rows.is_empty() {
        return Ok(conv);
    }
    let cols = rows.iter().map(|r| r.len()).max().unwrap_or(0);
    let mut out = String::new();
    for (i, row) in rows.iter().enumerate() {
        let mut cells: Vec<String> = (0..cols)
            .map(|c| {
                row.get(c)
                    .cloned()
                    .unwrap_or_default()
                    .replace('|', "\\|")
                    .replace('\n', "<br>")
            })
            .collect();
        if cells.len() < cols {
            cells.resize(cols, String::new());
        }
        out.push_str(&format!("| {} |\n", cells.join(" | ")));
        if i == 0 {
            out.push_str(&format!("| {} |\n", vec!["---"; cols].join(" | ")));
        }
    }
    conv.markdown = out.trim_end().to_string();
    Ok(conv)
}

/* ============================ PPTX 入口 ============================ */

pub fn convert_pptx(bytes: &[u8], limits: &OfficeLimits) -> Result<MarkdownConversion, AppError> {
    let ex = crate::extract_pptx(bytes, limits)?;
    let mut conv = MarkdownConversion::new();
    if ex.truncated {
        conv.warn("truncated");
    }
    let mut sections: Vec<String> = Vec::new();
    for slide in &ex.slides {
        let mut s = format!("## 幻灯片 {}", slide.index);
        let bodies: Vec<&str> = ex
            .units
            .iter()
            .filter(|u| u.unit_index + 1 == slide.index)
            .map(|u| u.body.trim())
            .filter(|b| !b.is_empty())
            .collect();
        if !bodies.is_empty() {
            s.push_str("\n\n");
            s.push_str(&bodies.join("\n\n"));
        } else if !slide.title.trim().is_empty() {
            s.push_str("\n\n");
            s.push_str(slide.title.trim());
        }
        sections.push(s);
    }
    conv.markdown = sections.join("\n\n");
    Ok(conv)
}

/* ============================ DOCX 入口 ============================ */

#[derive(Default, Clone)]
struct StyleRec {
    name: String,
    based_on: Option<String>,
    outline_lvl: Option<u8>,
}

#[derive(Default)]
struct ParaState {
    style: Option<String>,
    direct_outline: Option<u8>,
    num_id: Option<String>,
    ilvl: u8,
    text: String,
}

struct RunFmt {
    bold: bool,
    italic: bool,
    strike: bool,
    text: String,
}

impl Default for RunFmt {
    fn default() -> Self {
        Self {
            bold: false,
            italic: false,
            strike: false,
            text: String::new(),
        }
    }
}

fn format_run(run: &RunFmt) -> String {
    let mut t = run.text.clone();
    if t.is_empty() {
        return t;
    }
    // 避免把纯空白包进强调标记
    let lead_ws: String = t.chars().take_while(|c| c.is_whitespace()).collect();
    let trail_ws: String = t.chars().rev().take_while(|c| c.is_whitespace()).collect();
    let core_len = t.len().saturating_sub(lead_ws.len() + trail_ws.len());
    if core_len == 0 {
        return t;
    }
    let core = &t[lead_ws.len()..lead_ws.len() + core_len];
    let mut s = core.to_string();
    if run.strike {
        s = format!("~~{s}~~");
    }
    if run.bold && run.italic {
        s = format!("***{s}***");
    } else if run.bold {
        s = format!("**{s}**");
    } else if run.italic {
        s = format!("*{s}*");
    }
    t = format!("{lead_ws}{s}{trail_ws}");
    t
}

fn parse_styles(xml: &[u8]) -> HashMap<String, StyleRec> {
    let mut out: HashMap<String, StyleRec> = HashMap::new();
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut cur_id: Option<String> = None;
    let mut cur = StyleRec::default();
    let mut in_ppr = false;
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                match local.as_str() {
                    "style" => {
                        cur_id = attr_of(&e, "styleId");
                        cur = StyleRec::default();
                    }
                    "name" if cur_id.is_some() => {
                        cur.name = attr_val_ci_ok(&e, b"val").unwrap_or_default();
                    }
                    "basedon" if cur_id.is_some() => {
                        cur.based_on = attr_val_ci_ok(&e, b"val");
                    }
                    "ppr" => in_ppr = true,
                    "outlinelvl" if cur_id.is_some() => {
                        cur.outline_lvl = attr_val_ci_ok(&e, b"val").and_then(|v| v.parse::<u8>().ok());
                    }
                    _ => {}
                }
            }
            Ok(Event::End(e)) => {
                let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                if local == "style" {
                    if let Some(id) = cur_id.take() {
                        out.insert(id, std::mem::take(&mut cur));
                    }
                    in_ppr = false;
                } else if local == "ppr" {
                    in_ppr = false;
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    let _ = in_ppr;
    out
}

fn heading_level_of(style_id: &str, styles: &HashMap<String, StyleRec>) -> Option<u8> {
    let mut cur = Some(style_id.to_string());
    for _ in 0..6 {
        let Some(id) = cur else { break };
        let Some(rec) = styles.get(&id) else {
            let lower = id.to_ascii_lowercase();
            return parse_heading_name(&lower);
        };
        if let Some(l) = parse_heading_name(&rec.name.to_ascii_lowercase()) {
            return Some(l);
        }
        let lower_id = id.to_ascii_lowercase();
        if let Some(l) = parse_heading_name(&lower_id) {
            return Some(l);
        }
        if let Some(o) = rec.outline_lvl {
            return Some((o + 1).clamp(1, 6));
        }
        cur = rec.based_on.clone();
    }
    None
}

fn parse_heading_name(s: &str) -> Option<u8> {
    let t = s.trim();
    for prefix in ["heading", "heading ", "标题", "标题 "] {
        if let Some(rest) = t.strip_prefix(prefix) {
            let digits: String = rest.chars().filter(|c| c.is_ascii_digit()).collect();
            if let Ok(n) = digits.parse::<u8>() {
                if (1..=6).contains(&n) {
                    return Some(n);
                }
            }
        }
    }
    None
}

fn parse_docx_rels(xml: &[u8]) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                let local = e.name().local_name();
                if local.as_ref() == b"Relationship" {
                    if let (Some(id), Some(target)) = (attr_of(&e, "Id"), attr_of(&e, "Target")) {
                        map.insert(id, target);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    map
}

fn parse_numbering(xml: &[u8]) -> HashMap<(String, u8), bool> {
    let mut abs_formats: HashMap<String, HashMap<u8, String>> = HashMap::new();
    let mut num_to_abs: HashMap<String, String> = HashMap::new();
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut cur_abs: Option<String> = None;
    let mut cur_lvl: Option<u8> = None;
    let mut cur_num: Option<String> = None;
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) | Ok(Event::Empty(e)) => {
                let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                match local.as_str() {
                    "abstractnum" => {
                        cur_abs = attr_of(&e, "abstractNumId");
                    }
                    "lvl" => {
                        cur_lvl = attr_of(&e, "ilvl").and_then(|v| v.parse::<u8>().ok());
                    }
                    "numfmt" => {
                        if let (Some(a), Some(l)) = (cur_abs.as_ref(), cur_lvl) {
                            if let Some(v) = attr_val_ci_ok(&e, b"val") {
                                abs_formats.entry(a.clone()).or_default().insert(l, v);
                            }
                        }
                    }
                    "num" => {
                        cur_num = attr_of(&e, "numId");
                    }
                    "abstractnumid" => {
                        if let (Some(n), Some(a)) = (cur_num.as_ref(), attr_val_ci_ok(&e, b"val")) {
                            num_to_abs.insert(n.clone(), a);
                        }
                    }
                    _ => {}
                }
            }
            Ok(Event::End(e)) => {
                let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                match local.as_str() {
                    "abstractnum" => cur_abs = None,
                    "lvl" => cur_lvl = None,
                    "num" => cur_num = None,
                    _ => {}
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    let mut out = HashMap::new();
    for (num_id, abs) in num_to_abs {
        if let Some(levels) = abs_formats.get(&abs) {
            for (lvl, fmt) in levels {
                out.insert((num_id.clone(), *lvl), fmt != "bullet");
            }
        }
    }
    out
}

fn parse_footnotes(xml: &[u8]) -> HashMap<String, String> {
    let mut map: HashMap<String, String> = HashMap::new();
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut cur_id: Option<String> = None;
    let mut text = String::new();
    let mut in_t = false;
    loop {
        buf.clear();
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                if local == "footnote" {
                    cur_id = attr_of(&e, "id");
                    text.clear();
                } else if local == "t" && cur_id.is_some() {
                    in_t = true;
                }
            }
            Ok(Event::End(e)) => {
                let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                if local == "t" {
                    in_t = false;
                } else if local == "footnote" {
                    if let Some(id) = cur_id.take() {
                        map.insert(id, collapse_ws(&text).trim().to_string());
                    }
                }
            }
            Ok(Event::Text(e)) if in_t => {
                if let Ok(t) = text_content(&e) {
                    text.push_str(&t);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    map
}

pub fn convert_docx(bytes: &[u8], limits: &OfficeLimits) -> Result<MarkdownConversion, AppError> {
    let mut zip = open_zip(bytes, limits)?;
    let mut total_read = 0u64;
    let doc_xml = read_entry(&mut zip, "word/document.xml", limits, &mut total_read)?
        .ok_or_else(|| AppError::parse_failed("DOCX 缺少 word/document.xml"))?;
    let styles_xml = read_entry(&mut zip, "word/styles.xml", limits, &mut total_read)?;
    let numbering_xml = read_entry(&mut zip, "word/numbering.xml", limits, &mut total_read)?;
    let rels_xml = read_entry(&mut zip, "word/_rels/document.xml.rels", limits, &mut total_read)?;
    let footnotes_xml = read_entry(&mut zip, "word/footnotes.xml", limits, &mut total_read)?;
    let styles = styles_xml.map(|x| parse_styles(&x)).unwrap_or_default();
    let numbering = numbering_xml.map(|x| parse_numbering(&x)).unwrap_or_default();
    let rels = rels_xml.map(|x| parse_docx_rels(&x)).unwrap_or_default();
    let footnotes = footnotes_xml.map(|x| parse_footnotes(&x)).unwrap_or_default();

    let mut conv = MarkdownConversion::new();
    let mut blocks: Vec<String> = Vec::new();
    let mut para: Option<ParaState> = None;
    let mut in_tc = false;
    let mut cell_text = String::new();
    let mut cell_span: usize = 1;
    let mut cell_vmerge: Option<String> = None;
    let mut table_rows: Vec<Vec<String>> = Vec::new();
    let mut cur_row: Vec<String> = Vec::new();
    let mut in_tbl = false;
    let mut in_rpr = false;
    let mut in_ppr = false;
    let mut in_numpr = false;
    let mut in_tcpr = false;
    let mut run: Option<RunFmt> = None;
    let mut in_t = false;
    let mut hyperlink_id: Option<String> = None;
    let mut skip_txbx = 0usize;
    let mut footnote_refs: Vec<String> = Vec::new();
    let mut list_counters: HashMap<(String, u8), usize> = HashMap::new();
    let mut pending_blip: Option<String> = None;
    let mut alt_depth = 0usize;
    let mut skip_fallback = 0usize;

    let mut reader = xml_reader(&doc_xml);
    let mut buf = Vec::new();
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        let local = match &ev {
            Event::Start(e) | Event::Empty(e) => {
                String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase()
            }
            Event::End(e) => {
                String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase()
            }
            _ => String::new(),
        };
        let is_start = matches!(ev, Event::Start(_));
        let is_end = matches!(ev, Event::End(_));
        if skip_txbx > 0 {
            if is_start && local == "txbxcontent" {
                skip_txbx += 1;
            } else if is_end && local == "txbxcontent" {
                skip_txbx -= 1;
            }
            if matches!(ev, Event::Eof) {
                break;
            }
            continue;
        }
        if skip_fallback > 0 {
            if is_start && local == "fallback" {
                skip_fallback += 1;
            } else if is_end && local == "fallback" {
                skip_fallback -= 1;
            }
            if matches!(ev, Event::Eof) {
                break;
            }
            continue;
        }
        if is_start && local == "txbxcontent" {
            skip_txbx = 1;
            continue;
        }
        if alt_depth > 0 && local == "fallback" {
            if is_start {
                skip_fallback = 1;
            }
            continue;
        }
        if is_start && local == "alternatecontent" {
            alt_depth += 1;
        }
        match &ev {
            Event::Start(e) | Event::Empty(e) => {
                match local.as_str() {
                    "p" => {
                        if in_tbl {
                            if in_tc && !in_tcpr {
                                if !cell_text.is_empty() && !cell_text.ends_with(' ') {
                                    cell_text.push(' ');
                                }
                            }
                        } else if !in_ppr {
                            para = Some(ParaState::default());
                        }
                    }
                    "ppr" => in_ppr = true,
                    "pstyle" => {
                        if let Some(p) = para.as_mut() {
                            p.style = attr_val_ci_ok(e, b"val");
                        }
                    }
                    "outlinelvl" => {
                        if let Some(p) = para.as_mut() {
                            p.direct_outline = attr_val_ci_ok(e, b"val").and_then(|v| v.parse::<u8>().ok());
                        }
                    }
                    "numpr" => in_numpr = true,
                    "ilvl" if in_numpr => {
                        if let Some(p) = para.as_mut() {
                            p.ilvl = attr_val_ci_ok(e, b"val").and_then(|v| v.parse::<u8>().ok()).unwrap_or(0);
                        }
                    }
                    "numid" if in_numpr => {
                        if let Some(p) = para.as_mut() {
                            p.num_id = attr_val_ci_ok(e, b"val");
                        }
                    }
                    "r" => {
                        run = Some(RunFmt::default());
                    }
                    "rpr" => in_rpr = true,
                    "b" if in_rpr => {
                        if let Some(r) = run.as_mut() {
                            let v = attr_val_ci_ok(e, b"val").unwrap_or_default();
                            r.bold = !(v == "0" || v.eq_ignore_ascii_case("false"));
                        }
                    }
                    "i" if in_rpr => {
                        if let Some(r) = run.as_mut() {
                            let v = attr_val_ci_ok(e, b"val").unwrap_or_default();
                            r.italic = !(v == "0" || v.eq_ignore_ascii_case("false"));
                        }
                    }
                    "strike" if in_rpr => {
                        if let Some(r) = run.as_mut() {
                            let v = attr_val_ci_ok(e, b"val").unwrap_or_default();
                            r.strike = !(v == "0" || v.eq_ignore_ascii_case("false"));
                        }
                    }
                    "t" => in_t = true,
                    "tab" => {
                        if let Some(r) = run.as_mut() {
                            r.text.push(' ');
                        }
                    }
                    "br" | "cr" => {
                        if let Some(r) = run.as_mut() {
                            r.text.push_str(if in_tbl { " " } else { "  \n" });
                        }
                    }
                    "hyperlink" => {
                        if let Some(url) = attr_of(e, "id") {
                            hyperlink_id = Some(url);
                            if in_tbl {
                                if in_tc {
                                    cell_text.push('[');
                                }
                            } else if let Some(p) = para.as_mut() {
                                p.text.push('[');
                            }
                        }
                    }
                    "tc" => {
                        in_tc = true;
                        cell_text.clear();
                        cell_span = 1;
                        cell_vmerge = None;
                    }
                    "tcpr" => in_tcpr = true,
                    "gridspan" if in_tcpr => {
                        cell_span = attr_val_ci_ok(e, b"val").and_then(|v| v.parse::<usize>().ok()).unwrap_or(1).max(1);
                    }
                    "vmerge" if in_tcpr => {
                        cell_vmerge = Some(attr_val_ci_ok(e, b"val").unwrap_or_else(|| "continue".to_string()));
                    }
                    "tbl" => {
                        in_tbl = true;
                        table_rows.clear();
                        cur_row.clear();
                    }
                    "tr" if in_tbl => cur_row.clear(),
                    "drawing" | "pict" => pending_blip = None,
                    "blip" => {
                        if let Some(embed) = attr_of(e, "embed") {
                            pending_blip = Some(embed);
                        }
                        if let Some(embed) = attr_of(e, "link") {
                            if pending_blip.is_none() {
                                pending_blip = Some(embed);
                            }
                        }
                    }
                    "imagedata" => {
                        if let Some(rid) = attr_of(e, "id").or_else(|| attr_of(e, "embed")) {
                            if !rid.is_empty() {
                                pending_blip = Some(rid);
                            }
                        }
                    }
                    "footnotereference" => {
                        if let Some(id) = attr_of(e, "id") {
                            if let Some(r) = run.as_mut() {
                                r.text.push_str(&format!("[^{id}]"));
                            }
                            if !footnote_refs.contains(&id) {
                                footnote_refs.push(id);
                            }
                        }
                    }
                    _ => {}
                }
                // 图片关系在 drawing 结束时统一处理（见 End(drawing)）
            }
            Event::Text(t) => {
                if in_t {
                    if let Some(r) = run.as_mut() {
                        r.text.push_str(&text_content(t)?);
                    }
                }
            }
            Event::End(e) => {
                let local = String::from_utf8_lossy(e.name().local_name().as_ref()).to_ascii_lowercase();
                match local.as_str() {
                    "t" => in_t = false,
                    "rpr" => in_rpr = false,
                    "ppr" => {
                        in_ppr = false;
                        in_numpr = false;
                    }
                    "numpr" => in_numpr = false,
                    "r" => {
                        if let Some(run) = run.take() {
                            let formatted = format_run(&run);
                            if in_tbl {
                                if in_tc {
                                    cell_text.push_str(&formatted);
                                }
                            } else if let Some(p) = para.as_mut() {
                                p.text.push_str(&formatted);
                            }
                        }
                    }
                    "hyperlink" => {
                        if let Some(id) = hyperlink_id.take() {
                            let url = rels.get(&id).cloned().unwrap_or_default();
                            let close = format!("]({url})");
                            if in_tbl {
                                cell_text.push_str(&close);
                            } else if let Some(p) = para.as_mut() {
                                p.text.push_str(&close);
                            }
                        }
                    }
                    "alternatecontent" => {
                        alt_depth = alt_depth.saturating_sub(1);
                    }
                    "drawing" | "pict" => {
                        if let Some(embed) = pending_blip.take() {
                            if let Some(target) = rels.get(&embed) {
                                let path = if target.starts_with('/') {
                                    target.trim_start_matches('/').to_string()
                                } else if target.starts_with("word/") {
                                    target.clone()
                                } else {
                                    format!("word/{}", target.trim_start_matches("./"))
                                };
                                let ext = path.rsplit_once('.').map(|(_, x)| x.to_ascii_lowercase()).unwrap_or_default();
                                if ext == "emf" || ext == "wmf" {
                                    conv.warn("unsupportedImageFormat");
                                } else if let Some(data) = read_entry(&mut zip, &path, limits, &mut total_read)? {
                                    if let Some(tok) = conv.add_image("", data, &ext) {
                                        if let Some(r) = run.as_mut() {
                                            r.text.push_str(&tok);
                                        } else if in_tbl && in_tc {
                                            cell_text.push_str(&tok);
                                        } else if let Some(p) = para.as_mut() {
                                            p.text.push_str(&tok);
                                        }
                                    } else {
                                        conv.warn("unsupportedImageFormat");
                                    }
                                }
                            }
                        }
                    }
                    "p" => {
                        if let Some(p) = para.take() {
                            if in_tbl {
                                // 表格内段落已在 run 结束处写入 cell_text
                            } else {
                                emit_docx_paragraph(
                                    &mut conv,
                                    &mut blocks,
                                    p,
                                    &styles,
                                    &numbering,
                                    &mut list_counters,
                                );
                            }
                        }
                    }
                    "tc" => {
                        let text = cell_text.trim().to_string();
                        let span = cell_span.max(1);
                        if span > 1 {
                            conv.warn("mergedCellsFlattened");
                        }
                        let vmerge = cell_vmerge.clone();
                        if vmerge.is_some() {
                            conv.warn("mergedCellsFlattened");
                        }
                        let col = cur_row.len();
                        if matches!(vmerge.as_deref(), Some("continue") | Some("")) {
                            if let Some(prev) = table_rows.last().and_then(|r| r.get(col)) {
                                cur_row.push(prev.clone());
                            } else {
                                cur_row.push(text.clone());
                            }
                        } else {
                            cur_row.push(text.clone());
                        }
                        for extra in 2..=span {
                            let _ = extra;
                            cur_row.push(text.clone());
                        }
                        in_tc = false;
                        cell_text.clear();
                        cell_span = 1;
                        cell_vmerge = None;
                    }
                    "tcpr" => in_tcpr = false,
                    "tr" => {
                        if in_tbl {
                            table_rows.push(std::mem::take(&mut cur_row));
                        }
                    }
                    "tbl" => {
                        in_tbl = false;
                        let md = render_gfm_table(&table_rows);
                        if !md.is_empty() {
                            blocks.push(md);
                        }
                        table_rows.clear();
                        cur_row.clear();
                    }
                    _ => {}
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }

    if !footnote_refs.is_empty() {
        let mut defs = Vec::new();
        for id in &footnote_refs {
            if let Some(t) = footnotes.get(id) {
                if !t.is_empty() {
                    defs.push(format!("[^{id}]: {t}"));
                }
            }
        }
        if !defs.is_empty() {
            blocks.push(defs.join("\n"));
        }
    }

    conv.markdown = blocks.join("\n\n");
    Ok(conv)
}

fn emit_docx_paragraph(
    conv: &mut MarkdownConversion,
    blocks: &mut Vec<String>,
    p: ParaState,
    styles: &HashMap<String, StyleRec>,
    numbering: &HashMap<(String, u8), bool>,
    counters: &mut HashMap<(String, u8), usize>,
) {
    let text = p.text.trim().to_string();
    let level = p
        .direct_outline
        .map(|v| (v + 1).clamp(1, 6))
        .or_else(|| p.style.as_deref().and_then(|s| heading_level_of(s, styles)));
    if let Some(l) = level {
        if !text.is_empty() {
            blocks.push(format!("{} {}", "#".repeat(l as usize), text));
        }
        return;
    }
    if let Some(num_id) = p.num_id.as_deref() {
        if num_id == "0" {
            if !text.is_empty() {
                blocks.push(text);
            }
            return;
        }
        let ordered = *numbering.get(&(num_id.to_string(), p.ilvl)).unwrap_or(&true);
        let indent = "  ".repeat(p.ilvl as usize);
        let marker = if ordered {
            let c = counters.entry((num_id.to_string(), p.ilvl)).or_insert(0);
            *c += 1;
            format!("{}. ", *c)
        } else {
            "- ".to_string()
        };
        if !text.is_empty() {
            blocks.push(format!("{indent}{marker}{text}"));
        }
        return;
    }
    if !text.is_empty() {
        blocks.push(text);
    }
    let _ = conv;
}

fn render_gfm_table(rows: &[Vec<String>]) -> String {
    if rows.is_empty() {
        return String::new();
    }
    let cols = rows.iter().map(|r| r.len()).max().unwrap_or(0);
    if cols == 0 {
        return String::new();
    }
    let mut out = String::new();
    for (i, row) in rows.iter().enumerate() {
        let cells: Vec<String> = (0..cols)
            .map(|c| {
                row.get(c)
                    .cloned()
                    .unwrap_or_default()
                    .replace('|', "\\|")
                    .replace('\n', "<br>")
            })
            .collect();
        out.push_str(&format!("| {} |\n", cells.join(" | ")));
        if i == 0 {
            out.push_str(&format!("| {} |\n", vec!["---"; cols].join(" | ")));
        }
    }
    out.trim_end().to_string()
}


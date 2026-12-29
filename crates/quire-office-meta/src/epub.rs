//! M3-T4 无 DRM EPUB 2 / 3 解析、章节 XHTML 净化与纯文本抽取。
//!
//! 仅依赖现有 `zip` + `quick-xml`，不引入 GPL 的 `epub` crate。

use std::collections::{HashMap, HashSet};

use quire_core::AppError;
use quick_xml::events::{BytesStart, Event};
use serde::{Deserialize, Serialize};

use crate::limits::OfficeLimits;
use crate::zip_util::{check_depth, open_zip, read_entry, text_content, xml_err, xml_reader};

pub const EPUB_CSP: &str = "default-src 'none'; img-src 'self' data: quire-asset: http://quire-asset.localhost https://quire-asset.localhost; style-src 'self' 'unsafe-inline' quire-asset: http://quire-asset.localhost https://quire-asset.localhost; font-src 'self' data: quire-asset: http://quire-asset.localhost https://quire-asset.localhost; script-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

const FONT_IDPF: &str = "http://www.idpf.org/2008/embedding";
const FONT_ADOBE: &str = "http://ns.adobe.com/pdf/enc#rc";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubSpineItem {
    pub spine_index: u32,
    pub href: String,
    pub url: String,
    pub title: Option<String>,
    pub linear: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubOpenResult {
    pub doc_key: String,
    pub title: String,
    pub authors: Vec<String>,
    pub language: Option<String>,
    pub epub_version: String,
    pub spine: Vec<EpubSpineItem>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubChapterText {
    pub spine_index: u32,
    pub href: String,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EpubSpineEntry {
    pub href: String,
    pub media_type: String,
    pub linear: bool,
    pub title: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EpubManifestItem {
    pub id: String,
    pub href: String,
    pub media_type: String,
    pub properties: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EpubNavEntry {
    pub title: String,
    pub spine_index: Option<u32>,
    pub href: Option<String>,
    pub children: Vec<EpubNavEntry>,
}

#[derive(Debug, Clone)]
pub struct EpubBook {
    pub title: String,
    pub authors: Vec<String>,
    pub language: Option<String>,
    pub epub_version: String,
    pub opf_dir: String,
    pub manifest: Vec<EpubManifestItem>,
    pub spine: Vec<EpubSpineEntry>,
    pub nav: Vec<EpubNavEntry>,
    pub cover_href: Option<String>,
    pub cover_media_type: Option<String>,
    pub warnings: Vec<String>,
}

impl EpubBook {
    pub fn package_path(&self, rel_href: &str) -> String {
        if self.opf_dir.is_empty() {
            rel_href.to_string()
        } else {
            format!("{}/{}", self.opf_dir, rel_href)
        }
    }

    pub fn manifest_by_href(&self, rel_href: &str) -> Option<&EpubManifestItem> {
        self.manifest.iter().find(|m| m.href == rel_href)
    }
}

/* ------------------------------ 路径与编码工具 ------------------------------ */

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// 严格百分号解码；非法转义或非 UTF-8 返回 None。
pub fn percent_decode_strict(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                if i + 2 >= bytes.len() {
                    return None;
                }
                let hi = hex_nibble(bytes[i + 1])?;
                let lo = hex_nibble(bytes[i + 2])?;
                out.push((hi << 4) | lo);
                i += 3;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

/// 按段百分号编码（仅保留 RFC 3986 unreserved）。
pub fn percent_encode_path(path: &str) -> String {
    let mut out = String::new();
    for (i, seg) in path.split('/').enumerate() {
        if i > 0 {
            out.push('/');
        }
        for b in seg.as_bytes() {
            if b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.' | b'~') {
                out.push(*b as char);
            } else {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

fn has_illegal_path_chars(s: &str) -> bool {
    s.contains('\0')
        || s.contains('\\')
        || s.contains(':')
        || s.chars().any(|c| c.is_control())
}

/// 将相对引用（相对于 `base_dir`，相对 OPF 根）归一化为相对 OPF 根的包内路径。
/// 任何试图逃出 OPF 根、绝对路径、反斜杠、盘符、NUL 的输入都返回 None。
pub fn resolve_epub_rel(base_dir: &str, raw_href: &str) -> Option<String> {
    let without_fragment = raw_href.split('#').next().unwrap_or("");
    let without_query = without_fragment.split('?').next().unwrap_or("");
    let decoded = percent_decode_strict(without_query.trim())?;
    if decoded.is_empty()
        || decoded.starts_with('/')
        || decoded.starts_with("//")
        || has_illegal_path_chars(&decoded)
    {
        return None;
    }
    let mut parts: Vec<&str> = if base_dir.is_empty() {
        Vec::new()
    } else {
        base_dir.split('/').filter(|s| !s.is_empty()).collect()
    };
    for seg in decoded.split('/') {
        match seg {
            "" | "." => continue,
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn parent_dir(path: &str) -> &str {
    match path.rsplit_once('/') {
        Some((dir, _)) => dir,
        None => "",
    }
}

/// 校验已解码的包内资源路径（禁止空段、`.`、`..`、前导斜杠、反斜杠、盘符、NUL、控制字符）。
pub fn validate_decoded_resource_path(decoded: &str) -> Result<String, AppError> {
    if decoded.is_empty()
        || decoded.starts_with('/')
        || has_illegal_path_chars(decoded)
        || decoded.contains("//")
    {
        return Err(AppError::epub_resource_denied(
            "EPUB_RESOURCE_DENIED: 资源路径越界或包含非法字符",
        ));
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in decoded.split('/') {
        match seg {
            "" | "." => {
                return Err(AppError::epub_resource_denied(
                    "EPUB_RESOURCE_DENIED: 资源路径包含空段或点段",
                ));
            }
            ".." => {
                return Err(AppError::epub_resource_denied(
                    "EPUB_RESOURCE_DENIED: 资源路径包含上级目录",
                ));
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        return Err(AppError::epub_resource_denied(
            "EPUB_RESOURCE_DENIED: 资源路径为空",
        ));
    }
    Ok(parts.join("/"))
}

/// 协议层资源路径校验：解码后拒绝越界与非法字符，返回规范化的相对 OPF 根路径。
pub fn validate_resource_path(raw: &str) -> Result<String, AppError> {
    let decoded = percent_decode_strict(raw)
        .ok_or_else(|| AppError::epub_resource_denied("EPUB_RESOURCE_DENIED: 非法百分号编码"))?;
    validate_decoded_resource_path(&decoded)
}

pub fn epub_resource_url(doc_id: u64, rev: u32, href: &str) -> String {
    let encoded = percent_encode_path(href);
    #[cfg(target_os = "windows")]
    {
        format!("http://quire-asset.localhost/epub/{doc_id}/{rev}/res/{encoded}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("quire-asset://localhost/epub/{doc_id}/{rev}/res/{encoded}")
    }
}

pub fn epub_cover_url(doc_key: &str) -> String {
    let encoded = percent_encode_path(doc_key);
    #[cfg(target_os = "windows")]
    {
        format!("http://quire-asset.localhost/epub/key/{encoded}/cover")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("quire-asset://localhost/epub/key/{encoded}/cover")
    }
}

/* ------------------------------ ZIP / XML 基础 ------------------------------ */

fn read_optional(
    archive: &mut crate::zip_util::OfficeZip<'_>,
    name: &str,
    limits: &OfficeLimits,
    total_read: &mut u64,
) -> Result<Option<Vec<u8>>, AppError> {
    read_entry(archive, name, limits, total_read)
}

fn attr_local(e: &BytesStart<'_>, local: &[u8]) -> Option<String> {
    for a in e.attributes().flatten() {
        if a.key.local_name().as_ref() == local {
            return a.unescape_value().ok().map(|v| v.into_owned());
        }
    }
    None
}

fn parse_err(msg: impl Into<String>) -> AppError {
    AppError::parse_failed(msg.into())
}

/* ------------------------------ DRM 检测 ------------------------------ */

fn is_font_ext(uri: &str) -> bool {
    let lower = uri.to_ascii_lowercase();
    [".ttf", ".otf", ".woff", ".woff2"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn check_encryption(
    encryption_xml: &[u8],
    limits: &OfficeLimits,
) -> Result<Vec<String>, AppError> {
    let mut reader = xml_reader(encryption_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut in_data = false;
    let mut algo: Option<String> = None;
    let mut uri: Option<String> = None;
    let mut saw_encrypted_data = false;
    let mut font_obfuscation = false;

    let evaluate = |algo: &Option<String>, uri: &Option<String>, font_obf: &mut bool| -> Result<(), AppError> {
        let a = algo.as_deref().unwrap_or("").trim().trim_end_matches('/').to_ascii_lowercase();
        let u = uri.as_deref().unwrap_or("").trim().to_string();
        let is_font_algo = a == FONT_IDPF.to_ascii_lowercase() || a == FONT_ADOBE.to_ascii_lowercase();
        if is_font_algo && !u.is_empty() && is_font_ext(&u) {
            *font_obf = true;
            return Ok(());
        }
        Err(AppError::unsupported_format_reason(
            "该 EPUB 受 DRM 内容加密保护，暂不支持打开",
            "drm",
        ))
    };

    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        let is_start = matches!(&ev, Event::Start(_));
        match ev {
            Event::Start(e) | Event::Empty(e) => {
                if is_start {
                    depth += 1;
                    check_depth(depth, limits)?;
                } else {
                    check_depth(depth + 1, limits)?;
                }
                let local = e.name().local_name().as_ref().to_vec();
                match local.as_slice() {
                    b"EncryptedData" => {
                        in_data = true;
                        saw_encrypted_data = true;
                        algo = None;
                        uri = None;
                    }
                    b"EncryptionMethod" if in_data => {
                        algo = attr_local(&e, b"Algorithm");
                    }
                    b"CipherReference" if in_data => {
                        uri = attr_local(&e, b"URI");
                    }
                    _ => {}
                }
                if !is_start && local.as_slice() == b"EncryptedData" {
                    evaluate(&algo, &uri, &mut font_obfuscation)?;
                    in_data = false;
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                if e.name().local_name().as_ref() == b"EncryptedData" && in_data {
                    evaluate(&algo, &uri, &mut font_obfuscation)?;
                    in_data = false;
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    let _ = saw_encrypted_data;
    let mut warnings = Vec::new();
    if font_obfuscation {
        warnings.push("fontObfuscation".to_string());
    }
    Ok(warnings)
}

/* ------------------------------ OPF 解析 ------------------------------ */

fn find_rootfile(container_xml: &[u8], limits: &OfficeLimits) -> Result<String, AppError> {
    let mut reader = xml_reader(container_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        let is_start = matches!(&ev, Event::Start(_));
        match ev {
            Event::Start(e) | Event::Empty(e) => {
                if is_start {
                    depth += 1;
                    check_depth(depth, limits)?;
                } else {
                    check_depth(depth + 1, limits)?;
                }
                if e.name().local_name().as_ref() == b"rootfile" {
                    if let Some(full_path) = attr_local(&e, b"full-path") {
                        return Ok(full_path);
                    }
                }
            }
            Event::End(_) => depth = depth.saturating_sub(1),
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    Err(parse_err("EPUB container.xml 缺少 rootfile"))
}

fn clean_package_path(path: &str) -> Option<String> {
    let decoded = percent_decode_strict(path)?;
    if decoded.starts_with('/') || has_illegal_path_chars(&decoded) {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for seg in decoded.split('/') {
        match seg {
            "" | "." => continue,
            ".." => {
                parts.pop()?;
            }
            other => parts.push(other),
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("/"))
    }
}

fn parse_opf(
    opf_xml: &[u8],
    limits: &OfficeLimits,
    initial_warnings: Vec<String>,
) -> Result<EpubBook, AppError> {
    let mut reader = xml_reader(opf_xml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut version = String::new();
    let mut in_metadata = false;
    let mut in_manifest = false;
    let mut in_spine = false;
    let mut titles: Vec<String> = Vec::new();
    let mut authors: Vec<String> = Vec::new();
    let mut languages: Vec<String> = Vec::new();
    let mut cover_meta_id: Option<String> = None;
    let mut capture: Option<String> = None;
    let mut capture_text = String::new();
    let mut manifest: Vec<EpubManifestItem> = Vec::new();
    let mut spine_refs: Vec<(String, bool)> = Vec::new();

    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        let is_start = matches!(&ev, Event::Start(_));
        match ev {
            Event::Start(e) | Event::Empty(e) => {
                if is_start {
                    depth += 1;
                    check_depth(depth, limits)?;
                } else {
                    check_depth(depth + 1, limits)?;
                }
                let local = e.name().local_name().as_ref().to_vec();
                match local.as_slice() {
                    b"package" => {
                        if let Some(v) = attr_local(&e, b"version") {
                            version = v;
                        }
                    }
                    b"metadata" => {
                        if is_start {
                            in_metadata = true;
                        }
                    }
                    b"manifest" => {
                        if is_start {
                            in_manifest = true;
                        }
                    }
                    b"spine" => {
                        if is_start {
                            in_spine = true;
                            let _ = attr_local(&e, b"toc");
                        }
                    }
                    b"title" | b"creator" | b"language" if in_metadata && is_start => {
                        capture = Some(String::from_utf8_lossy(&local).to_string());
                        capture_text.clear();
                    }
                    b"meta" if in_metadata => {
                        let name = attr_local(&e, b"name");
                        if name.as_deref() == Some("cover") {
                            if let Some(content) = attr_local(&e, b"content") {
                                cover_meta_id = Some(content);
                            }
                        }
                    }
                    b"item" if in_manifest => {
                        if let (Some(id), Some(href), Some(mt)) = (
                            attr_local(&e, b"id"),
                            attr_local(&e, b"href"),
                            attr_local(&e, b"media-type"),
                        ) {
                            let props = attr_local(&e, b"properties").unwrap_or_default();
                            if let Some(rel) = resolve_epub_rel("", &href) {
                                manifest.push(EpubManifestItem {
                                    id,
                                    href: rel,
                                    media_type: mt,
                                    properties: props,
                                });
                            }
                        }
                    }
                    b"itemref" if in_spine => {
                        if let Some(idref) = attr_local(&e, b"idref") {
                            let linear = attr_local(&e, b"linear")
                                .map(|v| !v.trim().eq_ignore_ascii_case("no"))
                                .unwrap_or(true);
                            spine_refs.push((idref, linear));
                        }
                    }
                    _ => {}
                }
            }
            Event::Text(t) => {
                if capture.is_some() {
                    capture_text.push_str(&text_content(&t)?);
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                let local = e.name().local_name().as_ref().to_vec();
                match local.as_slice() {
                    b"metadata" => in_metadata = false,
                    b"manifest" => in_manifest = false,
                    b"spine" => in_spine = false,
                    b"title" | b"creator" | b"language" => {
                        if let Some(tag) = capture.take() {
                            let value = capture_text.trim().to_string();
                            if !value.is_empty() {
                                match tag.as_str() {
                                    "title" => titles.push(value),
                                    "creator" => authors.push(value),
                                    "language" => languages.push(value),
                                    _ => {}
                                }
                            }
                            capture_text.clear();
                        }
                    }
                    _ => {}
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }

    if manifest.is_empty() {
        return Err(parse_err("EPUB OPF 缺少 manifest"));
    }
    let by_id: HashMap<&str, &EpubManifestItem> =
        manifest.iter().map(|m| (m.id.as_str(), m)).collect();
    let mut spine: Vec<EpubSpineEntry> = Vec::new();
    for (idref, linear) in spine_refs {
        if let Some(item) = by_id.get(idref.as_str()) {
            spine.push(EpubSpineEntry {
                href: item.href.clone(),
                media_type: item.media_type.clone(),
                linear,
                title: None,
            });
        }
    }
    if spine.is_empty() {
        return Err(parse_err("EPUB spine 为空或全部引用了不存在的 manifest 项"));
    }
    let cover = manifest
        .iter()
        .find(|m| m.properties.split_whitespace().any(|p| p == "cover-image"))
        .or_else(|| {
            cover_meta_id
                .as_deref()
                .and_then(|id| manifest.iter().find(|m| m.id == id))
        });
    let cover_href = cover.map(|m| m.href.clone());
    let cover_media_type = cover.map(|m| m.media_type.clone());
    let epub_version = if version.trim().starts_with('3') { "3" } else { "2" }.to_string();
    let mut warnings = initial_warnings;
    if manifest.iter().any(|m| m.properties.contains("nav")) && epub_version == "2" {
        warnings.push("navInEpub2".to_string());
    }
    Ok(EpubBook {
        title: titles.into_iter().next().unwrap_or_default(),
        authors,
        language: languages.into_iter().next(),
        epub_version,
        opf_dir: String::new(),
        manifest,
        spine,
        nav: Vec::new(),
        cover_href,
        cover_media_type,
        warnings,
    })
}

/* ------------------------------ 目录解析（NAV / NCX） ------------------------------ */

#[derive(Debug, Clone)]
struct XmlNode {
    name: String,
    attrs: Vec<(String, String)>,
    children: Vec<XmlNode>,
    text: String,
}

impl XmlNode {
    fn new(name: &str) -> Self {
        Self {
            name: name.to_string(),
            attrs: Vec::new(),
            children: Vec::new(),
            text: String::new(),
        }
    }

    fn attr(&self, local: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == local)
            .map(|(_, v)| v.as_str())
    }

    fn child(&self, name: &str) -> Option<&XmlNode> {
        self.children.iter().find(|c| c.name == name)
    }

    fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a XmlNode> {
        self.children.iter().filter(move |c| c.name == name)
    }

    fn find_first<'a>(&'a self, name: &str) -> Option<&'a XmlNode> {
        if self.name == name {
            return Some(self);
        }
        for c in &self.children {
            if let Some(found) = c.find_first(name) {
                return Some(found);
            }
        }
        None
    }

    fn find_all<'a>(&'a self, name: &str, out: &mut Vec<&'a XmlNode>) {
        if self.name == name {
            out.push(self);
        }
        for c in &self.children {
            c.find_all(name, out);
        }
    }

    fn all_text(&self) -> String {
        let mut out = self.text.clone();
        for c in &self.children {
            out.push_str(&c.all_text());
        }
        out
    }
}

fn parse_small_xml_tree(xml: &[u8], limits: &OfficeLimits) -> Result<XmlNode, AppError> {
    let mut reader = xml_reader(xml);
    let mut buf = Vec::new();
    let mut stack: Vec<XmlNode> = vec![XmlNode::new("#root")];
    let mut depth = 0usize;
    let make_node = |e: &BytesStart<'_>| -> XmlNode {
        let name = String::from_utf8_lossy(e.name().local_name().as_ref()).to_string();
        let mut attrs = Vec::new();
        for a in e.attributes().flatten() {
            let key = String::from_utf8_lossy(a.key.local_name().as_ref()).to_string();
            if let Ok(v) = a.unescape_value() {
                attrs.push((key, v.into_owned()));
            }
        }
        XmlNode {
            name,
            attrs,
            children: Vec::new(),
            text: String::new(),
        }
    };
    loop {
        buf.clear();
        let ev = reader.read_event_into(&mut buf).map_err(xml_err)?;
        match ev {
            Event::Start(e) => {
                depth += 1;
                check_depth(depth, limits)?;
                stack.push(make_node(&e));
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                let node = make_node(&e);
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                }
            }
            Event::End(_) => {
                depth = depth.saturating_sub(1);
                if stack.len() <= 1 {
                    return Err(parse_err("EPUB 目录 XML 标签未配对"));
                }
                let node = stack.pop().unwrap();
                if let Some(parent) = stack.last_mut() {
                    parent.children.push(node);
                }
            }
            Event::Text(t) => {
                if let Some(top) = stack.last_mut() {
                    top.text.push_str(&text_content(&t)?);
                }
            }
            Event::CData(c) => {
                if let Some(top) = stack.last_mut() {
                    top.text.push_str(&String::from_utf8_lossy(c.as_ref()));
                }
            }
            Event::DocType(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    if stack.len() != 1 {
        return Err(parse_err("EPUB 目录 XML 存在未闭合标签"));
    }
    Ok(stack.pop().unwrap_or_else(|| XmlNode::new("#root")))
}

fn map_href_to_spine(book: &EpubBook, rel_href: &str) -> Option<u32> {
    book.spine
        .iter()
        .position(|s| s.href == rel_href)
        .map(|i| i as u32)
}

fn walk_nav_ol(
    ol: &XmlNode,
    base_dir: &str,
    book: &EpubBook,
) -> Vec<EpubNavEntry> {
    let mut out = Vec::new();
    for li in ol.children_named("li") {
        let link = li
            .find_first("a")
            .or_else(|| li.find_first("span"));
        let title = link
            .map(|l| l.all_text().trim().to_string())
            .unwrap_or_default();
        let raw_href = link.and_then(|l| l.attr("href"));
        let resolved = raw_href.and_then(|h| resolve_epub_rel(base_dir, h));
        let spine_index = resolved.as_deref().and_then(|h| map_href_to_spine(book, h));
        let mut children = Vec::new();
        for child in &li.children {
            if child.name == "ol" {
                children.extend(walk_nav_ol(child, base_dir, book));
            }
        }
        if !title.is_empty() || spine_index.is_some() || !children.is_empty() {
            out.push(EpubNavEntry {
                title,
                spine_index,
                href: resolved,
                children,
            });
        }
    }
    out
}

fn parse_nav_tree(
    xml: &[u8],
    nav_rel_href: &str,
    book: &EpubBook,
    limits: &OfficeLimits,
) -> Result<Vec<EpubNavEntry>, AppError> {
    let root = parse_small_xml_tree(xml, limits)?;
    let mut navs = Vec::new();
    root.find_all("nav", &mut navs);
    let chosen = navs
        .iter()
        .find(|n| {
            let ty = n.attr("type").unwrap_or("");
            ty.split_whitespace().any(|t| t == "toc")
        })
        .or_else(|| navs.first());
    let Some(nav) = chosen else {
        return Ok(Vec::new());
    };
    let base = parent_dir(nav_rel_href);
    let mut out = Vec::new();
    for child in &nav.children {
        if child.name == "ol" {
            out.extend(walk_nav_ol(child, base, book));
        }
    }
    Ok(out)
}

fn walk_ncx_points(
    parent: &XmlNode,
    base_dir: &str,
    book: &EpubBook,
) -> Vec<EpubNavEntry> {
    let mut out = Vec::new();
    for np in parent.children_named("navPoint") {
        let title = np
            .child("navLabel")
            .map(|l| l.all_text().trim().to_string())
            .unwrap_or_default();
        let raw_src = np.child("content").and_then(|c| c.attr("src"));
        let resolved = raw_src.and_then(|h| resolve_epub_rel(base_dir, h));
        let spine_index = resolved.as_deref().and_then(|h| map_href_to_spine(book, h));
        let children = walk_ncx_points(np, base_dir, book);
        if !title.is_empty() || spine_index.is_some() || !children.is_empty() {
            out.push(EpubNavEntry {
                title,
                spine_index,
                href: resolved,
                children,
            });
        }
    }
    out
}

fn parse_ncx_tree(
    xml: &[u8],
    ncx_rel_href: &str,
    book: &EpubBook,
    limits: &OfficeLimits,
) -> Result<Vec<EpubNavEntry>, AppError> {
    let root = parse_small_xml_tree(xml, limits)?;
    let Some(nav_map) = root.find_first("navMap") else {
        return Ok(Vec::new());
    };
    let base = parent_dir(ncx_rel_href);
    Ok(walk_ncx_points(nav_map, base, book))
}

fn assign_titles_from_nav(spine: &mut [EpubSpineEntry], nav: &[EpubNavEntry]) {
    fn visit(entries: &[EpubNavEntry], spine: &mut [EpubSpineEntry]) {
        for e in entries {
            if let Some(idx) = e.spine_index {
                if let Some(item) = spine.get_mut(idx as usize) {
                    if item.title.is_none() && !e.title.is_empty() {
                        item.title = Some(e.title.clone());
                    }
                }
            }
            visit(&e.children, spine);
        }
    }
    visit(nav, spine);
    for (i, item) in spine.iter_mut().enumerate() {
        if item.title.is_none() {
            item.title = Some(format!("第 {} 章", i + 1));
        }
    }
}

fn flat_nav_from_spine(spine: &[EpubSpineEntry]) -> Vec<EpubNavEntry> {
    spine
        .iter()
        .enumerate()
        .map(|(i, s)| EpubNavEntry {
            title: s.title.clone().unwrap_or_else(|| format!("第 {} 章", i + 1)),
            spine_index: Some(i as u32),
            href: Some(s.href.clone()),
            children: Vec::new(),
        })
        .collect()
}

/* ------------------------------ EPUB 主解析 ------------------------------ */

pub fn parse_epub(bytes: &[u8], limits: &OfficeLimits) -> Result<EpubBook, AppError> {
    let mut archive = open_zip(bytes, limits)?;
    let mut total_read = 0u64;
    let encryption = read_optional(&mut archive, "META-INF/encryption.xml", limits, &mut total_read)?;
    let warnings = match encryption {
        Some(xml) => check_encryption(&xml, limits)?,
        None => Vec::new(),
    };
    let container = read_optional(&mut archive, "META-INF/container.xml", limits, &mut total_read)?
        .ok_or_else(|| parse_err("EPUB 缺少 META-INF/container.xml"))?;
    let rootfile_raw = find_rootfile(&container, limits)?;
    let opf_path = clean_package_path(&rootfile_raw)
        .ok_or_else(|| parse_err("EPUB container.xml 的 rootfile 路径非法"))?;
    let opf_dir = parent_dir(&opf_path).to_string();
    let opf_xml = read_optional(&mut archive, &opf_path, limits, &mut total_read)?
        .ok_or_else(|| parse_err(format!("EPUB 缺少 OPF 文件：{opf_path}")))?;
    let mut book = parse_opf(&opf_xml, limits, warnings)?;
    book.opf_dir = opf_dir;

    // 目录：优先 EPUB 3 NAV，其次 EPUB 2 NCX。
    let nav_item = book
        .manifest
        .iter()
        .find(|m| m.properties.split_whitespace().any(|p| p == "nav"))
        .cloned();
    let mut nav: Vec<EpubNavEntry> = Vec::new();
    if let Some(item) = nav_item {
        let entry_path = book.package_path(&item.href);
        if let Some(xml) = read_optional(&mut archive, &entry_path, limits, &mut total_read)? {
            nav = parse_nav_tree(&xml, &item.href, &book, limits)?;
        }
    }
    if nav.is_empty() {
        let ncx_item = book
            .manifest
            .iter()
            .find(|m| m.media_type.trim().eq_ignore_ascii_case("application/x-dtbncx+xml"))
            .or_else(|| {
                // 也尝试查找 EPUB2 常见 id=toc 的 ncx。
                book.manifest.iter().find(|m| m.id.eq_ignore_ascii_case("ncx") || m.id.eq_ignore_ascii_case("toc"))
            })
            .filter(|m| m.href.to_ascii_lowercase().ends_with(".ncx"))
            .cloned();
        if let Some(item) = ncx_item {
            let entry_path = book.package_path(&item.href);
            if let Some(xml) = read_optional(&mut archive, &entry_path, limits, &mut total_read)? {
                nav = parse_ncx_tree(&xml, &item.href, &book, limits)?;
            }
        }
    }
    if nav.is_empty() {
        // 无可用目录：按 spine 生成平铺章节；仍尝试从 NCX 若存在但解析为空则忽略。
    }
    assign_titles_from_nav(&mut book.spine, &nav);
    if nav.is_empty() {
        nav = flat_nav_from_spine(&book.spine);
    }
    book.nav = nav;
    Ok(book)
}

/// 从书籍包中读取一条相对 OPF 根的章节/资源字节；不存在或超过限制返回错误/None。
pub fn read_epub_resource(
    bytes: &[u8],
    book: &EpubBook,
    rel_path: &str,
    limits: &OfficeLimits,
) -> Result<Option<Vec<u8>>, AppError> {
    let entry = book.package_path(rel_path);
    let mut archive = open_zip(bytes, limits)?;
    let mut total = 0u64;
    read_entry(&mut archive, &entry, limits, &mut total)
}

/// 资源 Content-Type 内置映射（不引入 mime_guess）。
pub fn content_type_for(rel_path: &str, declared: Option<&str>) -> &'static str {
    if let Some(mt) = declared {
        let trimmed = mt.trim();
        if !trimmed.is_empty() {
            let lower = trimmed.to_ascii_lowercase();
            let matched = match lower.as_str() {
                "application/xhtml+xml" => Some("application/xhtml+xml"),
                "text/html" => Some("text/html; charset=utf-8"),
                "text/css" => Some("text/css; charset=utf-8"),
                "image/png" => Some("image/png"),
                "image/jpeg" | "image/jpg" => Some("image/jpeg"),
                "image/gif" => Some("image/gif"),
                "image/svg+xml" => Some("image/svg+xml"),
                "image/webp" => Some("image/webp"),
                "font/ttf" | "application/x-font-ttf" | "application/font-sfnt" => Some("font/ttf"),
                "font/otf" | "application/vnd.ms-opentype" => Some("font/otf"),
                "font/woff" | "application/font-woff" => Some("font/woff"),
                "font/woff2" => Some("font/woff2"),
                "application/javascript" | "text/javascript" => Some("application/javascript"),
                "application/xml" | "text/xml" => Some("application/xml"),
                "text/plain" => Some("text/plain; charset=utf-8"),
                _ => None,
            };
            if let Some(v) = matched {
                return v;
            }
        }
    }
    let ext = rel_path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "xhtml" | "xht" => "application/xhtml+xml",
        "html" | "htm" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "js" | "mjs" => "application/javascript",
        "xml" => "application/xml",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

pub fn is_html_resource(rel_path: &str, declared: Option<&str>) -> bool {
    if let Some(mt) = declared {
        let l = mt.trim().to_ascii_lowercase();
        if l == "application/xhtml+xml" || l == "text/html" {
            return true;
        }
    }
    let ext = rel_path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(ext.as_str(), "xhtml" | "html" | "htm" | "xht")
}

/* ------------------------------ XHTML 净化 ------------------------------ */

pub(crate) fn is_blocked_tag(local: &str) -> bool {
    matches!(
        local,
        "script" | "iframe" | "object" | "embed" | "form" | "frameset" | "frame" | "applet" | "base"
    )
}

pub(crate) fn local_lower(raw: &[u8]) -> String {
    let s = String::from_utf8_lossy(raw);
    let local = s.rsplit(':').next().unwrap_or(&s);
    local.to_ascii_lowercase()
}

pub(crate) fn escape_attr(raw: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(raw.len());
    for b in raw {
        match b {
            b'"' => out.extend_from_slice(b"&quot;"),
            b'<' => out.extend_from_slice(b"&lt;"),
            _ => out.push(*b),
        }
    }
    out
}

pub(crate) fn escape_text(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

pub(crate) fn looks_external_or_script(value: &str) -> bool {
    let compact: String = value
        .chars()
        .filter(|c| !c.is_ascii_control() && !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase();
    if compact.starts_with("javascript:")
        || compact.starts_with("vbscript:")
        || compact.starts_with("data:text/html")
        || compact.starts_with("data:application/xhtml")
        || compact.starts_with("http://")
        || compact.starts_with("https://")
        || compact.starts_with("//")
        || compact.starts_with("file:")
    {
        return true;
    }
    if compact.starts_with("data:") {
        // 允许安全的位图 data URL，其余 data URL 一律剥离。
        let ok = compact.starts_with("data:image/png")
            || compact.starts_with("data:image/jpeg")
            || compact.starts_with("data:image/jpg")
            || compact.starts_with("data:image/gif")
            || compact.starts_with("data:image/webp");
        return !ok;
    }
    false
}

pub(crate) fn sanitize_css_text(css: &str) -> String {
    // 去掉 @import 规则并置空外部 url(...) / 危险表达式。
    let mut no_import = String::new();
    let lower = css.to_ascii_lowercase();
    let bytes = css.as_bytes();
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
    let lower2 = no_import.to_ascii_lowercase();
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
            // 不闭合的 url( 直接丢弃后续。
            break;
        };
        let inner = after[..end].trim().trim_matches(['"', '\'']).trim();
        let inner_lower = inner.to_ascii_lowercase();
        if inner_lower.starts_with("http://")
            || inner_lower.starts_with("https://")
            || inner_lower.starts_with("//")
            || inner_lower.starts_with("javascript:")
            || inner_lower.starts_with("vbscript:")
            || inner_lower.starts_with("data:text/html")
        {
            out.push_str("url(\"\")");
        } else {
            out.push_str(&rest[pos..pos + 4 + end + 1]);
        }
        rest = &after[end + 1..];
    }
    // expression( 视为危险，替换为 harmless 括号。
    let mut final_out = out.replace("expression(", "(").replace("EXPRESSION(", "(");
    let _ = lower2;
    final_out = final_out.replace("JavaScript:", "").replace("javascript:", "");
    final_out
}

pub(crate) fn sanitize_srcset(value: &str) -> Option<String> {
    let mut kept: Vec<String> = Vec::new();
    for part in value.split(',') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let url = trimmed.split_whitespace().next().unwrap_or("");
        if looks_external_or_script(url) {
            continue;
        }
        kept.push(trimmed.to_string());
    }
    if kept.is_empty() {
        None
    } else {
        Some(kept.join(", "))
    }
}

fn write_sanitized_tag(out: &mut Vec<u8>, e: &BytesStart<'_>, self_closing: bool) {
    out.push(b'<');
    out.extend_from_slice(e.name().as_ref());
    for a in e.attributes().flatten() {
        let key = a.key.as_ref();
        let local = local_lower(key);
        if local.starts_with("on") || matches!(local.as_str(), "srcdoc" | "formaction" | "action") {
            continue;
        }
        let decoded = match a.unescape_value() {
            Ok(v) => v.into_owned(),
            Err(_) => continue,
        };
        let mut custom_value: Option<String> = None;
        match local.as_str() {
            "href" | "src" | "poster" | "background" | "xlink:href" => {
                if looks_external_or_script(&decoded) {
                    continue;
                }
            }
            "srcset" => {
                match sanitize_srcset(&decoded) {
                    Some(v) => custom_value = Some(v),
                    None => continue,
                }
            }
            "style" => {
                let lower = decoded.to_ascii_lowercase();
                if lower.contains("http://")
                    || lower.contains("https://")
                    || lower.contains("javascript:")
                    || lower.contains("expression(")
                    || lower.contains("@import")
                {
                    continue;
                }
            }
            _ => {}
        }
        out.push(b' ');
        out.extend_from_slice(key);
        out.extend_from_slice(b"=\"");
        match custom_value {
            Some(v) => out.extend_from_slice(&escape_attr(v.as_bytes())),
            None => out.extend_from_slice(&escape_attr(&a.value)),
        }
        out.push(b'"');
    }
    if self_closing {
        out.extend_from_slice(b" />");
    } else {
        out.push(b'>');
    }
}

/// 用 quick-xml 事件流净化章节 XHTML/HTML。
pub fn sanitize_epub_xhtml(input: &[u8], limits: &OfficeLimits) -> Result<Vec<u8>, AppError> {
    let mut reader = xml_reader(input);
    let mut buf = Vec::new();
    let mut out: Vec<u8> = Vec::with_capacity(input.len());
    out.extend_from_slice(b"<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    let mut depth = 0usize;
    let mut skip_depth: usize = 0;
    let mut style_depth: usize = 0;
    let mut saw_root = false;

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
                    skip_depth = 1;
                    continue;
                }
                if local == "meta" {
                    let http_equiv = attr_local(&e, b"http-equiv").unwrap_or_default();
                    if http_equiv.trim().eq_ignore_ascii_case("refresh") {
                        skip_depth = 1;
                        continue;
                    }
                }
                if local == "style" {
                    style_depth += 1;
                }
                saw_root = true;
                write_sanitized_tag(&mut out, &e, false);
            }
            Event::Empty(e) => {
                check_depth(depth + 1, limits)?;
                if skip_depth > 0 {
                    continue;
                }
                let local = local_lower(e.name().as_ref());
                if is_blocked_tag(&local) {
                    continue;
                }
                if local == "meta" {
                    let http_equiv = attr_local(&e, b"http-equiv").unwrap_or_default();
                    if http_equiv.trim().eq_ignore_ascii_case("refresh") {
                        continue;
                    }
                }
                saw_root = true;
                write_sanitized_tag(&mut out, &e, true);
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
                    let clean = sanitize_css_text(&css);
                    out.extend_from_slice(escape_text(&clean).as_bytes());
                } else {
                    out.extend_from_slice(&t.into_inner());
                }
            }
            Event::CData(c) => {
                if skip_depth > 0 {
                    continue;
                }
                if style_depth > 0 {
                    let css = String::from_utf8_lossy(c.as_ref());
                    let clean = sanitize_css_text(&css);
                    out.extend_from_slice(escape_text(&clean).as_bytes());
                } else {
                    out.extend_from_slice(b"<![CDATA[");
                    out.extend_from_slice(c.as_ref());
                    out.extend_from_slice(b"]]>");
                }
            }
            Event::Decl(_) | Event::PI(_) | Event::DocType(_) | Event::Comment(_) => {}
            Event::Eof => break,
            _ => {}
        }
    }
    if !saw_root {
        return Err(parse_err("EPUB 章节 XHTML 为空"));
    }
    Ok(out)
}

/// 将净化后的章节 XHTML 抽取为按段落换行的纯文本。
pub fn extract_epub_text(xhtml: &[u8], limits: &OfficeLimits) -> Result<String, AppError> {
    let mut reader = xml_reader(xhtml);
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut skip_depth = 0usize;
    let mut raw = String::new();
    fn break_line(raw: &mut String) {
        if !raw.ends_with('\n') && !raw.is_empty() {
            raw.push('\n');
        }
    }
    fn is_block(local: &str) -> bool {
        matches!(
            local,
            "p" | "div"
                | "br"
                | "li"
                | "h1"
                | "h2"
                | "h3"
                | "h4"
                | "h5"
                | "h6"
                | "tr"
                | "section"
                | "article"
                | "blockquote"
                | "pre"
                | "hr"
                | "table"
                | "ul"
                | "ol"
                | "figure"
                | "figcaption"
                | "aside"
                | "header"
                | "footer"
        )
    }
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
                let local = local_lower(e.name().as_ref());
                if skip_depth > 0 {
                    if is_start {
                        skip_depth += 1;
                    }
                    continue;
                }
                if matches!(local.as_str(), "head" | "style" | "title" | "script" | "noscript") {
                    if is_start {
                        skip_depth = 1;
                    }
                    continue;
                }
                if is_block(&local) {
                    break_line(&mut raw);
                    if local == "br" && !is_start {
                        raw.push('\n');
                    }
                }
            }
            Event::End(e) => {
                depth = depth.saturating_sub(1);
                if skip_depth > 0 {
                    skip_depth -= 1;
                    continue;
                }
                let local = local_lower(e.name().as_ref());
                if is_block(&local) {
                    break_line(&mut raw);
                }
            }
            Event::Text(t) => {
                if skip_depth == 0 {
                    raw.push_str(&text_content(&t)?);
                }
            }
            Event::CData(c) => {
                if skip_depth == 0 {
                    raw.push_str(&String::from_utf8_lossy(c.as_ref()));
                }
            }
            Event::DocType(_) | Event::Comment(_) | Event::PI(_) => {}
            Event::Eof => break,
            _ => {}
        }
        let _ = is_empty;
    }
    let text = raw
        .split('\n')
        .map(|line| line.trim())
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    Ok(text)
}

pub fn read_chapter_text(
    bytes: &[u8],
    book: &EpubBook,
    spine_index: u32,
    limits: &OfficeLimits,
) -> Result<EpubChapterText, AppError> {
    let item = book
        .spine
        .get(spine_index as usize)
        .ok_or_else(|| AppError::invalid_argument(format!("章节序号越界：{spine_index}")))?;
    let raw = read_epub_resource(bytes, book, &item.href, limits)?
        .ok_or_else(|| parse_err(format!("EPUB 缺少章节文件：{}", item.href)))?;
    let sanitized = sanitize_epub_xhtml(&raw, limits)?;
    let text = extract_epub_text(&sanitized, limits)?;
    Ok(EpubChapterText {
        spine_index,
        href: item.href.clone(),
        text,
    })
}

/// 按 spine 顺序抽取所有章节纯文本。
pub fn epub_chapters_text(
    bytes: &[u8],
    limits: &OfficeLimits,
) -> Result<Vec<(u32, String, String, String)>, AppError> {
    let book = parse_epub(bytes, limits)?;
    let mut out = Vec::new();
    for (idx, item) in book.spine.iter().enumerate() {
        let raw = read_epub_resource(bytes, &book, &item.href, limits)?
            .ok_or_else(|| parse_err(format!("EPUB 缺少章节文件：{}", item.href)))?;
        let sanitized = sanitize_epub_xhtml(&raw, limits)?;
        let text = extract_epub_text(&sanitized, limits)?;
        let title = item
            .title
            .clone()
            .unwrap_or_else(|| format!("第 {} 章", idx + 1));
        out.push((idx as u32, item.href.clone(), title, text));
    }
    Ok(out)
}

/// 打开结果构造：填入每章 `quire-asset` URL 与书名回退。
pub fn build_open_result(
    book: &EpubBook,
    doc_key: &str,
    doc_id: u64,
    rev: u32,
    fallback_title: &str,
) -> EpubOpenResult {
    let title = if book.title.trim().is_empty() {
        fallback_title.to_string()
    } else {
        book.title.clone()
    };
    let spine = book
        .spine
        .iter()
        .enumerate()
        .map(|(i, item)| EpubSpineItem {
            spine_index: i as u32,
            href: item.href.clone(),
            url: epub_resource_url(doc_id, rev, &item.href),
            title: item.title.clone(),
            linear: item.linear,
        })
        .collect();
    EpubOpenResult {
        doc_key: doc_key.to_string(),
        title,
        authors: book.authors.clone(),
        language: book.language.clone(),
        epub_version: book.epub_version.clone(),
        spine,
        warnings: book.warnings.clone(),
    }
}

/// 扁平化 NAV/NCX 树，供大纲/章节标题使用。
pub fn flatten_nav(entries: &[EpubNavEntry], out: &mut Vec<EpubNavEntry>) {
    for e in entries {
        out.push(EpubNavEntry {
            title: e.title.clone(),
            spine_index: e.spine_index,
            href: e.href.clone(),
            children: Vec::new(),
        });
        flatten_nav(&e.children, out);
    }
}

/// 仅保留可定位到 spine 的目录项（无目录项的容器节点若含子项也保留结构）。
pub fn filter_nav_entries(entries: &[EpubNavEntry]) -> Vec<EpubNavEntry> {
    let mut out = Vec::new();
    for e in entries {
        let children = filter_nav_entries(&e.children);
        if e.spine_index.is_some() || !children.is_empty() {
            out.push(EpubNavEntry {
                title: e.title.clone(),
                spine_index: e.spine_index,
                href: e.href.clone(),
                children,
            });
        }
    }
    let _ = HashSet::<u32>::new();
    out
}
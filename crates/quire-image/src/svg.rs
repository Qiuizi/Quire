//! SVG 净化（quick-xml）与 resvg 栅格化。
//!
//! 安全策略：
//! - 移除 `script` / `foreignObject` 及其子树（大小写不敏感）；
//! - 移除所有 `on*` 事件属性；
//! - 移除 `javascript:` 链接与非安全 `href` / `xlink:href`（仅允许 `#fragment` 与
//!   `data:image/(png|jpeg|gif|webp|bmp);base64,...`）；
//! - 移除外部 CSS：含 `@import` 或 http/https/file `url(...)` 的 `<style>` 元素/`style` 属性；
//! - 丢弃 DOCTYPE / PI（防止实体与处理指令）。
//!
//! 净化后使用 usvg/resvg 解析并栅格化，渲染阶段不会发起任何网络/文件请求。

use quick_xml::events::{BytesEnd, BytesStart, BytesText, Event};
use quick_xml::{Reader, Writer};
use quire_core::AppError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SvgSanitizeResult {
    pub svg: String,
    pub stripped_scripts: usize,
    pub blocked_external: usize,
}

fn parse_failed(message: impl Into<String>) -> AppError {
    AppError::parse_failed(message)
}

fn local_lower(name: &[u8]) -> String {
    let local = name.rsplit(|b| *b == b':').next().unwrap_or(name);
    String::from_utf8_lossy(local).to_ascii_lowercase()
}

fn attr_value(attr: &quick_xml::events::attributes::Attribute<'_>) -> String {
    attr.unescape_value()
        .map(|c| c.into_owned())
        .unwrap_or_else(|_| String::from_utf8_lossy(&attr.value).into_owned())
}

fn normalize_url(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_control() && !c.is_whitespace())
        .collect::<String>()
        .to_ascii_lowercase()
}

/// 判断一个资源引用是否安全：允许 #fragment 与 data:image 栅格 data URL。
fn url_is_allowed(value: &str) -> bool {
    let v = normalize_url(value);
    if v.is_empty() || v.starts_with('#') {
        return true;
    }
    if v.starts_with("data:image/") {
        let rest = &v["data:image/".len()..];
        return rest.starts_with("png;")
            || rest.starts_with("jpeg;")
            || rest.starts_with("jpg;")
            || rest.starts_with("gif;")
            || rest.starts_with("webp;")
            || rest.starts_with("bmp;")
            || rest.starts_with("png,")
            || rest.starts_with("jpeg,")
            || rest.starts_with("gif,")
            || rest.starts_with("webp,")
            || rest.starts_with("bmp,");
    }
    false
}

fn looks_javascript(value: &str) -> bool {
    let v = normalize_url(value);
    v.starts_with("javascript:") || v.starts_with("vbscript:")
}

fn external_url_in_css(css: &str) -> bool {
    let lower = css.to_ascii_lowercase();
    if lower.contains("@import") {
        return true;
    }
    let mut rest = lower.as_str();
    while let Some(pos) = rest.find("url(") {
        let after = &rest[pos + 4..];
        let end = after.find(')').unwrap_or(after.len());
        let inner = after[..end].trim().trim_matches(|c| c == '"' || c == '\'');
        if inner.starts_with("http://")
            || inner.starts_with("https://")
            || inner.starts_with("file:")
            || inner.starts_with("//")
            || inner.starts_with("javascript:")
        {
            return true;
        }
        if end >= after.len() {
            break;
        }
        rest = &after[end + 1..];
    }
    false
}

fn filter_attributes(
    event: &BytesStart<'_>,
    stripped_scripts: &mut usize,
    blocked_external: &mut usize,
) -> BytesStart<'static> {
    let name = String::from_utf8_lossy(event.name().as_ref()).into_owned();
    let mut out = BytesStart::new(name.as_str()).into_owned();
    for attr in event.attributes().with_checks(false) {
        let Ok(attr) = attr else {
            continue;
        };
        let key = String::from_utf8_lossy(attr.key.as_ref()).into_owned();
        let key_lower = local_lower(attr.key.as_ref());
        let value = attr_value(&attr);
        if key_lower.starts_with("on") {
            *stripped_scripts += 1;
            continue;
        }
        if key_lower == "href" || key == "xlink:href" || key_lower == "href" {
            if looks_javascript(&value) {
                *stripped_scripts += 1;
                continue;
            }
            if !url_is_allowed(&value) {
                *blocked_external += 1;
                continue;
            }
        }
        if key_lower == "style" && external_url_in_css(&value) {
            *blocked_external += 1;
            continue;
        }
        if key_lower == "src" && !url_is_allowed(&value) {
            if looks_javascript(&value) {
                *stripped_scripts += 1;
            } else {
                *blocked_external += 1;
            }
            continue;
        }
        // 其他属性（fill/filter/mask 等）里的外部 url(...) 同样视为外部资源引用。
        if key_lower != "style" && external_url_in_css(&value) {
            *blocked_external += 1;
            continue;
        }
        out.push_attribute((key.as_str(), value.as_str()));
    }
    out
}

/// 净化 SVG 文本/字节。
pub fn sanitize_svg(bytes: &[u8]) -> Result<SvgSanitizeResult, AppError> {
    let input = std::str::from_utf8(bytes)
        .map_err(|_| parse_failed("SVG 必须是 UTF-8 文本"))?
        .trim_start_matches('\u{feff}');
    let mut reader = Reader::from_str(input);
    reader.config_mut().trim_text(false);
    let mut writer = Writer::new(Vec::new());
    let mut stripped_scripts = 0usize;
    let mut blocked_external = 0usize;
    let mut skip_depth = 0usize;
    let mut style_state: Option<(BytesStart<'static>, String, bool)> = None;
    let mut root_seen = false;

    loop {
        let event = reader
            .read_event()
            .map_err(|e| parse_failed(format!("SVG XML 解析失败：{e}")))?;
        let is_empty_event = matches!(&event, Event::Empty(_));
        match event {
            Event::Eof => break,
            Event::DocType(_) | Event::PI(_) | Event::Decl(_) => {
                // 丢弃声明/处理指令/DOCTYPE，避免实体扩展与外部引用。
                continue;
            }
            Event::Start(e) | Event::Empty(e) => {
                let local = local_lower(e.name().as_ref());
                if skip_depth > 0 {
                    if !is_empty_event {
                        skip_depth += 1;
                    }
                    continue;
                }
                if local == "script" || local == "foreignobject" {
                    stripped_scripts += 1;
                    if !is_empty_event {
                        skip_depth = 1;
                    }
                    continue;
                }
                if local == "style" {
                    let filtered = filter_attributes(&e, &mut stripped_scripts, &mut blocked_external);
                    if !is_empty_event {
                        style_state = Some((filtered, String::new(), false));
                    } else {
                        // 空的 <style/> 无害
                        let _ = writer.write_event(Event::Empty(filtered));
                    }
                    continue;
                }
                if local == "svg" {
                    root_seen = true;
                }
                let filtered = filter_attributes(&e, &mut stripped_scripts, &mut blocked_external);
                if !is_empty_event {
                    let _ = writer.write_event(Event::Start(filtered));
                } else {
                    let _ = writer.write_event(Event::Empty(filtered));
                }
            }
            Event::End(e) => {
                if skip_depth > 0 {
                    skip_depth -= 1;
                    continue;
                }
                let local = local_lower(e.name().as_ref());
                if local == "style" {
                    if let Some((start, css, _)) = style_state.take() {
                        let text = String::from_utf8_lossy(css.as_bytes()).into_owned();
                        if external_url_in_css(&text) {
                            blocked_external += 1;
                        } else {
                            let _ = writer.write_event(Event::Start(start));
                            if !text.is_empty() {
                                let _ = writer.write_event(Event::Text(BytesText::new(&text)));
                            }
                            let _ = writer.write_event(Event::End(BytesEnd::new("style")));
                        }
                    }
                    continue;
                }
                let _ = writer.write_event(Event::End(e));
            }
            Event::Text(e) => {
                if skip_depth > 0 {
                    continue;
                }
                if let Some((_, css, _)) = style_state.as_mut() {
                    css.push_str(&String::from_utf8_lossy(e.as_ref()));
                    continue;
                }
                let _ = writer.write_event(Event::Text(e));
            }
            Event::CData(e) => {
                if skip_depth > 0 {
                    continue;
                }
                if let Some((_, css, _)) = style_state.as_mut() {
                    css.push_str(&String::from_utf8_lossy(e.as_ref()));
                    continue;
                }
                let _ = writer.write_event(Event::CData(e));
            }
            Event::Comment(e) => {
                if skip_depth == 0 && style_state.is_none() {
                    let _ = writer.write_event(Event::Comment(e));
                }
            }
            Event::GeneralRef(e) => {
                if skip_depth == 0 && style_state.is_none() {
                    // 仅允许预定义实体；其他实体已由 DOCTYPE 丢弃导致无法解析。
                    let _ = writer.write_event(Event::GeneralRef(e));
                }
            }
        }
    }

    if skip_depth > 0 {
        return Err(parse_failed("SVG 存在未闭合的被移除元素"));
    }
    if !root_seen {
        return Err(parse_failed("SVG 缺少根 <svg> 元素"));
    }
    let out = String::from_utf8(writer.into_inner())
        .map_err(|_| parse_failed("SVG 净化输出不是有效 UTF-8"))?;
    Ok(SvgSanitizeResult {
        svg: out,
        stripped_scripts,
        blocked_external,
    })
}

/// 使用 usvg 解析已净化的 SVG（不启用系统字体，不解析外部资源）。
pub fn parse_svg_tree(sanitized: &str) -> Result<resvg::usvg::Tree, AppError> {
    let opt = resvg::usvg::Options::default();
    let resolvers = resvg::usvg::Resolvers::default();
    resvg::usvg::Tree::from_data(sanitized.as_bytes(), &opt, &resolvers)
        .map_err(|e| parse_failed(format!("SVG 解析失败：{e}")))
}

/// 将 usvg 树按 scale 栅格化为 PNG，输出单边 ≤ 8192。
pub fn render_tree_png(tree: &resvg::usvg::Tree, scale: f32) -> Result<Vec<u8>, AppError> {
    let size = tree.size();
    let mut scale = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let long = size.width().max(size.height());
    if long <= 0.0 {
        return Err(parse_failed("SVG 尺寸为 0"));
    }
    let max_scale = crate::MAX_SVG_RASTER_EDGE as f32 / long;
    if scale > max_scale {
        scale = max_scale;
    }
    let w = ((size.width() * scale).round().max(1.0) as u32).min(crate::MAX_SVG_RASTER_EDGE);
    let h = ((size.height() * scale).round().max(1.0) as u32).min(crate::MAX_SVG_RASTER_EDGE);
    if w == 0 || h == 0 {
        return Err(AppError::invalid_argument("SVG 栅格化输出尺寸为 0"));
    }
    let mut pixmap = resvg::tiny_skia::Pixmap::new(w, h)
        .ok_or_else(|| parse_failed("无法创建 SVG 栅格画布"))?;
    resvg::render(
        tree,
        resvg::tiny_skia::Transform::from_scale(scale, scale),
        &mut pixmap.as_mut(),
    );
    pixmap
        .encode_png()
        .map_err(|e| parse_failed(format!("SVG 栅格 PNG 编码失败：{e}")))
}
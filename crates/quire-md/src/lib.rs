//! Markdown / 纯文本的渲染与大纲抽取。
//!
//! 只负责「文本 → 安全 HTML」，不依赖 UI；前端把它塞进阅读区的排版样式里即可。
//!
//! Q08 起，正文与大纲来自**同一棵** comrak 解析树：
//! - ATX 与 Setext（下划线式）标题都会被收集；
//! - 标题文字取纯文本（`**第三章** 返程` → `第三章 返程`），不再残留 Markdown 标记；
//! - 每个标题由同一个 `Anchorizer` 分配稳定且唯一的 `id`（`h-…`，同名标题自动加 `-1` 后缀），
//!   大纲节点携带同一个 `id`，前端按 id 跳转而不是按标题文字找第一个匹配；
//! - 远程图片与外部链接不写入 `src` / `href`，默认禁止文档隐式加载网络资源。

use comrak::nodes::{NodeHeading, NodeValue};
use comrak::{Anchorizer, Arena, Options, format_html, parse_document};
use quire_core::OutlineNode;

pub mod text;
pub use text::{DecodedText, ENCODINGS, decode_text};

/// 标题锚点的统一前缀。
pub const HEADING_ID_PREFIX: &str = "h-";

fn options() -> Options<'static> {
    let mut opts = Options::default();
    opts.extension.strikethrough = true;
    opts.extension.table = true;
    opts.extension.autolink = true;
    opts.extension.tasklist = true;
    opts.extension.footnotes = true;
    opts.extension.description_lists = true;
    opts.extension.math_dollars = true;
    // 让 comrak 给每个标题写入 id（由同一个 Anchorizer 生成，同名自动去重）。
    opts.extension.header_id_prefix = Some(HEADING_ID_PREFIX.to_string());
    opts.extension.header_id_prefix_in_href = true;
    // 只读查看器：不允许原始 HTML 透传（comrak 默认会把 HTML 替换为注释）。
    opts.render.r#unsafe = false;
    opts
}

/// 一次渲染的完整结果：正文 HTML + 与之对应的大纲。
#[derive(Debug, Clone)]
pub struct RenderedMarkdown {
    pub html: String,
    pub outline: Vec<OutlineNode>,
    /// 被拦截（未写入 src）的远程图片数量。
    pub blocked_images: usize,
    /// 被拦截（未写入 href）的外部 / 本地相对链接数量。
    pub blocked_links: usize,
}

/// 把 Markdown 渲染为 HTML 片段并抽取大纲（同一棵解析树）。
pub fn render_document(markdown: &str) -> RenderedMarkdown {
    let opts = options();
    let arena = Arena::new();
    let root = parse_document(&arena, markdown, &opts);

    // 与 comrak 渲染器完全相同的遍历顺序：文档顺序（先序）收集所有 Heading。
    let mut anchorizer = Anchorizer::new();
    let mut outline = Vec::new();
    for node in root.descendants() {
        let NodeValue::Heading(NodeHeading { level, .. }) = node.data().value else {
            continue;
        };
        let raw_text = node.collect_text();
        let id = format!("{HEADING_ID_PREFIX}{}", anchorizer.anchorize(&raw_text));
        let title = collapse_whitespace(&raw_text);
        if title.is_empty() {
            // 空标题仍参与 anchorizer 计数（与渲染器一致），但不进大纲。
            continue;
        }
        outline.push(OutlineNode {
            title,
            level,
            id: Some(id),
            page: None,
            children: Vec::new(),
        });
    }

    let mut html = String::new();
    let _ = format_html(root, &opts, &mut html);
    let (html, blocked_images, blocked_links) = neutralize_remote_resources(&html);
    // 正文标题的可见文字与大纲标题采用同一套空白折叠规则，避免“大纲单空格、正文双空格”。
    let html = normalize_heading_text(&html);

    RenderedMarkdown {
        html,
        outline,
        blocked_images,
        blocked_links,
    }
}

/// 折叠 `<h1>`–`<h6>` 内可见文本的连续空白（标签与属性原样保留），
/// 使其与大纲 `collapse_whitespace` 的结果逐字一致。
fn normalize_heading_text(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut i = 0usize;
    while i < html.len() {
        if html.as_bytes()[i] != b'<' {
            let next = html[i..].find('<').map(|p| i + p).unwrap_or(html.len());
            out.push_str(&html[i..next]);
            i = next;
            continue;
        }
        let rest = &html[i..];
        let level = if rest.len() > 3
            && rest.as_bytes()[1] == b'h'
            && (b'1'..=b'6').contains(&rest.as_bytes()[2])
            && (rest.as_bytes()[3] == b'>' || rest.as_bytes()[3].is_ascii_whitespace())
        {
            Some(rest.as_bytes()[2] as char)
        } else {
            None
        };
        let Some(end) = find_tag_end(html, i) else {
            out.push_str(rest);
            break;
        };
        let Some(level) = level else {
            out.push_str(&html[i..=end]);
            i = end + 1;
            continue;
        };
        let close = format!("</h{level}>");
        let inner_start = end + 1;
        let Some(rel_close) = html[inner_start..].find(&close) else {
            out.push_str(&html[i..=end]);
            i = end + 1;
            continue;
        };
        let inner_end = inner_start + rel_close;
        out.push_str(&html[i..=end]);
        out.push_str(&collapse_html_heading(&html[inner_start..inner_end]));
        out.push_str(&close);
        i = inner_end + close.len();
    }
    out
}

fn collapse_html_heading(inner: &str) -> String {
    let mut out = String::with_capacity(inner.len());
    let mut has_text = false;
    let mut pending_space = false;
    let mut i = 0usize;
    while i < inner.len() {
        if inner.as_bytes()[i] == b'<' {
            if let Some(end) = find_tag_end(inner, i) {
                out.push_str(&inner[i..=end]);
                i = end + 1;
                continue;
            }
        }
        let ch = inner[i..].chars().next().unwrap();
        if ch.is_whitespace() {
            pending_space = true;
        } else {
            if pending_space && has_text {
                out.push(' ');
            }
            pending_space = false;
            has_text = true;
            out.push(ch);
        }
        i += ch.len_utf8();
    }
    out
}

/// 把 Markdown 渲染为 HTML 片段。
pub fn render(markdown: &str) -> String {
    render_document(markdown).html
}

/// 从 Markdown 里抽取标题大纲（与 [`render_document`] 的正文 id 一致）。
pub fn outline(markdown: &str) -> Vec<OutlineNode> {
    render_document(markdown).outline
}

fn collapse_whitespace(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// 把纯文本转义成可以放进 HTML 的最小安全片段（保留空白与换行）。
pub fn escape_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 16);
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

/* ------------------------------------------------------------------ */
/* 离线约束：改写远程资源与链接                                         */
/* ------------------------------------------------------------------ */

fn has_scheme(value: &str, scheme: &str) -> bool {
    value.len() >= scheme.len() && value[..scheme.len()].eq_ignore_ascii_case(scheme)
}

/// 是否是会离开本机 / 需要网络或文件协议的地址。
fn is_remote_or_file(value: &str) -> bool {
    let v = value.trim();
    if v.starts_with("//") {
        return true;
    }
    for scheme in [
        "http://", "https://", "ftp://", "ftps://", "ws://", "wss://", "file://",
    ] {
        if has_scheme(v, scheme) {
            return true;
        }
    }
    false
}

fn is_external_link(value: &str) -> bool {
    if is_remote_or_file(value) {
        return true;
    }
    for scheme in ["mailto:", "tel:"] {
        if has_scheme(value, scheme) {
            return true;
        }
    }
    false
}

/// 解析一个标签内的属性列表，保留原始属性名与原始值文本（已由 comrak 转义）。
fn parse_attrs(inner: &str) -> Vec<(String, Option<String>)> {
    let bytes = inner.as_bytes();
    let mut attrs = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && (bytes[i] as char).is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let name_start = i;
        while i < bytes.len()
            && !(bytes[i] as char).is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
        {
            i += 1;
        }
        let name = inner[name_start..i].to_string();
        if name.is_empty() {
            i += 1;
            continue;
        }
        while i < bytes.len() && (bytes[i] as char).is_ascii_whitespace() {
            i += 1;
        }
        if i < bytes.len() && bytes[i] == b'=' {
            i += 1;
            while i < bytes.len() && (bytes[i] as char).is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                i += 1;
                let value_start = i;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                let value = inner[value_start..i].to_string();
                if i < bytes.len() {
                    i += 1;
                }
                attrs.push((name, Some(value)));
            } else {
                let value_start = i;
                while i < bytes.len() && !(bytes[i] as char).is_ascii_whitespace() {
                    i += 1;
                }
                attrs.push((name, Some(inner[value_start..i].to_string())));
            }
        } else {
            attrs.push((name, None));
        }
    }
    attrs
}

fn find_tag_end(html: &str, start: usize) -> Option<usize> {
    let bytes = html.as_bytes();
    let mut quote: Option<u8> = None;
    let mut i = start;
    while i < bytes.len() {
        let b = bytes[i];
        match quote {
            Some(q) if b == q => quote = None,
            Some(_) => {}
            None if b == b'"' || b == b'\'' => quote = Some(b),
            None if b == b'>' => return Some(i),
            None => {}
        }
        i += 1;
    }
    None
}

/// 把远程图片的 `src` 改成 `data-remote-src`（浏览器不会为没有 src 的 img 发请求），
/// 把非 `#` 锚点的链接 `href` 改成 `data-external-href` / `data-local-href`，由前端在
/// 用户明确操作后再处理。返回 (新 HTML, 拦截图片数, 拦截链接数)。
pub fn neutralize_remote_resources(html: &str) -> (String, usize, usize) {
    let bytes = html.as_bytes();
    let mut out = String::with_capacity(html.len() + 64);
    let mut blocked_images = 0usize;
    let mut blocked_links = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] != b'<' {
            let next = html[i..].find('<').map(|p| i + p).unwrap_or(bytes.len());
            out.push_str(&html[i..next]);
            i = next;
            continue;
        }
        let rest = &html[i..];
        let tag_boundary = |after: &str| {
            after
                .chars()
                .next()
                .is_some_and(|c| c.is_ascii_whitespace() || c == '>' || c == '/')
        };
        let is_img = rest.starts_with("<img") && tag_boundary(&rest[4..]);
        let is_a = rest.starts_with("<a") && tag_boundary(&rest[2..]);
        if !is_img && !is_a {
            out.push('<');
            i += 1;
            continue;
        }
        let Some(end) = find_tag_end(html, i) else {
            out.push_str(&html[i..]);
            break;
        };
        let inner_start = i + if is_img { 4 } else { 2 };
        let mut inner = &html[inner_start..end];
        if let Some(stripped) = inner.strip_suffix('/') {
            inner = stripped;
        }
        let attrs = parse_attrs(inner);
        let mut rebuilt: Vec<(String, Option<String>)> = Vec::with_capacity(attrs.len() + 2);
        if is_img {
            let mut blocked = false;
            for (name, value) in attrs {
                if name.eq_ignore_ascii_case("src")
                    && value.as_deref().is_some_and(is_remote_or_file)
                {
                    rebuilt.push(("data-remote-src".into(), value));
                    blocked = true;
                } else {
                    rebuilt.push((name, value));
                }
            }
            if blocked {
                blocked_images += 1;
                rebuilt.push(("data-offline".into(), Some("blocked".into())));
            }
            out.push_str("<img");
            for (name, value) in rebuilt {
                match value {
                    Some(v) => {
                        out.push(' ');
                        out.push_str(&name);
                        out.push_str("=\"");
                        out.push_str(&v); // comrak 已转义，直接复用原值
                        out.push('"');
                    }
                    None => {
                        out.push(' ');
                        out.push_str(&name);
                    }
                }
            }
            out.push_str(" />");
        } else {
            let mut blocked_external = false;
            let mut blocked_local = false;
            for (name, value) in attrs {
                if name.eq_ignore_ascii_case("href") {
                    let v = value.as_deref().unwrap_or("");
                    if v.starts_with('#') {
                        rebuilt.push((name, value));
                    } else if is_external_link(v) {
                        rebuilt.push(("data-external-href".into(), value));
                        blocked_external = true;
                    } else if !v.is_empty() {
                        rebuilt.push(("data-local-href".into(), value));
                        blocked_local = true;
                    } else {
                        rebuilt.push((name, value));
                    }
                } else {
                    rebuilt.push((name, value));
                }
            }
            if blocked_external || blocked_local {
                blocked_links += 1;
                let class_name = if blocked_external {
                    "ext-link"
                } else {
                    "local-link"
                };
                let has_class = rebuilt.iter().any(|(n, _)| n == "class");
                if has_class {
                    for (n, v) in rebuilt.iter_mut() {
                        if n == "class" {
                            if let Some(existing) = v {
                                *existing = format!("{existing} {class_name}");
                            }
                        }
                    }
                } else {
                    rebuilt.push(("class".into(), Some(class_name.into())));
                }
                if blocked_external {
                    rebuilt.push(("rel".into(), Some("noopener noreferrer".into())));
                }
            }
            out.push_str("<a");
            for (name, value) in rebuilt {
                match value {
                    Some(v) => {
                        out.push(' ');
                        out.push_str(&name);
                        out.push_str("=\"");
                        out.push_str(&v); // comrak 已转义，直接复用原值
                        out.push('"');
                    }
                    None => {
                        out.push(' ');
                        out.push_str(&name);
                    }
                }
            }
            out.push('>');
        }
        i = end + 1;
    }
    (out, blocked_images, blocked_links)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_gfm_tables() {
        let html = render("| a | b |\n| - | - |\n| 1 | 2 |");
        assert!(html.contains("<table>"));
        assert!(html.contains("<td>1</td>"));
    }

    #[test]
    fn raw_html_is_not_passed_through() {
        let html = render("<script>alert(1)</script>\n\nhello");
        assert!(!html.contains("<script>"));
        assert!(html.contains("hello"));
    }

    #[test]
    fn outline_skips_code_fences_and_collects_headings() {
        let md = "# 标题一\n\n正文\n\n```bash\n# 这不是标题\n```\n\n## 小节 A\n### 小节 B\n";
        let nodes = outline(md);
        let got: Vec<(u8, &str)> = nodes.iter().map(|n| (n.level, n.title.as_str())).collect();
        assert_eq!(got, vec![(1, "标题一"), (2, "小节 A"), (3, "小节 B")]);
    }

    #[test]
    fn outline_and_html_share_ids_for_setext_and_formatted_headings() {
        // 对应审计样本 walk.md 的结构：7 个标题，其中两个同名“小结”和一个下划线式标题。
        let md = "# 城市漫步笔记\n\n## 第一章  山间\n\n### 小结\n\nA 标记\n\n## 第二章  湖畔\n\n### 小结\n\nB 标记\n\n休息地点\n--------\n\n## **第三章** 返程\n\n正文\n";
        let doc = render_document(md);
        let titles: Vec<&str> = doc.outline.iter().map(|n| n.title.as_str()).collect();
        assert_eq!(
            titles,
            vec![
                "城市漫步笔记",
                "第一章 山间",
                "小结",
                "第二章 湖畔",
                "小结",
                "休息地点",
                "第三章 返程"
            ],
            "大纲应包含 7 个标题，且去掉格式标记、合并多余空白"
        );
        assert!(doc.outline.iter().all(|n| !n.title.contains("**")));

        // 每个大纲节点都有唯一 id，且正文里恰好存在对应 id 的标题。
        let ids: Vec<String> = doc.outline.iter().map(|n| n.id.clone().unwrap()).collect();
        let mut unique = ids.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), 7, "7 个标题的 id 必须互不相同");
        for id in &ids {
            assert!(
                doc.html.contains(&format!("id=\"{id}\"")),
                "正文 HTML 缺少标题 id={id}: {}",
                doc.html
            );
        }
        // 第二个“小结”的 id 必须是 -1 后缀，跳转不会再落到第一章。
        assert_eq!(ids[2], "h-小结");
        assert_eq!(ids[4], "h-小结-1");
        // 正文里的粗体仍然保留，但标题纯文本已去掉标记。
        assert!(doc.html.contains("<strong>第三章</strong>"));
        // 正文标题的可见文字与大纲一致：双空格被折叠成单空格（回归 verify-cli outline/names）。
        assert!(doc.html.contains(">第一章 山间<a"), "正文标题空白未折叠: {}", doc.html);
        assert!(doc.html.contains(">第二章 湖畔<a"), "正文标题空白未折叠: {}", doc.html);
        assert!(!doc.html.contains(">第一章  山间<"));
        assert!(!doc.html.contains(">第二章  湖畔<"));
        let first_h2 = doc.html.split("<h2 ").nth(1).expect("应有两个 h2");
        let visible = first_h2.split('>').nth(1).unwrap().split("<a ").next().unwrap();
        assert_eq!(visible, "第一章 山间");
    }

    #[test]
    fn escapes_plain_text() {
        assert_eq!(
            escape_text("<b>&\"x\"</b>"),
            "&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;"
        );
    }

    #[test]
    fn remote_images_and_links_are_not_emitted_as_live_attributes() {
        let md =
            "![图](http://127.0.0.1:19437/quire-figure.png)\n\n[外链](https://example.com/a?b=1&c=2) [本地](notes/other.md) [锚点](#h-x)\n\n[ref][1]\n\n[1]: http://example.org/x\n";
        let doc = render_document(md);
        assert!(
            !doc.html.contains(" src=\"http"),
            "远程图片不能保留 src：{}",
            doc.html
        );
        assert!(doc.html.contains("data-remote-src=\"http://127.0.0.1:19437/quire-figure.png\""));
        assert!(
            !doc.html.contains(" href=\"https://"),
            "外链不能保留 href：{}",
            doc.html
        );
        assert!(doc.html.contains("data-external-href=\"https://example.com/a?b=1&amp;c=2\""));
        assert!(!doc.html.contains(" href=\"notes/other.md\""));
        assert!(doc.html.contains("data-local-href=\"notes/other.md\""));
        assert!(doc.html.contains("href=\"#h-x\""), "页内锚点应保留");
        assert!(doc.html.contains("data-external-href=\"http://example.org/x\""));
        assert!(doc.blocked_images >= 1);
        assert!(doc.blocked_links >= 3);
    }

    #[test]
    fn data_uri_images_stay_local_and_allowed() {
        let md = "![dot](data:image/gif;base64,R0lGODlhAQABAAAAACw=)";
        let doc = render_document(md);
        assert!(doc.html.contains("src=\"data:image/gif;base64,R0lGODlhAQABAAAAACw=\""));
        assert_eq!(doc.blocked_images, 0);
    }
}
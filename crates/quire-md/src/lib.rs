//! Markdown / 纯文本的渲染与大纲抽取。
//!
//! 只负责「文本 → 安全 HTML」，不依赖 UI；前端把它塞进阅读区的排版样式里即可。

use comrak::{markdown_to_html, Options};
use quire_core::OutlineNode;

fn options() -> Options<'static> {
    let mut opts = Options::default();
    opts.extension.strikethrough = true;
    opts.extension.table = true;
    opts.extension.autolink = true;
    opts.extension.tasklist = true;
    opts.extension.footnotes = true;
    opts.extension.description_lists = true;
    opts.extension.math_dollars = true;
    // 只读查看器：不允许原始 HTML 透传（comrak 默认会把 HTML 替换为注释）。
    opts.render.r#unsafe = false;
    opts
}

/// 把 Markdown 渲染为 HTML 片段。
pub fn render(markdown: &str) -> String {
    markdown_to_html(markdown, &options())
}

/// 从 Markdown 里抽取 ATX 标题，输出按出现顺序排列的扁平大纲。
///
/// 跳过围栏代码块（``` / ~~~）里的 `#` 注释。
pub fn outline(markdown: &str) -> Vec<OutlineNode> {
    let mut nodes = Vec::new();
    let mut fence: Option<&'static str> = None;

    for line in markdown.lines() {
        let trimmed = line.trim_start();
        if let Some(marker) = fence {
            if trimmed.starts_with(marker) {
                fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") {
            fence = Some("```");
            continue;
        }
        if trimmed.starts_with("~~~") {
            fence = Some("~~~");
            continue;
        }
        if !trimmed.starts_with('#') {
            continue;
        }
        let level = trimmed.chars().take_while(|c| *c == '#').count();
        if level == 0 || level > 6 {
            continue;
        }
        let rest = &trimmed[level..];
        if !rest.starts_with(' ') && !rest.starts_with('\t') {
            continue;
        }
        let title = rest.trim().trim_end_matches('#').trim();
        if title.is_empty() {
            continue;
        }
        nodes.push(OutlineNode {
            title: title.to_string(),
            level: level as u8,
            page: None,
            children: Vec::new(),
        });
    }
    nodes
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
        let got: Vec<(u8, &str)> = nodes
            .iter()
            .map(|n| (n.level, n.title.as_str()))
            .collect();
        assert_eq!(got, vec![(1, "标题一"), (2, "小节 A"), (3, "小节 B")]);
    }

    #[test]
    fn escapes_plain_text() {
        assert_eq!(escape_text("<b>&\"x\"</b>"), "&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;");
    }
}
//! 单文档摘录导出为 Markdown（对齐前端 2.2.2 格式，确定性输出：UTF-8 无 BOM、LF）。

use std::collections::HashSet;
use std::path::Path;

use quire_core::AppError;

use crate::annotations::Annotation;
use crate::anchor::Anchor;
use crate::atomic_file::atomic_write_checked;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq)]
pub struct MarkdownExport {
    pub text: String,
    pub annotation_count: usize,
}

/// IPC 返回结构（camelCase）：{ targetPath, annotationCount, bytes }。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub target_path: String,
    pub annotation_count: usize,
    pub bytes: usize,
}

pub struct ExportOptions<'a> {
    /// 文档标题（不含扩展名）。
    pub title: &'a str,
    /// 文件名（带扩展名），用于「来源」行。
    pub file_name: &'a str,
    /// pdf / markdown / text / docx / pptx / xlsx。
    pub kind: &'a str,
    /// `YYYY-MM-DD HH:MM`。
    pub export_time: &'a str,
    pub filtered: bool,
    pub ids: Option<&'a [String]>,
    /// 自定义分组名（例如 Markdown 最近上级标题）；返回 None 时用默认分组。
    pub group_for: Option<&'a dyn Fn(&Annotation) -> Option<String>>,
}

pub fn color_label(color: &str) -> &str {
    match color {
        "amber" => "暖琥珀",
        "mist" => "雾青蓝",
        "sage" => "鼠尾草绿",
        "lotus" => "淡藕粉",
        "blue" => "blue",
        "rose" => "rose",
        other => other,
    }
}

fn sort_key_of(a: &Annotation) -> String {
    a.anchor
        .as_ref()
        .map(|x| x.sort_key())
        .unwrap_or_else(|| "zzzz".to_string())
}

fn default_group(kind: &str, a: &Annotation, file_name: &str) -> String {
    match kind {
        "pdf" => {
            let page = match &a.anchor {
                Some(Anchor::Pdf { page, .. }) => *page,
                _ => a.page.unwrap_or(1),
            };
            format!("第 {page} 页")
        }
        "pptx" => {
            let idx = match &a.anchor {
                Some(Anchor::Pptx { slide_index, .. }) => *slide_index,
                _ => a.page.unwrap_or(1),
            };
            format!("幻灯片 {idx}")
        }
        "xlsx" => match &a.anchor {
            Some(Anchor::Xlsx { sheet_name, .. }) => sheet_name.clone(),
            _ => file_name.to_string(),
        },
        _ => file_name.to_string(),
    }
}

/// 纯函数：按当前批注集合生成 Markdown 文本（同一数据、同一 ids、同一时间输出字节一致）。
pub fn build_markdown(annotations: &[Annotation], opts: &ExportOptions<'_>) -> MarkdownExport {
    let mut sorted: Vec<&Annotation> = annotations.iter().collect();
    sorted.sort_by(|a, b| {
        sort_key_of(a)
            .cmp(&sort_key_of(b))
            .then_with(|| a.created_at.cmp(&b.created_at))
            .then_with(|| a.id.cmp(&b.id))
    });
    let filter: Option<HashSet<&str>> = opts
        .ids
        .map(|ids| ids.iter().map(|s| s.as_str()).collect());
    let selected: Vec<&Annotation> = sorted
        .into_iter()
        .filter(|a| filter.as_ref().map(|f| f.contains(a.id.as_str())).unwrap_or(true))
        .collect();

    let mut lines: Vec<String> = Vec::new();
    lines.push(format!("# 《{}》摘录", opts.title));
    if opts.filtered {
        lines.push("已按筛选导出".to_string());
    }
    lines.push(String::new());
    lines.push(format!(
        "> 来源：{} · 导出时间 {}",
        opts.file_name, opts.export_time
    ));
    lines.push(String::new());

    let mut current_group: Option<String> = None;
    for a in &selected {
        let group = opts
            .group_for
            .and_then(|f| f(a))
            .unwrap_or_else(|| default_group(opts.kind, a, opts.file_name));
        if current_group.as_deref() != Some(group.as_str()) {
            if current_group.is_some() && !lines.last().map(|l| l.is_empty()).unwrap_or(true) {
                lines.push(String::new());
            }
            lines.push(format!("## {group}"));
            lines.push(String::new());
            current_group = Some(group);
        }
        let quote = a.quote.replace('\n', "\n  ");
        lines.push(format!("- {}（{}）", quote, color_label(&a.color)));
        if let Some(note) = a.note.as_deref() {
            if !note.is_empty() {
                for (i, line) in note.split('\n').enumerate() {
                    if i == 0 {
                        lines.push(format!("  - 笔记：{line}"));
                    } else {
                        lines.push(format!("    {line}"));
                    }
                }
            }
        }
    }

    let mut text = lines.join("\n");
    if !text.ends_with('\n') {
        text.push('\n');
    }
    MarkdownExport {
        text,
        annotation_count: selected.len(),
    }
}

/// 生成并原子写出到 `target_path`；目标已存在且未允许覆盖时返回 TARGET_EXISTS。
pub fn export_markdown_to_file(
    annotations: &[Annotation],
    opts: &ExportOptions<'_>,
    target_path: &Path,
    overwrite_existing: bool,
) -> Result<ExportResult, AppError> {
    let built = build_markdown(annotations, opts);
    let bytes = built.text.as_bytes();
    atomic_write_checked(target_path, bytes, overwrite_existing)?;
    Ok(ExportResult {
        target_path: target_path.display().to_string(),
        annotation_count: built.annotation_count,
        bytes: bytes.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ann(id: &str, page: u32, quote: &str, color: &str, note: Option<&str>) -> Annotation {
        Annotation {
            id: id.into(),
            kind: "highlight".into(),
            color: color.into(),
            quote: quote.into(),
            quote_prefix: None,
            quote_suffix: None,
            note: note.map(|s| s.to_string()),
            page: Some(page),
            anchor: Some(Anchor::Pdf {
                page,
                rects: vec![[0.1, 0.2, 0.3, 0.05]],
                text_start: Some(10 * page),
                text_end: Some(10 * page + 4),
                rotation: Some(0),
            }),
            anchor_state: "ok".into(),
            orphaned: false,
            created_at: "2026-12-28T05:40:00.000Z".into(),
            updated_at: "2026-12-28T05:40:00.000Z".into(),
        }
    }

    #[test]
    fn pdf_markdown_matches_fixed_expected_bytes() {
        let annotations = vec![
            ann("b", 7, "另一条摘录", "mist", None),
            ann("a", 3, "摘录原文", "amber", Some("笔记内容")),
        ];
        let opts = ExportOptions {
            title: "文档标题",
            file_name: "文档标题.pdf",
            kind: "pdf",
            export_time: "2026-12-28 13:40",
            filtered: false,
            ids: None,
            group_for: None,
        };
        let out = build_markdown(&annotations, &opts);
        let expected = "# 《文档标题》摘录\n\n> 来源：文档标题.pdf · 导出时间 2026-12-28 13:40\n\n## 第 3 页\n\n- 摘录原文（暖琥珀）\n  - 笔记：笔记内容\n\n## 第 7 页\n\n- 另一条摘录（雾青蓝）\n";
        assert_eq!(out.text, expected);
        assert_eq!(out.annotation_count, 2);
        // 确定性：连续生成两次字节一致。
        let again = build_markdown(&annotations, &opts);
        assert_eq!(out.text.as_bytes(), again.text.as_bytes());
    }

    #[test]
    fn filtered_note_and_ids_filter_keep_document_order() {
        let annotations = vec![
            ann("a", 1, "第一", "amber", None),
            ann("b", 2, "第二", "sage", None),
        ];
        let ids = vec!["b".to_string(), "a".to_string()];
        let opts = ExportOptions {
            title: "标题",
            file_name: "标题.pdf",
            kind: "pdf",
            export_time: "2026-12-28 13:40",
            filtered: true,
            ids: Some(&ids),
            group_for: None,
        };
        let out = build_markdown(&annotations, &opts);
        assert!(out.text.contains("# 《标题》摘录\n已按筛选导出\n\n> 来源："));
        let pos_a = out.text.find("第一").unwrap();
        let pos_b = out.text.find("第二").unwrap();
        assert!(pos_a < pos_b, "按文档顺序输出");
        assert_eq!(out.annotation_count, 2);
    }

    #[test]
    fn legacy_colors_output_raw_code_and_other_kinds_group() {
        let mut a = ann("a", 1, "旧高亮", "rose", None);
        a.anchor = Some(Anchor::Pptx {
            slide_index: 4,
            shape_id: None,
            paragraph_index: None,
            char_start: None,
            char_end: None,
        });
        let opts = ExportOptions {
            title: "演示",
            file_name: "演示.pptx",
            kind: "pptx",
            export_time: "2026-12-28 13:40",
            filtered: false,
            ids: None,
            group_for: None,
        };
        let out = build_markdown(&[a], &opts);
        assert!(out.text.contains("## 幻灯片 4"));
        assert!(out.text.contains("- 旧高亮（rose）"));

        let x = Annotation {
            id: "x".into(),
            kind: "highlight".into(),
            color: "lotus".into(),
            quote: "单元格".into(),
            quote_prefix: None,
            quote_suffix: None,
            note: None,
            page: None,
            anchor: Some(Anchor::Xlsx {
                sheet_name: "销售明细".into(),
                sheet_index: 0,
                range: "A1:C5".into(),
            }),
            anchor_state: "ok".into(),
            orphaned: false,
            created_at: "2026-12-28T05:40:00.000Z".into(),
            updated_at: "2026-12-28T05:40:00.000Z".into(),
        };
        let opts = ExportOptions {
            title: "表格",
            file_name: "表格.xlsx",
            kind: "xlsx",
            export_time: "2026-12-28 13:40",
            filtered: false,
            ids: None,
            group_for: None,
        };
        let out = build_markdown(&[x], &opts);
        assert!(out.text.contains("## 销售明细"));
        assert!(out.text.contains("（淡藕粉）"));
    }
}
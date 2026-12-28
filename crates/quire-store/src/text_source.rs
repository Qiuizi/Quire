//! 索引文本单元：MD / TXT 按段落（Markdown 按最近上级标题分段）切块；
//! 其他格式（PDF 按页、Office 按段落 / 幻灯片 / 工作表）由 src-tauri 侧构造同构的 `TextUnit`。

use quire_core::AppError;
use quire_office_meta::epub::{epub_chapters_text, parse_epub};
use quire_office_meta::{extract_office_text_with_truncation, OfficeLimits};

use crate::anchor::Anchor;

/// 一个可检索文本单元 = 一个 chunk。
#[derive(Debug, Clone, PartialEq)]
pub struct TextUnit {
    /// 位置类型，如 `section:第三章`、`section:`、`page`、`slide`、`sheet:销售明细`、`paragraph`。
    pub unit_kind: String,
    /// 0 基序号（段落序号 / 页序号 / 幻灯片序号 / 工作表序号）。
    pub unit_index: u32,
    /// 结构化锚点（序列化后的 JSON）。
    pub locator: serde_json::Value,
    pub body: String,
    /// PDF 兜底文本层：只能定位到页。
    pub page_only: bool,
}

pub fn char_count(text: &str) -> usize {
    text.chars().count()
}

fn line_col_at(text: &str, char_idx: usize) -> (u32, u32) {
    let mut line = 1u32;
    let mut col = 1u32;
    for (i, ch) in text.chars().enumerate() {
        if i >= char_idx {
            break;
        }
        if ch == '\n' {
            line += 1;
            col = 1;
        } else {
            col += 1;
        }
    }
    (line, col)
}

/// 由全文 char 偏移构造文本锚点（basis = "source"）。
pub fn text_anchor_from_offsets(text: &str, start_char: usize, end_char: usize) -> Anchor {
    let (line_start, col_start) = line_col_at(text, start_char);
    let (line_end, col_end) = line_col_at(text, end_char);
    Anchor::Text {
        line_start,
        col_start,
        line_end,
        col_end,
        char_start: Some(start_char as u32),
        char_end: Some(end_char as u32),
        basis: "source".into(),
    }
}

fn markdown_heading(line: &str) -> Option<String> {
    let trimmed = line.trim_start();
    let hashes = trimmed.chars().take_while(|c| *c == '#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let rest = &trimmed[hashes..];
    if !(rest.starts_with(' ') || rest.starts_with('\t')) {
        return None;
    }
    let title = rest.trim().trim_end_matches('#').trim();
    if title.is_empty() {
        None
    } else {
        Some(title.to_string())
    }
}

const MAX_CHUNK_CHARS: usize = 1500;

struct ChunkDraft {
    start: usize,
    end: usize,
    heading: String,
    body: String,
}

/// 把 Markdown / 纯文本切成检索块（见 [`text_units_from_plain`]）。
/// - Markdown：按空行分段，标题行切换 `section:<标题>` 分组；标题本身也作为可检索文本；
/// - TXT：按空行分段，`section:`（正文）；
/// - 超长段落按 1500 字符硬切。
pub fn text_units_from_plain(kind: &str, text: &str) -> Vec<TextUnit> {
    let markdown = kind == "markdown";
    let mut drafts: Vec<ChunkDraft> = Vec::new();
    let mut heading = String::new();

    let mut line_start = 0usize;
    let mut para_start: Option<usize> = None;
    let mut para_end = 0usize;
    let mut para_text = String::new();

    let flush_para = |drafts: &mut Vec<ChunkDraft>,
                      para_start: &mut Option<usize>,
                      para_end: &mut usize,
                      para_text: &mut String,
                      heading: &str| {
        let start = match *para_start {
            Some(s) => s,
            None => return,
        };
        let body = para_text.trim_end_matches('\n').to_string();
        let end = *para_end;
        *para_start = None;
        *para_text = String::new();
        if body.trim().is_empty() {
            return;
        }
        // 超长段落按字符边界切块。
        let chars: Vec<char> = body.chars().collect();
        if chars.len() <= MAX_CHUNK_CHARS {
            drafts.push(ChunkDraft {
                start,
                end,
                heading: heading.to_string(),
                body,
            });
        } else {
            let mut offset = 0usize;
            while offset < chars.len() {
                let take = MAX_CHUNK_CHARS.min(chars.len() - offset);
                let piece: String = chars[offset..offset + take].iter().collect();
                drafts.push(ChunkDraft {
                    start: start + offset,
                    end: start + offset + take,
                    heading: heading.to_string(),
                    body: piece,
                });
                offset += take;
            }
        }
    };

    for line in text.split_inclusive('\n') {
        let line_chars = line.chars().count();
        let content = line.trim_end_matches(['\n', '\r']);
        let start = line_start;
        let trimmed = content.trim();

        if markdown {
            if let Some(title) = markdown_heading(content) {
                flush_para(
                    &mut drafts,
                    &mut para_start,
                    &mut para_end,
                    &mut para_text,
                    &heading,
                );
                heading = title.clone();
                drafts.push(ChunkDraft {
                    start,
                    end: start + content.chars().count(),
                    heading: heading.clone(),
                    body: content.trim().to_string(),
                });
                line_start += line_chars;
                continue;
            }
        }

        if trimmed.is_empty() {
            flush_para(
                &mut drafts,
                &mut para_start,
                &mut para_end,
                &mut para_text,
                &heading,
            );
        } else {
            if para_start.is_none() {
                para_start = Some(start);
            }
            para_text.push_str(content);
            para_text.push('\n');
            para_end = start + content.chars().count();
        }
        line_start += line_chars;
    }
    flush_para(
        &mut drafts,
        &mut para_start,
        &mut para_end,
        &mut para_text,
        &heading,
    );

    drafts
        .into_iter()
        .enumerate()
        .map(|(i, d)| {
            let unit_kind = if markdown && !d.heading.is_empty() {
                format!("section:{}", d.heading)
            } else {
                "section:".to_string()
            };
            let anchor = text_anchor_from_offsets(text, d.start, d.end);
            TextUnit {
                unit_kind,
                unit_index: i as u32,
                locator: serde_json::to_value(anchor).unwrap_or(serde_json::Value::Null),
                body: d.body,
                page_only: false,
            }
        })
        .collect()
}

/// Office 文档（DOCX / PPTX / XLSX）→ 索引文本单元：只读抽取，锚点为对应 Office 锚点。
/// 抽取失败 / 超过安全上限时返回类型化 `AppError`（PARSE_FAILED / BUDGET_EXCEEDED / INVALID_ARGUMENT）。
pub fn text_units_from_office(kind: &str, bytes: &[u8]) -> Result<Vec<TextUnit>, AppError> {
    let (units, _truncated) =
        extract_office_text_with_truncation(bytes, kind, &OfficeLimits::default())?;
    Ok(units
        .into_iter()
        .map(|u| TextUnit {
            unit_kind: u.unit_kind,
            unit_index: u.unit_index,
            locator: u.locator,
            body: u.body,
            page_only: false,
        })
        .collect())
}

/// Office 文档纯文本（段落 / 幻灯片 / 表格行按换行拼接），供重新锚定按 quote 匹配。
pub fn office_plain_text(kind: &str, bytes: &[u8]) -> Result<String, AppError> {
    let (units, _truncated) =
        extract_office_text_with_truncation(bytes, kind, &OfficeLimits::default())?;
    Ok(units
        .into_iter()
        .map(|u| u.body)
        .collect::<Vec<_>>()
        .join("\n"))
}

/// EPUB 文档 → 索引文本单元：按 spine 顺序、章节内按段落分块，locator 为 [`Anchor::Epub`]。
pub fn text_units_from_epub(bytes: &[u8]) -> Result<Vec<TextUnit>, AppError> {
    const EPUB_CHUNK_CHARS: usize = 1200;
    let limits = OfficeLimits::default();
    let chapters = epub_chapters_text(bytes, &limits)?;
    let mut units: Vec<TextUnit> = Vec::new();
    let mut unit_index = 0u32;
    for (spine_index, href, title, text) in chapters {
        let mut offset = 0usize;
        let mut para_start = 0usize;
        let mut para_end = 0usize;
        let mut para_chars = 0usize;
        let mut para_body = String::new();
        let mut push_unit = |start: usize,
                             end: usize,
                             body: String,
                             units: &mut Vec<TextUnit>,
                             unit_index: &mut u32| {
            let anchor = Anchor::Epub {
                spine_index,
                href: href.clone(),
                char_start: Some(start as u32),
                char_end: Some(end as u32),
                element_path: None,
            };
            units.push(TextUnit {
                unit_kind: format!("chapter:{title}"),
                unit_index: *unit_index,
                locator: serde_json::to_value(anchor).unwrap_or(serde_json::Value::Null),
                body,
                page_only: false,
            });
            *unit_index += 1;
        };
        for line in text.split_inclusive('\n') {
            let content = line.trim_end_matches('\n');
            let line_chars = line.chars().count();
            let content_chars = content.chars().count();
            if content.trim().is_empty() {
                offset += line_chars;
                continue;
            }
            if para_body.is_empty() {
                if content_chars > EPUB_CHUNK_CHARS {
                    let chars: Vec<char> = content.chars().collect();
                    let mut local = 0usize;
                    while local < chars.len() {
                        let take = EPUB_CHUNK_CHARS.min(chars.len() - local);
                        let piece: String = chars[local..local + take].iter().collect();
                        push_unit(
                            offset + local,
                            offset + local + take,
                            piece,
                            &mut units,
                            &mut unit_index,
                        );
                        local += take;
                    }
                    offset += line_chars;
                    continue;
                }
                para_start = offset;
                para_end = offset + content_chars;
                para_chars = content_chars;
                para_body.push_str(content);
            } else if para_chars + 1 + content_chars <= EPUB_CHUNK_CHARS {
                para_body.push('\n');
                para_body.push_str(content);
                para_chars += 1 + content_chars;
                para_end = offset + content_chars;
            } else {
                push_unit(
                    para_start,
                    para_end,
                    std::mem::take(&mut para_body),
                    &mut units,
                    &mut unit_index,
                );
                para_chars = 0;
                if content_chars > EPUB_CHUNK_CHARS {
                    let chars: Vec<char> = content.chars().collect();
                    let mut local = 0usize;
                    while local < chars.len() {
                        let take = EPUB_CHUNK_CHARS.min(chars.len() - local);
                        let piece: String = chars[local..local + take].iter().collect();
                        push_unit(
                            offset + local,
                            offset + local + take,
                            piece,
                            &mut units,
                            &mut unit_index,
                        );
                        local += take;
                    }
                    para_body.clear();
                } else {
                    para_start = offset;
                    para_end = offset + content_chars;
                    para_chars = content_chars;
                    para_body.push_str(content);
                }
            }
            offset += line_chars;
        }
        if !para_body.trim().is_empty() {
            push_unit(
                para_start,
                para_end,
                para_body,
                &mut units,
                &mut unit_index,
            );
        }
    }
    Ok(units)
}

/// EPUB 纯文本（章节间空行拼接），供重新锚定按 quote 匹配。
pub fn epub_plain_text(bytes: &[u8]) -> Result<String, AppError> {
    let chapters = epub_chapters_text(bytes, &OfficeLimits::default())?;
    Ok(chapters
        .into_iter()
        .map(|(_, _, _, text)| text)
        .collect::<Vec<_>>()
        .join("\n\n"))
}

/// 按 spine 顺序返回 `(spineIndex, href, text)`，供 EpubAnchor 重新锚定。
pub fn epub_reanchor_chapters(bytes: &[u8]) -> Result<Vec<(u32, String, String)>, AppError> {
    let chapters = epub_chapters_text(bytes, &OfficeLimits::default())?;
    Ok(chapters
        .into_iter()
        .map(|(idx, href, _title, text)| (idx, href, text))
        .collect())
}

/// 按 spine 顺序返回章节标题（优先 NAV/NCX 标题，否则「第 N 章」）。
pub fn epub_chapter_titles(bytes: &[u8]) -> Result<Vec<String>, AppError> {
    let book = parse_epub(bytes, &OfficeLimits::default())?;
    Ok(book
        .spine
        .iter()
        .enumerate()
        .map(|(i, s)| {
            s.title
                .clone()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| format!("第 {} 章", i + 1))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_chunks_carry_section_heading_and_text_anchor() {
        let text = "# 第一章 绪论\n\n这是第一章的正文，讨论全文检索。\n\n## 1.2 方法\n\n这里是方法段落，也提到全文检索。\n";
        let units = text_units_from_plain("markdown", text);
        assert_eq!(units.len(), 4, "两个标题 + 两个段落: {units:?}");
        assert_eq!(units[0].unit_kind, "section:第一章 绪论");
        assert_eq!(units[1].unit_kind, "section:第一章 绪论");
        assert!(units[1].body.contains("讨论全文检索"));
        assert_eq!(units[2].unit_kind, "section:1.2 方法");
        assert!(units[2].body.starts_with("## 1.2 方法"));
        assert_eq!(units[3].unit_kind, "section:1.2 方法");
        assert!(units[3].body.contains("也提到全文检索"));

        let locator = units[1].locator.clone();
        let anchor: Anchor = serde_json::from_value(locator).unwrap();
        match anchor {
            Anchor::Text {
                line_start,
                char_start,
                char_end,
                ..
            } => {
                assert_eq!(line_start, 3);
                let s = text[..text.find("这是第一章").unwrap()].chars().count();
                assert_eq!(char_start, Some(s as u32));
                assert_eq!(char_end.unwrap() as usize - char_start.unwrap() as usize, units[1].body.chars().count());
            }
            _ => panic!(),
        }
    }

    #[test]
    fn txt_chunks_and_long_paragraph_split() {
        let long = "字".repeat(3200);
        let text = format!("第一段内容。\n\n{long}\n\n最后一段。");
        let units = text_units_from_plain("text", &text);
        assert_eq!(units.len(), 5, "首段 + 3200 字切成 1500/1500/200 + 尾段");
        assert_eq!(units[0].unit_kind, "section:");
        assert_eq!(units[0].body, "第一段内容。");
        assert_eq!(units[1].body.chars().count(), 1500);
        assert_eq!(units[2].body.chars().count(), 1500);
        assert_eq!(units[3].body.chars().count(), 200);
        assert_eq!(units[4].body, "最后一段。");
        // 每块锚点 start 与 body 起始位置一致。
        let a: Anchor = serde_json::from_value(units[2].locator.clone()).unwrap();
        match a {
            Anchor::Text { char_start, .. } => {
                let expected = text[..text.find(&"字".repeat(1500)).unwrap()].chars().count() + 1500;
                assert_eq!(char_start, Some(expected as u32));
            }
            _ => panic!(),
        }
    }

    #[test]
    fn empty_text_has_no_units() {
        assert!(text_units_from_plain("text", "   \n\n  ").is_empty());
        assert!(text_units_from_plain("markdown", "").is_empty());
    }
}
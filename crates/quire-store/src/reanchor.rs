//! 重新锚定：内容哈希变化后，优先 quote 精确查找，再在原位置附近模糊匹配；
//! 找不到标记 orphaned，永不删除批注。

use crate::anchor::Anchor;

#[derive(Debug, Clone, PartialEq)]
pub struct ReanchorOutcome {
    pub anchor: Option<Anchor>,
    pub state: &'static str,
}

fn char_offset_at_byte(text: &str, byte_idx: usize) -> usize {
    text[..byte_idx].chars().count()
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

fn offset_from_line_col(text: &str, line: u32, col: u32) -> usize {
    let mut cur_line = 1u32;
    let mut line_start = 0usize;
    let total = text.chars().count();
    for (i, ch) in text.chars().enumerate() {
        if cur_line == line {
            return (line_start + col.saturating_sub(1) as usize).min(total);
        }
        if ch == '\n' {
            cur_line += 1;
            line_start = i + 1;
        }
    }
    if cur_line == line {
        (line_start + col.saturating_sub(1) as usize).min(total)
    } else {
        total
    }
}

fn anchor_original_offset(anchor: &Anchor, text: &str) -> usize {
    match anchor {
        Anchor::Text {
            char_start: Some(c),
            ..
        } => (*c as usize).min(text.chars().count()),
        Anchor::Text {
            line_start,
            col_start,
            ..
        } => offset_from_line_col(text, *line_start, *col_start),
        _ => 0,
    }
}

fn text_anchor_from_offsets(text: &str, start: usize, end: usize) -> Anchor {
    let (line_start, col_start) = line_col_at(text, start);
    let (line_end, col_end) = line_col_at(text, end);
    Anchor::Text {
        line_start,
        col_start,
        line_end,
        col_end,
        char_start: Some(start as u32),
        char_end: Some(end as u32),
        basis: "source".into(),
    }
}

/// 精确查找：返回所有命中的 `(byte_start, char_start)`。
fn find_exact(text: &str, quote: &str) -> Vec<(usize, usize)> {
    if quote.is_empty() {
        return Vec::new();
    }
    text.match_indices(quote)
        .map(|(byte_idx, _)| (byte_idx, char_offset_at_byte(text, byte_idx)))
        .collect()
}

fn pick_best_match(
    text: &str,
    quote: &str,
    prefix: Option<&str>,
    suffix: Option<&str>,
    original: usize,
) -> Option<(usize, usize)> {
    let matches = find_exact(text, quote);
    if matches.is_empty() {
        return None;
    }
    let mut scored: Vec<(i32, usize, usize, usize)> = matches
        .into_iter()
        .map(|(byte_idx, char_idx)| {
            let mut score = 0i32;
            if let Some(p) = prefix {
                if !p.is_empty() && text[..byte_idx].ends_with(p) {
                    score += 2;
                }
            }
            if let Some(s) = suffix {
                if !s.is_empty() && text[byte_idx + quote.len()..].starts_with(s) {
                    score += 2;
                }
            }
            let distance = char_idx.abs_diff(original);
            (score, distance, char_idx, char_idx + quote.chars().count())
        })
        .collect();
    // 分数高优先，其次离原位置近，最后取最早出现。
    scored.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    let best = scored[0];
    Some((best.2, best.3))
}

/// 归一化（去掉空白与零宽字符）并记录每个字符的原始 char 下标。
fn normalized_with_map(s: &str) -> Vec<(char, usize)> {
    s.chars()
        .enumerate()
        .filter(|(_, ch)| !ch.is_whitespace() && *ch != '\u{200b}' && *ch != '\u{feff}')
        .map(|(i, ch)| (ch, i))
        .collect()
}

/// 在原位置附近窗口做忽略空白的模糊匹配。
fn fuzzy_near(text: &str, quote: &str, original: usize) -> Option<(usize, usize)> {
    let q: Vec<char> = normalized_with_map(quote).into_iter().map(|(c, _)| c).collect();
    if q.is_empty() {
        return None;
    }
    let total = text.chars().count();
    let quote_len = quote.chars().count();
    let win_start = original.saturating_sub(300);
    let win_end = (original + quote_len + 300).min(total);
    let window: String = text
        .chars()
        .skip(win_start)
        .take(win_end.saturating_sub(win_start))
        .collect();
    let norm = normalized_with_map(&window);
    if norm.len() < q.len() {
        return None;
    }
    for start in 0..=(norm.len() - q.len()) {
        if norm[start..start + q.len()]
            .iter()
            .zip(q.iter())
            .all(|((c, _), qc)| c == qc)
        {
            let orig_start = win_start + norm[start].1;
            let orig_end = win_start + norm[start + q.len() - 1].1 + 1;
            return Some((orig_start, orig_end));
        }
    }
    None
}

/// Markdown / TXT 文档重新锚定。
pub fn reanchor_text(
    anchor: &Anchor,
    quote: &str,
    prefix: Option<&str>,
    suffix: Option<&str>,
    new_text: &str,
) -> ReanchorOutcome {
    if !matches!(anchor, Anchor::Text { .. }) {
        return ReanchorOutcome {
            anchor: Some(anchor.clone()),
            state: "ok",
        };
    }
    if quote.trim().is_empty() {
        return ReanchorOutcome {
            anchor: Some(anchor.clone()),
            state: "orphaned",
        };
    }
    let original = anchor_original_offset(anchor, new_text);
    if let Some((start, end)) = pick_best_match(new_text, quote, prefix, suffix, original) {
        return ReanchorOutcome {
            anchor: Some(text_anchor_from_offsets(new_text, start, end)),
            state: "reanchored",
        };
    }
    if let Some((start, end)) = fuzzy_near(new_text, quote, original) {
        return ReanchorOutcome {
            anchor: Some(text_anchor_from_offsets(new_text, start, end)),
            state: "reanchored",
        };
    }
    ReanchorOutcome {
        anchor: Some(anchor.clone()),
        state: "orphaned",
    }
}

/// PDF 文档重新锚定：原页优先，其次在其他页查找 quote。
pub fn reanchor_pdf(
    anchor: &Anchor,
    quote: &str,
    prefix: Option<&str>,
    suffix: Option<&str>,
    pages: &[String],
) -> ReanchorOutcome {
    let Anchor::Pdf {
        page,
        rects,
        rotation,
        text_start,
        ..
    } = anchor
    else {
        return ReanchorOutcome {
            anchor: Some(anchor.clone()),
            state: "ok",
        };
    };
    if quote.trim().is_empty() || pages.is_empty() {
        return ReanchorOutcome {
            anchor: Some(anchor.clone()),
            state: "orphaned",
        };
    }
    let page_idx = (*page as usize).saturating_sub(1);
    if let Some(page_text) = pages.get(page_idx) {
        let original = text_start.unwrap_or(0) as usize;
        let found = pick_best_match(page_text, quote, prefix, suffix, original)
            .or_else(|| fuzzy_near(page_text, quote, original));
        if let Some((start, end)) = found {
            return ReanchorOutcome {
                anchor: Some(Anchor::Pdf {
                    page: *page,
                    rects: rects.clone(),
                    text_start: Some(start as u32),
                    text_end: Some(end as u32),
                    rotation: *rotation,
                }),
                state: "reanchored",
            };
        }
    }
    // 其他页：按离原页由近到远查找。
    let mut order: Vec<usize> = (0..pages.len()).filter(|i| *i != page_idx).collect();
    order.sort_by_key(|i| i.abs_diff(page_idx));
    for i in order {
        if let Some((start, _end)) = pick_best_match(&pages[i], quote, prefix, suffix, 0) {
            return ReanchorOutcome {
                anchor: Some(Anchor::Pdf {
                    page: (i + 1) as u32,
                    rects: Vec::new(),
                    text_start: Some(start as u32),
                    text_end: Some((start + quote.chars().count()) as u32),
                    rotation: *rotation,
                }),
                state: "reanchored",
            };
        }
    }
    ReanchorOutcome {
        anchor: Some(anchor.clone()),
        state: "orphaned",
    }
}

/// Office 文档重新锚定：T3 起传入抽取文本；无文本可判断时返回 None（保持原状态）。
pub fn reanchor_office(
    anchor: &Anchor,
    quote: &str,
    extracted_text: Option<&str>,
) -> Option<ReanchorOutcome> {
    if matches!(anchor, Anchor::Text { .. } | Anchor::Pdf { .. }) {
        return None;
    }
    let text = extracted_text?;
    if !quote.trim().is_empty() && text.contains(quote) {
        Some(ReanchorOutcome {
            anchor: Some(anchor.clone()),
            state: "reanchored",
        })
    } else {
        Some(ReanchorOutcome {
            anchor: Some(anchor.clone()),
            state: "orphaned",
        })
    }
}

/// EPUB 文档重新锚定：原章节优先，其次按离原章节由近到远查找 quote。
/// `chapters` 为 `(spineIndex, href, 章节纯文本)`，按 spine 顺序排列。
pub fn reanchor_epub(
    anchor: &Anchor,
    quote: &str,
    prefix: Option<&str>,
    suffix: Option<&str>,
    chapters: &[(u32, String, String)],
) -> Option<ReanchorOutcome> {
    let Anchor::Epub {
        spine_index,
        href,
        char_start,
        element_path,
        ..
    } = anchor
    else {
        return None;
    };
    if quote.trim().is_empty() || chapters.is_empty() {
        return Some(ReanchorOutcome {
            anchor: Some(anchor.clone()),
            state: "orphaned",
        });
    }
    let find_in_chapter = |chapter_text: &str, original: usize| -> Option<(usize, usize)> {
        pick_best_match(chapter_text, quote, prefix, suffix, original)
            .or_else(|| fuzzy_near(chapter_text, quote, original))
    };
    if let Some((idx, ch_href, ch_text)) = chapters
        .iter()
        .find(|(idx, ch_href, _)| idx == spine_index || ch_href == href)
    {
        let original = char_start.unwrap_or(0) as usize;
        if let Some((start, end)) = find_in_chapter(ch_text, original) {
            return Some(ReanchorOutcome {
                anchor: Some(Anchor::Epub {
                    spine_index: *idx,
                    href: ch_href.clone(),
                    char_start: Some(start as u32),
                    char_end: Some(end as u32),
                    element_path: element_path.clone(),
                }),
                state: "reanchored",
            });
        }
    }
    let mut order: Vec<usize> = (0..chapters.len())
        .filter(|i| &chapters[*i].0 != spine_index)
        .collect();
    order.sort_by_key(|i| chapters[*i].0.abs_diff(*spine_index));
    for i in order {
        let (idx, ch_href, ch_text) = &chapters[i];
        if let Some((start, end)) = pick_best_match(ch_text, quote, prefix, suffix, 0)
            .or_else(|| fuzzy_near(ch_text, quote, 0))
        {
            return Some(ReanchorOutcome {
                anchor: Some(Anchor::Epub {
                    spine_index: *idx,
                    href: ch_href.clone(),
                    char_start: Some(start as u32),
                    char_end: Some(end as u32),
                    element_path: None,
                }),
                state: "reanchored",
            });
        }
    }
    Some(ReanchorOutcome {
        anchor: Some(anchor.clone()),
        state: "orphaned",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text_anchor(line_start: u32, col_start: u32, line_end: u32, col_end: u32, cs: u32, ce: u32) -> Anchor {
        Anchor::Text {
            line_start,
            col_start,
            line_end,
            col_end,
            char_start: Some(cs),
            char_end: Some(ce),
            basis: "source".into(),
        }
    }

    #[test]
    fn quote_found_updates_position() {
        let old = "第一段\n这里有一段重要的摘录文字。\n结尾";
        let new = "新增的开头一行。\n第一段\n这里有一段重要的摘录文字。\n结尾\n更多";
        let anchor = text_anchor(2, 6, 2, 12, 10, 16);
        let out = reanchor_text(&anchor, "重要的摘录文字", None, None, new);
        assert_eq!(out.state, "reanchored");
        match out.anchor.unwrap() {
            Anchor::Text {
                line_start,
                col_start,
                char_start,
                char_end,
                ..
            } => {
                let expected_start = new.chars().position(|_| false);
                let _ = expected_start;
                let start = new[..new.find("重要的摘录文字").unwrap()].chars().count();
                assert_eq!(char_start, Some(start as u32));
                assert_eq!(char_end, Some((start + 7) as u32));
                assert_eq!(line_start, 3);
                assert_eq!(col_start, 6);
            }
            other => panic!("unexpected anchor {other:?}"),
        }
        let _ = old;
    }

    #[test]
    fn quote_deleted_becomes_orphaned_and_keeps_anchor() {
        let anchor = text_anchor(1, 1, 1, 4, 0, 4);
        let out = reanchor_text(&anchor, "被删掉的句子", None, None, "完全不同的内容");
        assert_eq!(out.state, "orphaned");
        assert_eq!(out.anchor, Some(anchor));
    }

    #[test]
    fn prefix_suffix_disambiguates_multiple_hits() {
        let text = "甲说：好的。\n乙说：好的。";
        let anchor = text_anchor(2, 5, 2, 7, 10, 12);
        let out = reanchor_text(&anchor, "好的", Some("乙说："), Some("。"), text);
        assert_eq!(out.state, "reanchored");
        match out.anchor.unwrap() {
            Anchor::Text { line_start, char_start, .. } => {
                assert_eq!(line_start, 2);
                assert_eq!(char_start, Some(10));
            }
            _ => panic!(),
        }
    }

    #[test]
    fn fuzzy_match_tolerates_whitespace_changes() {
        let anchor = text_anchor(1, 1, 1, 1, 0, 0);
        let out = reanchor_text(&anchor, "全文检索 引擎", None, None, "前言\n全文检索\n引擎 很强大");
        assert_eq!(out.state, "reanchored");
        match out.anchor.unwrap() {
            Anchor::Text { char_start, char_end, .. } => {
                assert_eq!(char_start, Some(3));
                assert_eq!(char_end, Some(10));
            }
            _ => panic!(),
        }
    }

    #[test]
    fn pdf_reanchor_keeps_rects_on_same_page_and_moves_page_otherwise() {
        let anchor = Anchor::Pdf {
            page: 1,
            rects: vec![[0.1, 0.1, 0.2, 0.05]],
            text_start: Some(2),
            text_end: Some(6),
            rotation: Some(0),
        };
        let pages = vec!["xx重要摘录yy".to_string(), "另一页也有重要摘录".to_string()];
        let same = reanchor_pdf(&anchor, "重要摘录", None, None, &pages);
        assert_eq!(same.state, "reanchored");
        match same.anchor.unwrap() {
            Anchor::Pdf { page, rects, text_start, .. } => {
                assert_eq!(page, 1);
                assert_eq!(rects, vec![[0.1, 0.1, 0.2, 0.05]]);
                assert_eq!(text_start, Some(2));
            }
            _ => panic!(),
        }
        let moved_pages = vec!["没有那句话".to_string(), "另一页也有重要摘录".to_string()];
        let moved = reanchor_pdf(&anchor, "重要摘录", None, None, &moved_pages);
        assert_eq!(moved.state, "reanchored");
        match moved.anchor.unwrap() {
            Anchor::Pdf { page, rects, text_start, .. } => {
                assert_eq!(page, 2);
                assert!(rects.is_empty());
                assert_eq!(text_start, Some(5));
            }
            _ => panic!(),
        }
        let gone = reanchor_pdf(&anchor, "彻底消失", None, None, &moved_pages);
        assert_eq!(gone.state, "orphaned");
    }
}
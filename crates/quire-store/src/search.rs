//! 检索结果结构（IPC 契约）、纯文本匹配 / 摘要，以及高亮定位辅助。

use quire_core::AppError;
use serde::{Deserialize, Serialize};

use crate::anchor::{parse_anchor, Anchor};
use crate::cjk_terms::is_cjk;

/* ------------------------------ 契约结构 ------------------------------ */

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentHit {
    pub doc_key: String,
    pub path: String,
    pub title: String,
    pub kind: String,
    pub last_opened_at: Option<String>,
    pub missing: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FulltextHit {
    pub doc_key: String,
    pub path: String,
    pub title: String,
    pub kind: String,
    pub snippet: String,
    pub match_start: usize,
    pub match_length: usize,
    pub locator: Option<Anchor>,
    pub location_label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySearchResult {
    pub request_id: String,
    pub documents: Vec<DocumentHit>,
    pub fulltext: Vec<FulltextHit>,
    pub index_state: String,
    pub truncated: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexStatus {
    pub state: String,
    pub indexed_docs: u64,
    pub pending_docs: u64,
    pub failed_docs: u64,
    pub skipped_docs: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSearchHit {
    pub locator: Option<Anchor>,
    pub page_only: bool,
    pub snippet: String,
    pub match_start: usize,
    pub match_length: usize,
    pub ratio: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSearchResult {
    pub hits: Vec<DocumentSearchHit>,
    pub truncated: bool,
    pub page_only_pages: Vec<u32>,
}

/* ------------------------------ 纯文本匹配 ------------------------------ */

#[derive(Debug, Clone, PartialEq)]
pub struct TextMatch {
    /// 在原文中的 char 偏移（含）。
    pub start: usize,
    /// 在原文中的 char 偏移（不含）。
    pub end: usize,
    pub snippet: String,
    /// 命中在 snippet 中的 char 偏移。
    pub match_start: usize,
    pub match_length: usize,
}

fn char_eq(a: char, b: char, case_sensitive: bool) -> bool {
    if case_sensitive {
        a == b
    } else if a.is_ascii() && b.is_ascii() {
        a.eq_ignore_ascii_case(&b)
    } else {
        a.to_lowercase().eq(b.to_lowercase())
    }
}

fn needle_has_cjk(needle: &str) -> bool {
    needle.chars().any(is_cjk)
}

/// 找出 `needle` 在 `haystack` 中的所有出现位置（char 偏移，允许重叠，按出现顺序）。
pub fn find_all_matches(
    haystack: &str,
    needle: &str,
    case_sensitive: bool,
    whole_word: bool,
) -> Vec<(usize, usize)> {
    let n: Vec<char> = needle.chars().collect();
    if n.is_empty() {
        return Vec::new();
    }
    let h: Vec<char> = haystack.chars().collect();
    if h.len() < n.len() {
        return Vec::new();
    }
    let apply_whole_word = whole_word && !needle_has_cjk(needle);
    let mut out = Vec::new();
    for start in 0..=(h.len() - n.len()) {
        if !(0..n.len()).all(|i| char_eq(h[start + i], n[i], case_sensitive)) {
            continue;
        }
        if apply_whole_word {
            let before_ok = start == 0 || !h[start - 1].is_alphanumeric();
            let after = start + n.len();
            let after_ok = after >= h.len() || !h[after].is_alphanumeric();
            if !before_ok || !after_ok {
                continue;
            }
        }
        out.push((start, start + n.len()));
    }
    out
}

/// 从 chars 里截取命中前后各 `context` 个字符作为摘要；换行 / 制表符替换成空格。
pub fn snippet_around(chars: &[char], start: usize, end: usize, context: usize) -> (String, usize, usize) {
    let win_start = start.saturating_sub(context);
    let win_end = (end + context).min(chars.len());
    let snippet: String = chars[win_start..win_end]
        .iter()
        .map(|c| match c {
            '\n' | '\r' | '\t' => ' ',
            other => *other,
        })
        .collect();
    (snippet, start - win_start, end - start)
}

/// 在文本中搜索并返回命中列表（最多 `limit` 条），第二项表示是否还有更多命中被截断。
pub fn search_text(
    haystack: &str,
    needle: &str,
    case_sensitive: bool,
    whole_word: bool,
    limit: usize,
) -> (Vec<TextMatch>, bool) {
    let chars: Vec<char> = haystack.chars().collect();
    let all = find_all_matches(haystack, needle, case_sensitive, whole_word);
    let truncated = all.len() > limit;
    let hits = all
        .into_iter()
        .take(limit)
        .map(|(start, end)| {
            let (snippet, match_start, match_length) = snippet_around(&chars, start, end, 30);
            TextMatch {
                start,
                end,
                snippet,
                match_start,
                match_length,
            }
        })
        .collect();
    (hits, truncated)
}

/// 判定文本是否包含查询片段（大小写 / 整词规则一致）。
pub fn contains_query(haystack: &str, query: &str, case_sensitive: bool, whole_word: bool) -> bool {
    !find_all_matches(haystack, query, case_sensitive, whole_word).is_empty()
}

/* ------------------------------ 位置标签 / 定位 ------------------------------ */

/// 根据 chunk 的 unit_kind / unit_index / locator 生成位置标签：
/// 「第 N 页」「幻灯片 N」「工作表名」「章节名」。
pub fn location_label(unit_kind: &str, unit_index: u32, locator: Option<&Anchor>) -> String {
    if let Some(rest) = unit_kind.strip_prefix("sheet:") {
        if !rest.is_empty() {
            return rest.to_string();
        }
    }
    if let Some(rest) = unit_kind.strip_prefix("section:") {
        if !rest.is_empty() {
            return rest.to_string();
        }
        return "正文".to_string();
    }
    if let Some(rest) = unit_kind.strip_prefix("chapter:") {
        if !rest.is_empty() {
            return rest.to_string();
        }
    }
    match unit_kind {
        "page" => match locator {
            Some(Anchor::Pdf { page, .. }) => format!("第 {page} 页"),
            _ => format!("第 {} 页", unit_index + 1),
        },
        "slide" => format!("幻灯片 {}", unit_index + 1),
        "paragraph" => format!("第 {} 段", unit_index + 1),
        "sheet" => format!("第 {} 个工作表", unit_index + 1),
        "csvRows" => match locator {
            Some(Anchor::Csv { row, .. }) => format!("第 {} 行", row + 1),
            _ => format!("第 {} 行", unit_index + 1),
        },
        _ => format!("第 {} 段", unit_index + 1),
    }
}

/// 解析与校验索引里存的 locator JSON。
pub fn parse_locator(json: &str) -> Option<Anchor> {
    let value: serde_json::Value = serde_json::from_str(json).ok()?;
    parse_anchor(&value).ok().flatten()
}

/// 校验搜索范围参数。
pub fn validate_scope(scope: &str) -> Result<(), AppError> {
    match scope {
        "all" | "documents" | "fulltext" => Ok(()),
        other => Err(AppError::invalid_argument(format!(
            "不支持的搜索范围：{other}（只接受 all / documents / fulltext）"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_overlapping_and_case_insensitive_matches() {
        let hits = find_all_matches("aaaa", "aa", false, false);
        assert_eq!(hits, vec![(0, 2), (1, 3), (2, 4)]);
        let hits = find_all_matches("Hello hello HELLO", "hello", false, false);
        assert_eq!(hits.len(), 3);
        let hits = find_all_matches("Hello hello HELLO", "hello", true, false);
        assert_eq!(hits, vec![(6, 11)]);
    }

    #[test]
    fn whole_word_only_affects_non_cjk() {
        let hits = find_all_matches("cat category cat.", "cat", false, true);
        assert_eq!(hits, vec![(0, 3), (13, 16)]);
        // 中文查询忽略 wholeWord（按方案仅对空格分词的英文生效）。
        let hits = find_all_matches("计算计算机网络", "计算", false, true);
        assert_eq!(hits, vec![(0, 2), (2, 4)]);
    }

    #[test]
    fn snippet_offsets_are_relative_to_snippet() {
        let text: String = "前".repeat(50) + "关键词" + &"后".repeat(40);
        let (hits, truncated) = search_text(&text, "关键词", false, false, 10);
        assert!(!truncated);
        assert_eq!(hits.len(), 1);
        let h = &hits[0];
        assert_eq!(h.snippet.chars().count(), 30 + 3 + 30);
        let snippet_chars: Vec<char> = h.snippet.chars().collect();
        let extracted: String = snippet_chars[h.match_start..h.match_start + h.match_length].iter().collect();
        assert_eq!(extracted, "关键词");
        assert_eq!(h.start, 50);
    }

    #[test]
    fn limit_truncates() {
        let (hits, truncated) = search_text("a b a b a", "a", false, true, 2);
        assert_eq!(hits.len(), 2);
        assert!(truncated);
    }

    #[test]
    fn labels() {
        let pdf = Anchor::Pdf { page: 3, rects: vec![], text_start: None, text_end: None, rotation: None };
        assert_eq!(location_label("page", 2, Some(&pdf)), "第 3 页");
        assert_eq!(location_label("slide", 4, None), "幻灯片 5");
        assert_eq!(location_label("sheet:销售明细", 0, None), "销售明细");
        assert_eq!(location_label("section:第三章", 0, None), "第三章");
        assert_eq!(location_label("section:", 0, None), "正文");
    }

    #[test]
    fn scope_validation() {
        assert!(validate_scope("all").is_ok());
        assert!(validate_scope("bogus").is_err());
    }
}
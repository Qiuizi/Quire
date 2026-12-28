//! 查询路由：按片段长度 / 字符类型选择 `fts_tri`（trigram）或 `fts_cjk`（单字 / 双字 / 短词）。
//!
//! 规则（方案 1.4.3）：
//! - 去空白后长度 ≥ 3 个字符 → `fts_tri` 短语匹配（trigram，子串命中，不区分大小写）；
//! - 单个汉字 → `fts_cjk` 单字；两个汉字 → `fts_cjk` 双字 bigram；
//! - 1–2 个字母数字 → `fts_cjk` 整词匹配；
//! - 混合查询按字符类型拆成多个子句，在 chunk_id 上求交集。

use quire_core::AppError;
use unicode_normalization::UnicodeNormalization;

use crate::cjk_terms::is_cjk;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClauseTable {
    /// `fts_tri`（trigram 子串匹配）
    Trigram,
    /// `fts_cjk`（单字 / 双字 / 短词）
    Cjk,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryClause {
    pub table: ClauseTable,
    /// 写入 FTS MATCH 的词项（已小写 / 归一化）。
    pub term: String,
    /// 原始查询中的对应片段（用于高亮与大小写敏感过滤）。
    pub needle: String,
    pub is_cjk: bool,
}

impl QueryClause {
    /// FTS5 短语查询串：用双引号包裹，内部双引号转义为两个双引号。
    pub fn fts_phrase(&self) -> String {
        format!("\"{}\"", self.term.replace('"', "\"\""))
    }
}

/// 把用户原始查询解析成有序子句列表；空白查询返回 INVALID_ARGUMENT。
pub fn route_query(raw: &str) -> Result<Vec<QueryClause>, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::invalid_argument("搜索词不能为空"));
    }
    let normalized: String = trimmed.nfkc().collect();
    let mut clauses: Vec<QueryClause> = Vec::new();
    let mut cjk_run = String::new();
    let mut word = String::new();

    let flush_cjk = |run: &mut String, clauses: &mut Vec<QueryClause>| {
        if run.is_empty() {
            return;
        }
        let chars: Vec<char> = run.chars().collect();
        let needle: String = run.clone();
        if chars.len() >= 3 {
            clauses.push(QueryClause {
                table: ClauseTable::Trigram,
                term: run.to_lowercase(),
                needle: needle.clone(),
                is_cjk: true,
            });
        } else {
            // 1 个或 2 个汉字：单字 / bigram 词项直接查 fts_cjk。
            clauses.push(QueryClause {
                table: ClauseTable::Cjk,
                term: run.to_lowercase(),
                needle,
                is_cjk: true,
            });
        }
        run.clear();
    };

    let flush_word = |run: &mut String, clauses: &mut Vec<QueryClause>| {
        if run.is_empty() {
            return;
        }
        let lower = run.to_lowercase();
        let needle = run.clone();
        let len = lower.chars().count();
        clauses.push(QueryClause {
            table: if len <= 2 {
                ClauseTable::Cjk
            } else {
                ClauseTable::Trigram
            },
            term: lower,
            needle,
            is_cjk: false,
        });
        run.clear();
    };

    for ch in normalized.chars() {
        if is_cjk(ch) {
            if !word.is_empty() {
                flush_word(&mut word, &mut clauses);
            }
            cjk_run.push(ch);
        } else if ch.is_alphanumeric() {
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut clauses);
            }
            word.push(ch);
        } else {
            flush_word(&mut word, &mut clauses);
            flush_cjk(&mut cjk_run, &mut clauses);
        }
    }
    flush_word(&mut word, &mut clauses);
    flush_cjk(&mut cjk_run, &mut clauses);

    if clauses.is_empty() {
        return Err(AppError::invalid_argument("搜索词里没有可检索的字符"));
    }
    Ok(clauses)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn length_routing() {
        let long = route_query("全文检索").unwrap();
        assert_eq!(long.len(), 1);
        assert_eq!(long[0].table, ClauseTable::Trigram);
        assert_eq!(long[0].term, "全文检索");

        let two = route_query("算法").unwrap();
        assert_eq!(two[0].table, ClauseTable::Cjk);
        assert_eq!(two[0].term, "算法");

        let one = route_query("图").unwrap();
        assert_eq!(one[0].table, ClauseTable::Cjk);
        assert_eq!(one[0].term, "图");
    }

    #[test]
    fn mixed_query_splits_into_intersection_clauses() {
        let q = route_query("PDF 阅读 ai").unwrap();
        assert_eq!(q.len(), 3);
        assert_eq!(q[0].table, ClauseTable::Trigram);
        assert_eq!(q[0].term, "pdf");
        assert!(!q[0].is_cjk);
        assert_eq!(q[1].table, ClauseTable::Cjk);
        assert_eq!(q[1].term, "阅读");
        assert!(q[1].is_cjk);
        assert_eq!(q[2].table, ClauseTable::Cjk);
        assert_eq!(q[2].term, "ai");
    }

    #[test]
    fn empty_or_punctuation_only_is_rejected() {
        assert!(route_query("   ").is_err());
        assert!(route_query("，。！").is_err());
    }

    #[test]
    fn fts_phrase_escapes_quotes() {
        let c = QueryClause {
            table: ClauseTable::Trigram,
            term: "a\"b".into(),
            needle: "a\"b".into(),
            is_cjk: false,
        };
        assert_eq!(c.fts_phrase(), "\"a\"\"b\"");
    }
}
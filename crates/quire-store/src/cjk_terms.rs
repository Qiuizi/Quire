//! 中文 / 英文索引切分：NFKC 归一化 + 小写；汉字连续段输出每个单字与每对相邻双字，
//! 非汉字按连续字母数字切词，空格连接。

use unicode_normalization::UnicodeNormalization;

/// NFKC 归一化 + 英文小写（全角字母 / 数字转半角）。
pub fn normalize(input: &str) -> String {
    input.nfkc().collect::<String>().to_lowercase()
}

/// 是否按「汉字」处理（CJK 统一表意文字 + 假名 + 扩展区）。
pub fn is_cjk(c: char) -> bool {
    matches!(
        c as u32,
        0x3040..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x20000..=0x2FFFF
    )
}

fn flush_cjk(run: &mut Vec<char>, out: &mut Vec<String>) {
    for c in run.iter() {
        out.push(c.to_string());
    }
    for pair in run.windows(2) {
        out.push(pair.iter().collect());
    }
    run.clear();
}

/// 把正文切成 FTS5 `unicode61` 表使用的词项串。
///
/// 例：「全文检索」→ `全 文 检 索 全文 文检 检索`。
pub fn split_terms(text: &str) -> String {
    let norm = normalize(text);
    let mut out: Vec<String> = Vec::new();
    let mut cjk_run: Vec<char> = Vec::new();
    let mut word = String::new();

    for c in norm.chars() {
        if is_cjk(c) {
            if !word.is_empty() {
                out.push(std::mem::take(&mut word));
            }
            cjk_run.push(c);
        } else if c.is_alphanumeric() {
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut out);
            }
            word.push(c);
        } else {
            if !word.is_empty() {
                out.push(std::mem::take(&mut word));
            }
            if !cjk_run.is_empty() {
                flush_cjk(&mut cjk_run, &mut out);
            }
        }
    }
    if !word.is_empty() {
        out.push(word);
    }
    if !cjk_run.is_empty() {
        flush_cjk(&mut cjk_run, &mut out);
    }
    out.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chinese_run_emits_singles_and_bigrams() {
        assert_eq!(split_terms("全文检索"), "全 文 检 索 全文 文检 检索");
        assert_eq!(split_terms("图"), "图");
        assert_eq!(split_terms("算法"), "算 法 算法");
    }

    #[test]
    fn fullwidth_and_english_are_normalized() {
        assert_eq!(split_terms("ＰＤＦ 阅读"), "pdf 阅 读 阅读");
        assert_eq!(split_terms("Rust语言"), "rust 语 言 语言");
    }

    #[test]
    fn punctuation_separates_tokens() {
        assert_eq!(split_terms("你好，世界！"), "你 好 你好 世 界 世界");
    }
}
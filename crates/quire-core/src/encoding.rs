//! 跨平台文本解码（M1）：BOM → 严格 UTF-8 → GB18030 兜底，基于 `encoding_rs`。

use encoding_rs::{Encoding, GB18030, UTF_8};
use serde::Serialize;

/// 文本解码结果（M1 契约）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodedText {
    pub text: String,
    /// "UTF-8" | "UTF-16LE" | "UTF-16BE" | "GB18030"
    pub encoding: String,
    pub had_replacement_chars: bool,
}

fn label(enc: &'static Encoding) -> String {
    if enc == UTF_8 {
        "UTF-8".to_string()
    } else if enc == encoding_rs::UTF_16LE {
        "UTF-16LE".to_string()
    } else if enc == encoding_rs::UTF_16BE {
        "UTF-16BE".to_string()
    } else if enc == GB18030 {
        "GB18030".to_string()
    } else {
        enc.name().to_string()
    }
}

/// 固定顺序：
/// 1. `Encoding::for_bom`：有 BOM 按 BOM 指定编码解码并去掉 BOM；
/// 2. 无 BOM：严格 UTF-8，成功即为 UTF-8；
/// 3. 否则 GB18030 兜底（第二个返回值即替换字符标记）。
pub fn decode_text(bytes: &[u8]) -> DecodedText {
    if let Some((enc, bom_len)) = Encoding::for_bom(bytes) {
        let body = &bytes[bom_len..];
        let (cow, had_errors) = enc.decode_without_bom_handling(body);
        return DecodedText {
            text: cow.into_owned(),
            encoding: label(enc),
            had_replacement_chars: had_errors,
        };
    }
    if let Some(cow) = UTF_8.decode_without_bom_handling_and_without_replacement(bytes) {
        return DecodedText {
            text: cow.into_owned(),
            encoding: label(UTF_8),
            had_replacement_chars: false,
        };
    }
    let (cow, had_errors) = GB18030.decode_without_bom_handling(bytes);
    DecodedText {
        text: cow.into_owned(),
        encoding: label(GB18030),
        had_replacement_chars: had_errors,
    }
}
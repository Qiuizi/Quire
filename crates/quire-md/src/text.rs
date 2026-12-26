//! 纯文本编码识别与解码（UTF-8 / UTF-16 BOM / GBK(GB18030)）。
//!
//! Windows 上用系统 API `MultiByteToWideChar` 做严格解码，不引入新的第三方依赖；
//! 其他平台退化为只支持 UTF-8 / UTF-16，GBK 会返回「需要用户选择编码」。

/// 一次解码的结果。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedText {
    pub text: String,
    /// 实际使用的编码标签：`utf-8` / `utf-16le` / `utf-16be` / `gb18030` / `utf-8-lossy`。
    pub encoding: String,
    /// `true` 表示按该编码完整解码成功；`false` 表示存在无法解码的字节或只能有损输出，
    /// 界面应提示用户手动选择编码。
    pub certain: bool,
}

impl DecodedText {
    /// 给界面显示的中文编码名。
    pub fn encoding_label(&self) -> &'static str {
        match self.encoding.as_str() {
            "utf-8" | "utf-8-lossy" => "UTF-8",
            "utf-16le" => "UTF-16 LE",
            "utf-16be" => "UTF-16 BE",
            "gb18030" => "GBK / GB18030",
            _ => "未知编码",
        }
    }
}

/// 用户可手动选择的编码。
pub const ENCODINGS: [&str; 4] = ["utf-8", "gb18030", "utf-16le", "utf-16be"];

fn normalize_encoding(name: &str) -> Option<&'static str> {
    match name.trim().to_ascii_lowercase().replace('_', "-").as_str() {
        "utf-8" | "utf8" => Some("utf-8"),
        "gbk" | "gb2312" | "gb18030" | "cp936" | "936" => Some("gb18030"),
        "utf-16le" | "utf-16-le" | "utf16le" => Some("utf-16le"),
        "utf-16be" | "utf-16-be" | "utf16be" => Some("utf-16be"),
        _ => None,
    }
}

fn decode_utf16(bytes: &[u8], little_endian: bool) -> (String, bool) {
    let mut units = Vec::with_capacity(bytes.len() / 2);
    let mut complete = true;
    for pair in bytes.chunks_exact(2) {
        units.push(if little_endian {
            u16::from_le_bytes([pair[0], pair[1]])
        } else {
            u16::from_be_bytes([pair[0], pair[1]])
        });
    }
    if bytes.len() % 2 != 0 {
        complete = false;
    }
    let mut text = String::with_capacity(units.len());
    let mut ok = complete;
    for item in char::decode_utf16(units) {
        match item {
            Ok(ch) => text.push(ch),
            Err(_) => {
                ok = false;
                text.push('\u{FFFD}');
            }
        }
    }
    (text, ok)
}

/// Windows 系统代码页严格解码（65001 = UTF-8，54936 = GB18030）。
#[cfg(windows)]
fn decode_code_page(code_page: u32, bytes: &[u8], strict: bool) -> Option<String> {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn MultiByteToWideChar(
            code_page: u32,
            flags: u32,
            multi_byte_str: *const u8,
            cb_multi_byte: i32,
            wide_char_str: *mut u16,
            cch_wide_char: i32,
        ) -> i32;
    }
    const MB_ERR_INVALID_CHARS: u32 = 0x0000_0008;

    if bytes.is_empty() {
        return Some(String::new());
    }
    let flags = if strict { MB_ERR_INVALID_CHARS } else { 0 };
    let len = unsafe {
        MultiByteToWideChar(
            code_page,
            flags,
            bytes.as_ptr(),
            bytes.len() as i32,
            std::ptr::null_mut(),
            0,
        )
    };
    if len <= 0 {
        return None;
    }
    let mut buf = vec![0u16; len as usize];
    let written = unsafe {
        MultiByteToWideChar(
            code_page,
            flags,
            bytes.as_ptr(),
            bytes.len() as i32,
            buf.as_mut_ptr(),
            len,
        )
    };
    if written <= 0 {
        return None;
    }
    buf.truncate(written as usize);
    Some(String::from_utf16_lossy(&buf))
}

/// 按 GB18030（GBK 的超集）严格解码；非 Windows 平台没有系统代码页，返回 None。
fn decode_gb18030(bytes: &[u8], strict: bool) -> Option<String> {
    #[cfg(windows)]
    {
        // 54936 支持 MB_ERR_INVALID_CHARS；只有非严格模式才退回 936（GBK）宽松解码。
        if strict {
            decode_code_page(54936, bytes, true)
        } else {
            decode_code_page(54936, bytes, false)
                .or_else(|| decode_code_page(936, bytes, false))
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (bytes, strict);
        None
    }
}

fn strip_bom<'a>(bytes: &'a [u8], bom: &[u8]) -> &'a [u8] {
    bytes.strip_prefix(bom).unwrap_or(bytes)
}

/// 按指定编码解码。`encoding` 为 `None` 时自动识别。
pub fn decode_text(bytes: &[u8], encoding: Option<&str>) -> DecodedText {
    if let Some(requested) = encoding {
        let Some(enc) = normalize_encoding(requested) else {
            // 不认识的编码名：回落到自动识别。
            return decode_text(bytes, None);
        };
        match enc {
            "utf-8" => {
                let body = strip_bom(bytes, b"\xEF\xBB\xBF");
                return match std::str::from_utf8(body) {
                    Ok(text) => DecodedText {
                        text: text.to_string(),
                        encoding: "utf-8".into(),
                        certain: true,
                    },
                    Err(_) => DecodedText {
                        text: String::from_utf8_lossy(body).into_owned(),
                        encoding: "utf-8-lossy".into(),
                        certain: false,
                    },
                };
            }
            "utf-16le" => {
                let (text, ok) = decode_utf16(strip_bom(bytes, b"\xFF\xFE"), true);
                return DecodedText {
                    text,
                    encoding: "utf-16le".into(),
                    certain: ok,
                };
            }
            "utf-16be" => {
                let (text, ok) = decode_utf16(strip_bom(bytes, b"\xFE\xFF"), false);
                return DecodedText {
                    text,
                    encoding: "utf-16be".into(),
                    certain: ok,
                };
            }
            "gb18030" => {
                return match decode_gb18030(bytes, true) {
                    Some(text) => DecodedText {
                        text,
                        encoding: "gb18030".into(),
                        certain: true,
                    },
                    None => DecodedText {
                        text: String::from_utf8_lossy(bytes).into_owned(),
                        encoding: "gb18030".into(),
                        certain: false,
                    },
                };
            }
            _ => {}
        }
    }

    if bytes.is_empty() {
        return DecodedText {
            text: String::new(),
            encoding: "utf-8".into(),
            certain: true,
        };
    }

    // 1) BOM 优先
    if bytes.starts_with(b"\xEF\xBB\xBF") {
        let body = &bytes[3..];
        return match std::str::from_utf8(body) {
            Ok(text) => DecodedText {
                text: text.to_string(),
                encoding: "utf-8".into(),
                certain: true,
            },
            Err(_) => DecodedText {
                text: String::from_utf8_lossy(body).into_owned(),
                encoding: "utf-8-lossy".into(),
                certain: false,
            },
        };
    }
    if bytes.starts_with(b"\xFF\xFE") {
        let (text, ok) = decode_utf16(&bytes[2..], true);
        return DecodedText {
            text,
            encoding: "utf-16le".into(),
            certain: ok,
        };
    }
    if bytes.starts_with(b"\xFE\xFF") {
        let (text, ok) = decode_utf16(&bytes[2..], false);
        return DecodedText {
            text,
            encoding: "utf-16be".into(),
            certain: ok,
        };
    }

    // 2) 严格 UTF-8
    if let Ok(text) = std::str::from_utf8(bytes) {
        return DecodedText {
            text: text.to_string(),
            encoding: "utf-8".into(),
            certain: true,
        };
    }

    // 3) GBK / GB18030
    if let Some(text) = decode_gb18030(bytes, true) {
        return DecodedText {
            text,
            encoding: "gb18030".into(),
            certain: true,
        };
    }

    // 4) 都不成立：有损输出并标记为需要用户选择编码
    DecodedText {
        text: String::from_utf8_lossy(bytes).into_owned(),
        encoding: "utf-8-lossy".into(),
        certain: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf8_with_and_without_bom() {
        let plain = "会议记录（示例）\nQuire 2026".as_bytes();
        let d = decode_text(plain, None);
        assert_eq!(d.encoding, "utf-8");
        assert!(d.certain);
        assert!(d.text.contains("会议记录"));

        let mut with_bom = vec![0xEF, 0xBB, 0xBF];
        with_bom.extend_from_slice(plain);
        let d = decode_text(&with_bom, None);
        assert_eq!(d.encoding, "utf-8");
        assert!(d.certain);
        assert_eq!(d.text, "会议记录（示例）\nQuire 2026");
        assert!(!d.text.starts_with('\u{FEFF}'));
    }

    #[test]
    fn decodes_utf16_bom_sample() {
        // 审计样本 utf-16.txt 的字节前缀（FF FE 开头，小端 BOM）。
        let bytes = [
            0xFF, 0xFE, 0x1A, 0x4F, 0xAE, 0x8B, 0xB0, 0x8B, 0x55, 0x5F, 0x08, 0xFF, 0x3A, 0x79,
            0x8B, 0x4F,
        ];
        let d = decode_text(&bytes, None);
        assert_eq!(d.encoding, "utf-16le");
        assert!(d.certain);
        assert!(d.text.contains("会议"));
        // 手动选择 UTF-8 会得到不确定结果，而不是静默乱码。
        let forced = decode_text(&bytes, Some("utf-8"));
        assert!(!forced.certain);
    }

    #[cfg(windows)]
    #[test]
    fn decodes_gbk_sample() {
        // 审计样本 gbk.txt 的 GBK 字节：“会议记录（示例）…”
        let bytes = [
            0xBB, 0xE1, 0xD2, 0xE9, 0xBC, 0xC7, 0xC2, 0xBC, 0xA3, 0xA8, 0xCA, 0xBE, 0xC0, 0xFD,
            0xA3, 0xA9,
        ];
        let d = decode_text(&bytes, None);
        assert_eq!(d.encoding, "gb18030");
        assert!(d.certain, "GBK 样本应自动识别并完整解码");
        assert_eq!(d.text, "会议记录（示例）");
    }

    #[test]
    fn invalid_bytes_are_flagged_uncertain() {
        // 既不是 UTF-8 也不是合法 GB18030 的字节：必须标记 uncertain，让界面提示选择编码。
        let bytes = [0xFF, 0xFF, 0x80, 0x80, 0xFE];
        let d = decode_text(&bytes, None);
        assert!(!d.certain);
    }

    #[test]
    fn explicit_encoding_roundtrip_utf16be() {
        let source = "湖畔 A";
        let mut bytes = vec![0xFE, 0xFF];
        for u in source.encode_utf16() {
            bytes.extend_from_slice(&u.to_be_bytes());
        }
        let d = decode_text(&bytes, Some("utf-16be"));
        assert!(d.certain);
        assert_eq!(d.text, source);
    }
}
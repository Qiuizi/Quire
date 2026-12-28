//! M3-T5：代码文件语言识别与大文件软阈值守卫（语法高亮归前端）。

use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use quire_core::AppError;
use serde::{Deserialize, Serialize};

pub const CODE_SOFT_MAX_BYTES: u64 = 5 * 1024 * 1024;
pub const CODE_SOFT_MAX_LINES: u64 = 100_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CodeDetectResult {
    pub language: Option<String>,
    pub language_name: Option<String>,
    pub size_bytes: u64,
    pub line_count: u64,
    pub large_file: bool,
    pub editable: bool,
    pub read_only_reason: Option<String>,
}

fn lang_pair(id: &str) -> Option<(&'static str, &'static str)> {
    Some(match id {
        "rust" => ("rust", "Rust"),
        "python" => ("python", "Python"),
        "typescript" => ("typescript", "TypeScript"),
        "tsx" => ("tsx", "TSX"),
        "javascript" => ("javascript", "JavaScript"),
        "jsx" => ("jsx", "JSX"),
        "go" => ("go", "Go"),
        "java" => ("java", "Java"),
        "c" => ("c", "C"),
        "cpp" => ("cpp", "C++"),
        "csharp" => ("csharp", "C#"),
        "json" => ("json", "JSON"),
        "yaml" => ("yaml", "YAML"),
        "toml" => ("toml", "TOML"),
        "xml" => ("xml", "XML"),
        "html" => ("html", "HTML"),
        "css" => ("css", "CSS"),
        "scss" => ("scss", "SCSS"),
        "bash" => ("bash", "Bash"),
        "powershell" => ("powershell", "PowerShell"),
        "sql" => ("sql", "SQL"),
        "dockerfile" => ("dockerfile", "Dockerfile"),
        "makefile" => ("makefile", "Makefile"),
        "ruby" => ("ruby", "Ruby"),
        "php" => ("php", "PHP"),
        _ => return None,
    })
}

/// 由文件名 / 扩展名识别语言 ID（前端根据 ID 选择高亮语法）。
pub fn language_id_from_path(path: &Path) -> Option<&'static str> {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_ascii_lowercase();
    if name == "dockerfile" || name.starts_with("dockerfile.") || name.ends_with(".dockerfile") {
        return Some("dockerfile");
    }
    if name == "makefile" || name == "gnumakefile" || name.starts_with("makefile.") {
        return Some("makefile");
    }
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    let id = match ext.as_str() {
        "rs" => "rust",
        "py" | "pyw" => "python",
        "ts" | "mts" | "cts" => "typescript",
        "tsx" => "tsx",
        "js" | "mjs" | "cjs" => "javascript",
        "jsx" => "jsx",
        "go" => "go",
        "java" => "java",
        "c" | "h" => "c",
        "cpp" | "cc" | "cxx" | "hpp" | "hh" | "hxx" => "cpp",
        "cs" => "csharp",
        "json" | "jsonc" => "json",
        "yaml" | "yml" => "yaml",
        "toml" => "toml",
        "xml" | "xhtml" | "svg" => "xml",
        "html" | "htm" => "html",
        "css" => "css",
        "scss" => "scss",
        "sh" | "bash" | "zsh" => "bash",
        "ps1" | "psm1" | "psd1" => "powershell",
        "sql" => "sql",
        _ => return None,
    };
    Some(id)
}

pub fn language_from_shebang(first_line: &str) -> Option<&'static str> {
    let line = first_line.trim();
    if !line.starts_with("#!") {
        return None;
    }
    let lower = line.to_ascii_lowercase();
    if lower.contains("python") {
        Some("python")
    } else if lower.contains("node") || lower.contains("deno") || lower.contains("bun") {
        Some("javascript")
    } else if lower.contains("pwsh") || lower.contains("powershell") {
        Some("powershell")
    } else if lower.contains("bash") || lower.contains("/sh") || lower.contains("env sh") || lower.contains("zsh") {
        Some("bash")
    } else if lower.contains("ruby") {
        Some("ruby")
    } else if lower.contains("php") {
        Some("php")
    } else {
        None
    }
}

fn read_first_line(path: &Path) -> Option<String> {
    let f = File::open(path).ok()?;
    let mut reader = BufReader::new(f);
    let mut buf = [0u8; 256];
    let n = reader.read(&mut buf).ok()?;
    if n < 2 || buf[0] != b'#' || buf[1] != b'!' {
        return None;
    }
    let end = buf[..n].iter().position(|b| *b == b'\n').unwrap_or(n);
    Some(String::from_utf8_lossy(&buf[..end]).trim_end_matches('\r').to_string())
}

/// 识别文件语言（文件名优先，缺扩展名时回退 shebang）。
pub fn language_id_for_file(path: &Path) -> Option<&'static str> {
    if let Some(id) = language_id_from_path(path) {
        return Some(id);
    }
    let shebang = read_first_line(path)?;
    language_from_shebang(&shebang)
}

pub fn language_for_file(path: &Path) -> Option<(String, String)> {
    let id = language_id_for_file(path)?;
    let (id, name) = lang_pair(id)?;
    Some((id.to_string(), name.to_string()))
}

/// 流式统计行数（空文件 0 行；末尾无换行符时 +1）。
pub fn count_lines_file(path: &Path) -> Result<u64, AppError> {
    let mut f = File::open(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    let mut buf = [0u8; 64 * 1024];
    let mut newlines = 0u64;
    let mut last_byte: Option<u8> = None;
    let mut total = 0u64;
    loop {
        let n = f
            .read(&mut buf)
            .map_err(|e| AppError::io(format!("读取文件失败：{e}")))?;
        if n == 0 {
            break;
        }
        total += n as u64;
        newlines += buf[..n].iter().filter(|b| **b == b'\n').count() as u64;
        last_byte = Some(buf[n - 1]);
    }
    if total == 0 {
        return Ok(0);
    }
    Ok(if last_byte == Some(b'\n') { newlines } else { newlines + 1 })
}

pub fn detect_file(path: &Path) -> Result<CodeDetectResult, AppError> {
    let meta = std::fs::metadata(path).map_err(|e| AppError::io(format!("无法读取文件：{e}")))?;
    let size_bytes = meta.len();
    let line_count = count_lines_file(path)?;
    let large_file = size_bytes > CODE_SOFT_MAX_BYTES || line_count > CODE_SOFT_MAX_LINES;
    let readonly = crate::edit_text::file_is_readonly(path);
    let (language, language_name) = match language_for_file(path) {
        Some((id, name)) => (Some(id), Some(name)),
        None => (None, None),
    };
    let (editable, read_only_reason) = if large_file {
        (false, Some("largeFile".to_string()))
    } else if readonly.read_only {
        (false, readonly.reason)
    } else {
        (true, None)
    };
    Ok(CodeDetectResult {
        language,
        language_name,
        size_bytes,
        line_count,
        large_file,
        editable,
        read_only_reason,
    })
}
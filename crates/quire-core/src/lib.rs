//! Quire 的文档模型：与 UI 无关的公共类型。
//!
//! 这一层不依赖 tauri，也不依赖任何窗口系统；`quire-shell`、`quire-automation`
//! 与各格式 crate 都只认这里的类型。

use std::fmt;
use std::path::Path;

use serde::de::{self, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};

pub mod encoding;
pub mod error;
pub mod ids;
pub mod limits;

pub use encoding::{DecodedText, decode_text};
pub use error::{AppError, AppErrorPayload, ErrorCode};
pub use ids::{DocId, Rev};
pub use limits::{
    MAX_BITMAP_SIDE, MIN_RENDER_SCALE, QuireLimits, fit_scale, fit_scale_budget, needs_tiles,
    validate_scale,
};

/// 可识别的文档类型。
///
/// 序列化值固定为稳定 id（`pdf` / `docx` / `pptx` / `xlsx` / `md` / `txt` / `html` / `epub` /
/// `unknown`），IPC、CLI 与前端共用同一套值；反序列化额外兼容 0.1.0 的旧值
/// `markdown` / `text`，便于迁移历史记录。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DocumentKind {
    Pdf,
    Docx,
    Pptx,
    Xlsx,
    Markdown,
    Text,
    Html,
    Epub,
    Csv,
    Code,
    /// v0.4.0 B12 只读图片查看器（png / jpeg / webp / gif / bmp / svg）。
    Image,
    Unknown,
}

/// 代码文件扩展名（M3 轻量编辑支持）。
pub const CODE_EXTENSIONS: &[&str] = &[
    "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "java", "kt", "kts", "c", "h",
    "cc", "cpp", "cxx", "hpp", "cs", "rb", "php", "swift", "m", "mm", "scala", "lua", "r",
    "sh", "bash", "zsh", "fish", "ps1", "bat", "cmd", "sql", "json", "jsonc", "yaml", "yml",
    "toml", "xml", "css", "scss", "less", "vue", "svelte", "dart", "ex", "exs", "hs", "zig",
    "nim", "pl", "pm", "java", "gradle", "cmake", "mk", "dockerfile", "astro", "prisma",
];

pub fn is_code_extension(ext: &str) -> bool {
    let e = ext.trim_start_matches('.').to_ascii_lowercase();
    CODE_EXTENSIONS.contains(&e.as_str())
}

/// 稳定 schema kind（供真相库 / 索引 / 前端统一使用）。
pub fn schema_kind_for_path(path: impl AsRef<Path>) -> &'static str {
    let ext = path
        .as_ref()
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "pdf" => "pdf",
        "docx" => "docx",
        "pptx" => "pptx",
        "xlsx" => "xlsx",
        "md" | "markdown" | "mdown" | "mkd" => "markdown",
        "txt" | "text" | "log" => "text",
        "html" | "htm" => "html",
        "epub" => "epub",
        "csv" | "tsv" => "csv",
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "svg" => "image",
        _ if is_code_extension(&ext) => "code",
        _ => "unknown",
    }
}

/// 稳定 schema kind → 前端简写 id。
pub fn ui_kind_from_schema(kind: &str) -> &'static str {
    match kind {
        "markdown" => "md",
        "text" => "txt",
        "pdf" => "pdf",
        "docx" => "docx",
        "pptx" => "pptx",
        "xlsx" => "xlsx",
        "html" => "html",
        "epub" => "epub",
        "csv" => "csv",
        "code" => "code",
        "image" => "image",
        _ => "unknown",
    }
}

impl Serialize for DocumentKind {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.id())
    }
}

impl<'de> Deserialize<'de> for DocumentKind {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct KindVisitor;

        impl Visitor<'_> for KindVisitor {
            type Value = DocumentKind;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("文档类型字符串（pdf / docx / pptx / xlsx / md / txt 等）")
            }

            fn visit_str<E: de::Error>(self, value: &str) -> Result<DocumentKind, E> {
                Ok(DocumentKind::from_id(value))
            }
        }

        deserializer.deserialize_str(KindVisitor)
    }
}

impl DocumentKind {
    /// 引导页 / 文件关联里按顺序展示的类型。
    pub const ASSOCIABLE: [DocumentKind; 8] = [
        DocumentKind::Pdf,
        DocumentKind::Docx,
        DocumentKind::Pptx,
        DocumentKind::Xlsx,
        DocumentKind::Markdown,
        DocumentKind::Text,
        DocumentKind::Epub,
        DocumentKind::Html,
    ];

    pub fn from_extension(ext: &str) -> Self {
        match ext.trim_start_matches('.').to_ascii_lowercase().as_str() {
            "pdf" => Self::Pdf,
            "docx" => Self::Docx,
            "pptx" => Self::Pptx,
            "xlsx" => Self::Xlsx,
            "md" | "markdown" | "mdown" | "mkd" => Self::Markdown,
            "txt" | "text" | "log" => Self::Text,
            "html" | "htm" => Self::Html,
            "epub" => Self::Epub,
            "csv" | "tsv" => Self::Csv,
            "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "svg" => Self::Image,
            _ if is_code_extension(&ext.trim_start_matches('.').to_ascii_lowercase()) => Self::Code,
            _ => Self::Unknown,
        }
    }

    pub fn from_path(path: impl AsRef<Path>) -> Self {
        path.as_ref()
            .extension()
            .and_then(|e| e.to_str())
            .map(Self::from_extension)
            .unwrap_or(Self::Unknown)
    }

    /// 从稳定 id 反序列化；兼容 0.1.0 的旧值 `markdown` / `text` 与常见扩展名别名。
    pub fn from_id(id: &str) -> Self {
        match id.trim().to_ascii_lowercase().as_str() {
            "pdf" => Self::Pdf,
            "docx" => Self::Docx,
            "pptx" => Self::Pptx,
            "xlsx" => Self::Xlsx,
            "md" | "markdown" | "mdown" | "mkd" => Self::Markdown,
            "txt" | "text" | "log" => Self::Text,
            "html" | "htm" => Self::Html,
            "epub" => Self::Epub,
            "csv" | "tsv" => Self::Csv,
            "code" => Self::Code,
            "image" => Self::Image,
            _ => Self::Unknown,
        }
    }

    /// 稳定的类型 id，也用于 IPC 与前端路由。
    pub fn id(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Docx => "docx",
            Self::Pptx => "pptx",
            Self::Xlsx => "xlsx",
            Self::Markdown => "md",
            Self::Text => "txt",
            Self::Html => "html",
            Self::Epub => "epub",
            Self::Csv => "csv",
            Self::Code => "code",
            Self::Image => "image",
            Self::Unknown => "unknown",
        }
    }

    /// 规范扩展名（一个类型只对应一个主扩展名）。
    pub fn extension(self) -> Option<&'static str> {
        match self {
            Self::Pdf => Some("pdf"),
            Self::Docx => Some("docx"),
            Self::Pptx => Some("pptx"),
            Self::Xlsx => Some("xlsx"),
            Self::Markdown => Some("md"),
            Self::Text => Some("txt"),
            Self::Html => Some("html"),
            Self::Epub => Some("epub"),
            Self::Csv => Some("csv"),
            Self::Code | Self::Image | Self::Unknown => None,
        }
    }

    /// 展示用的大写标签，如 `PDF`、`DOCX`。
    pub fn label(self) -> &'static str {
        match self {
            Self::Pdf => "PDF",
            Self::Docx => "DOCX",
            Self::Pptx => "PPTX",
            Self::Xlsx => "XLSX",
            Self::Markdown => "MD",
            Self::Text => "TXT",
            Self::Html => "HTML",
            Self::Epub => "EPUB",
            Self::Csv => "CSV",
            Self::Code => "CODE",
            Self::Image => "IMG",
            Self::Unknown => "FILE",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Pdf => "便携文档",
            Self::Docx => "Word 文档",
            Self::Pptx => "演示文稿",
            Self::Xlsx => "Excel 工作簿",
            Self::Markdown => "Markdown 笔记",
            Self::Text => "纯文本",
            Self::Html => "网页文件",
            Self::Epub => "电子书",
            Self::Csv => "CSV 表格",
            Self::Code => "代码文件",
            Self::Image => "图片",
            Self::Unknown => "未知文件",
        }
    }
}

/// 批注类型（M3 起新增 `strikeout`；`area` 为 M2 区域批注兼容保留）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AnnotationKind {
    Highlight,
    Underline,
    Strikeout,
    Note,
    Area,
}

impl AnnotationKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Highlight => "highlight",
            Self::Underline => "underline",
            Self::Strikeout => "strikeout",
            Self::Note => "note",
            Self::Area => "area",
        }
    }
}

/// 打开一份文档后返回给前端的元信息。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentInfo {
    pub path: String,
    pub name: String,
    pub kind: DocumentKind,
    pub size: u64,
    /// 只有固定版式（PDF / PPTX）在打开时就知道页数。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<usize>,
    /// 打开那一刻整份文件字节的稳定内容指纹（FNV-1a 64，16 位小写 hex）。
    /// 用于判断同一路径的文件是否被替换；浏览器预览等没有字节来源时可为 `None`。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fingerprint: Option<String>,
}

/// 大纲（目录）节点。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineNode {
    pub title: String,
    pub level: u8,
    /// 正文里对应标题的稳定锚点 id（Markdown 为 `h-…`；PDF 书签暂为 None）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub children: Vec<OutlineNode>,
}

/// 某一种扩展名在 Windows 上的默认应用状态。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionStatus {
    /// 不带点的扩展名，如 `pdf`。
    pub ext: String,
    /// 当前默认应用的 ProgId（没有则为 `None`）。
    pub prog_id: Option<String>,
    /// 当前默认应用的展示名（已尽量翻译成人类可读的名字）。
    pub current: String,
    /// 当前默认应用是否就是 Quire。
    pub is_quire: bool,
    /// Quire 是否已经登记了这个扩展名（能力注册）。
    pub registered: bool,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_from_extension() {
        assert_eq!(DocumentKind::from_extension(".PDF"), DocumentKind::Pdf);
        assert_eq!(DocumentKind::from_extension("md"), DocumentKind::Markdown);
        assert_eq!(DocumentKind::from_extension("markdown"), DocumentKind::Markdown);
        assert_eq!(DocumentKind::from_extension("docx"), DocumentKind::Docx);
        assert_eq!(DocumentKind::from_extension("rs"), DocumentKind::Code);
        assert_eq!(DocumentKind::from_extension("exe"), DocumentKind::Unknown);
    }

    #[test]
    fn kinds_from_path() {
        assert_eq!(DocumentKind::from_path("D:/a/b/报告.PDF"), DocumentKind::Pdf);
        assert_eq!(DocumentKind::from_path("slides.pptx"), DocumentKind::Pptx);
        assert_eq!(DocumentKind::from_path("no_extension"), DocumentKind::Unknown);
    }

    #[test]
    fn ids_and_extensions_roundtrip() {
        for kind in DocumentKind::ASSOCIABLE {
            let ext = kind.extension().expect("associable kinds have an extension");
            assert_eq!(DocumentKind::from_extension(ext), kind);
            assert_eq!(DocumentKind::from_extension(kind.id()), kind);
        }
    }

    /// Q02：IPC / CLI / 前端 / 最近记录共用同一组稳定类型值。
    #[test]
    fn six_kinds_serialize_to_stable_ids() {
        let cases = [
            (DocumentKind::Pdf, "\"pdf\""),
            (DocumentKind::Docx, "\"docx\""),
            (DocumentKind::Pptx, "\"pptx\""),
            (DocumentKind::Xlsx, "\"xlsx\""),
            (DocumentKind::Markdown, "\"md\""),
            (DocumentKind::Text, "\"txt\""),
        ];
        for (kind, expected) in cases {
            assert_eq!(
                serde_json::to_string(&kind).unwrap(),
                expected,
                "{kind:?} 的序列化值必须是稳定 id"
            );
        }
        assert_eq!(serde_json::to_string(&DocumentKind::Unknown).unwrap(), "\"unknown\"");
    }

    #[test]
    fn six_kinds_roundtrip_through_json() {
        for kind in [
            DocumentKind::Pdf,
            DocumentKind::Docx,
            DocumentKind::Pptx,
            DocumentKind::Xlsx,
            DocumentKind::Markdown,
            DocumentKind::Text,
        ] {
            let json = serde_json::to_string(&kind).unwrap();
            let back: DocumentKind = serde_json::from_str(&json).unwrap();
            assert_eq!(back, kind);
        }
    }

    #[test]
    fn legacy_kind_values_still_deserialize() {
        let md: DocumentKind = serde_json::from_str("\"markdown\"").unwrap();
        let txt: DocumentKind = serde_json::from_str("\"text\"").unwrap();
        assert_eq!(md, DocumentKind::Markdown);
        assert_eq!(txt, DocumentKind::Text);
        // 未知 / 空值落在 Unknown，不 panic。
        let unknown: DocumentKind = serde_json::from_str("\"whatever\"").unwrap();
        assert_eq!(unknown, DocumentKind::Unknown);
    }

    #[test]
    fn document_info_json_uses_stable_kind() {
        let info = DocumentInfo {
            path: "D:/notes/读书摘记.md".into(),
            name: "读书摘记.md".into(),
            kind: DocumentKind::Markdown,
            size: 128,
            pages: None,
            fingerprint: None,
        };
        let v = serde_json::to_value(&info).unwrap();
        assert_eq!(v["kind"], "md");
        assert_eq!(v["name"], "读书摘记.md");
        assert!(v.get("pages").is_none());

        let info = DocumentInfo {
            path: "D:/notes/a.txt".into(),
            name: "a.txt".into(),
            kind: DocumentKind::Text,
            size: 12,
            pages: None,
            fingerprint: None,
        };
        assert_eq!(serde_json::to_value(&info).unwrap()["kind"], "txt");
    }
}
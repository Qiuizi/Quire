//! Quire 的文档模型：与 UI 无关的公共类型。
//!
//! 这一层不依赖 tauri，也不依赖任何窗口系统；`quire-shell`、`quire-automation`
//! 与各格式 crate 都只认这里的类型。

use std::path::Path;

use serde::{Deserialize, Serialize};

/// 可识别的文档类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DocumentKind {
    Pdf,
    Docx,
    Pptx,
    Xlsx,
    Markdown,
    Text,
    Html,
    Epub,
    Unknown,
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
            Self::Unknown => None,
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
            Self::Unknown => "未知文件",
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
}

/// 大纲（目录）节点。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineNode {
    pub title: String,
    pub level: u8,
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
        assert_eq!(DocumentKind::from_extension("rs"), DocumentKind::Unknown);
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
}
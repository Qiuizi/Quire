//! Office 只读抽取安全上限（zip 炸弹 / XML 深度 / 数量上限）。

#[derive(Debug, Clone, PartialEq)]
pub struct OfficeLimits {
    /// zip 条目数上限。
    pub max_entries: usize,
    /// 单条目解压后大小上限（字节）。
    pub max_entry_uncompressed: u64,
    /// 全部条目解压后总大小上限（字节）。
    pub max_total_uncompressed: u64,
    /// 单条目压缩比上限（解压后 / 压缩前）。
    pub max_compression_ratio: u64,
    /// XML 元素嵌套深度上限。
    pub max_xml_depth: usize,
    /// DOCX 段落数上限。
    pub max_paragraphs: usize,
    /// 大纲条目上限。
    pub max_outline_items: usize,
    /// PPTX 幻灯片数上限。
    pub max_slides: usize,
    /// XLSX 工作表数上限。
    pub max_sheets: usize,
    /// XLSX 进入文本流的非空单元格上限。
    pub max_cells: usize,
    /// 纯文本流字符数上限。
    pub max_text_chars: usize,
}

impl Default for OfficeLimits {
    fn default() -> Self {
        Self {
            max_entries: 2048,
            max_entry_uncompressed: 64 * 1024 * 1024,
            max_total_uncompressed: 128 * 1024 * 1024,
            max_compression_ratio: 120,
            max_xml_depth: 96,
            max_paragraphs: 50_000,
            max_outline_items: 500,
            max_slides: 1_000,
            max_sheets: 200,
            max_cells: 20_000,
            max_text_chars: 2_000_000,
        }
    }
}
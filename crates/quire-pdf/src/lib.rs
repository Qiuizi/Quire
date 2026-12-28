//! 用 [hayro](https://github.com/LaurenzV/hayro) 把 PDF 页面渲染成位图（纯 Rust）。
//!
//! 这一层只做「PDF 字节 → 像素」；不依赖 UI，也不关心窗口。
//!
//! Q09 之后提供 [`PdfDoc`]：一次打开后持有共享的字节（`Arc<Vec<u8>>`，通过
//! `PdfData: From<Arc<T>>` 零拷贝接入 hayro）和已经解析好的交叉引用 / 页树，
//! 翻页、缩放时不需要为每一页复制整份 PDF 或重建文档结构。

mod text;

pub mod engine;
pub mod page_ops;
pub mod pdf_annot;
pub mod pure_rust;
pub mod render_pool;
pub mod text_adapter;

pub use pure_rust::PureRustPdfEngine;
pub use render_pool::{
    BitmapKey, BitmapLru, Priority, RenderJobContext, RenderPool, RenderPoolStats,
};

use std::sync::Arc;

pub use text::{PageText, TextItem, TextRect};

use hayro::hayro_interpret::InterpreterSettings;
use hayro::hayro_syntax::{LoadPdfError, Pdf};
use hayro::vello_cpu::color::palette::css::WHITE;
use hayro::{PixmapSettings, RenderCache, RenderSettings, render};

/// 渲染 PDF 时的错误。
#[derive(Debug, thiserror::Error)]
pub enum PdfError {
    #[error("PDF 需要密码或被加密，当前版本暂不支持")]
    Encrypted,
    #[error("不是有效的 PDF 文件，文件可能已损坏")]
    Invalid,
    #[error("页码超出范围：第 {page} 页（共 {total} 页）")]
    PageOutOfRange { page: usize, total: usize },
    #[error("PNG 编码失败：{0}")]
    Encode(String),
}

/// 渲染出来的一页：RGBA8（白底、不透明），行优先。
#[derive(Debug, Clone)]
pub struct RenderedPage {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl RenderedPage {
    /// 编码成 PNG 字节（消耗自身，避免再复制一份 RGBA 缓冲）。
    pub fn to_png(self) -> Result<Vec<u8>, PdfError> {
        let img = image::RgbaImage::from_raw(self.width, self.height, self.rgba)
            .ok_or_else(|| PdfError::Encode("RGBA 缓冲区尺寸不匹配".into()))?;
        let mut out = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
            .map_err(|e| PdfError::Encode(e.to_string()))?;
        Ok(out)
    }
}

fn map_load_error(e: LoadPdfError) -> PdfError {
    match e {
        LoadPdfError::Decryption(_) => PdfError::Encrypted,
        _ => PdfError::Invalid,
    }
}

fn clamp_scale(scale: f32) -> f32 {
    if scale.is_finite() {
        scale.clamp(0.1, 8.0)
    } else {
        1.0
    }
}

fn render_with(pdf: &Pdf, page: usize, scale: f32) -> Result<RenderedPage, PdfError> {
    let pages = pdf.pages();
    let total = pages.len();
    let p = pages
        .get(page)
        .ok_or(PdfError::PageOutOfRange { page, total })?;
    let scale = clamp_scale(scale);

    let cache = RenderCache::new();
    let interpreter_settings = InterpreterSettings::default();
    let render_settings = RenderSettings::default();
    let pixmap_settings = PixmapSettings {
        x_scale: scale,
        y_scale: scale,
        bg_color: WHITE,
    };
    let pixmap = render(
        p,
        &cache,
        &interpreter_settings,
        &render_settings,
        &pixmap_settings,
    );

    Ok(RenderedPage {
        width: u32::from(pixmap.width()),
        height: u32::from(pixmap.height()),
        rgba: pixmap.data_as_u8_slice().to_vec(),
    })
}

/// 一份已经打开的 PDF：共享字节 + 已解析的文档结构，可反复渲染不同页 / 缩放。
///
/// 快照（见 `quire-docs`）持有同一个 `Arc<Vec<u8>>`，因此「同一路径重新打开」
/// 得到的是全新字节和新 `PdfDoc`，旧文档的渲染结果不会串到新版本里。
pub struct PdfDoc {
    pdf: Pdf,
}

impl PdfDoc {
    /// 用共享字节打开（零拷贝：hayro 直接借用这份 `Arc`）。
    pub fn open(bytes: Arc<Vec<u8>>) -> Result<Self, PdfError> {
        let pdf = Pdf::new(bytes).map_err(map_load_error)?;
        Ok(Self { pdf })
    }

    /// 页数。
    pub fn page_count(&self) -> usize {
        self.pdf.pages().len()
    }

    /// 所有页面的显示尺寸（pt，已按页面旋转调整）。
    pub fn page_sizes(&self) -> Vec<(f32, f32)> {
        self.pdf
            .pages()
            .iter()
            .map(|p| p.render_dimensions())
            .collect()
    }

    /// 渲染第 `page` 页（从 0 开始）为 RGBA8 位图。
    pub fn render_page(&self, page: usize, scale: f32) -> Result<RenderedPage, PdfError> {
        render_with(&self.pdf, page, scale)
    }

    /// 渲染第 `page` 页并编码为 PNG。
    pub fn render_page_png(&self, page: usize, scale: f32) -> Result<Vec<u8>, PdfError> {
        self.render_page(page, scale)?.to_png()
    }

    /// 提取第 `page` 页（从 0 开始）的文字与位置；扫描页返回空 `items`。
    pub fn page_text(&self, page: usize) -> Result<PageText, PdfError> {
        text::extract_page_text(&self.pdf, page)
    }
}

// 文档快照会被多个 Tauri 命令（不同线程）共享，这里在编译期确认可以跨线程。
const _: fn() = || {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<PdfDoc>();
};

/// 把旧 `PdfError` 映射为 M1 统一错误（供文字层适配器与兼容层复用）。
pub(crate) fn map_pdf_error(err: PdfError) -> quire_core::AppError {
    match err {
        PdfError::Encrypted => quire_core::AppError::encrypted_pdf(),
        PdfError::Invalid => {
            quire_core::AppError::parse_failed("不是有效的 PDF 文件，文件可能已损坏或格式不受支持")
        }
        PdfError::PageOutOfRange { page, total } => quire_core::AppError::invalid_argument(format!(
            "页码超出范围：第 {page} 页（共 {total} 页）"
        )),
        PdfError::Encode(msg) => quire_core::AppError::io(format!("位图编码失败：{msg}")),
    }
}

/// PDF 的页数。
pub fn page_count(bytes: &[u8]) -> Result<usize, PdfError> {
    let pdf = Pdf::new(bytes.to_vec()).map_err(map_load_error)?;
    Ok(pdf.pages().len())
}

/// 第 `page` 页（从 0 开始）的尺寸，单位 pt，已按页面旋转调整。
pub fn page_size(bytes: &[u8], page: usize) -> Result<(f32, f32), PdfError> {
    let pdf = Pdf::new(bytes.to_vec()).map_err(map_load_error)?;
    let pages = pdf.pages();
    let total = pages.len();
    let p = pages
        .get(page)
        .ok_or(PdfError::PageOutOfRange { page, total })?;
    Ok(p.render_dimensions())
}

/// 所有页面的尺寸（pt），一次解析。
pub fn page_sizes(bytes: &[u8]) -> Result<Vec<(f32, f32)>, PdfError> {
    let pdf = Pdf::new(bytes.to_vec()).map_err(map_load_error)?;
    Ok(pdf.pages().iter().map(|p| p.render_dimensions()).collect())
}

/// 把第 `page` 页（从 0 开始）渲染为 RGBA8 位图。
///
/// `scale` 是相对 72 DPI 的缩放：1.0 表示 1pt = 1px，2.0 即 144 DPI。
pub fn render_page(bytes: &[u8], page: usize, scale: f32) -> Result<RenderedPage, PdfError> {
    let pdf = Pdf::new(bytes.to_vec()).map_err(map_load_error)?;
    render_with(&pdf, page, scale)
}

/// 把第 `page` 页渲染并直接编码为 PNG。
pub fn render_page_png(bytes: &[u8], page: usize, scale: f32) -> Result<Vec<u8>, PdfError> {
    render_page(bytes, page, scale)?.to_png()
}

/// 提取第 `page` 页（从 0 开始）的文字与位置。
pub fn page_text(bytes: &[u8], page: usize) -> Result<PageText, PdfError> {
    let pdf = Pdf::new(bytes.to_vec()).map_err(map_load_error)?;
    text::extract_page_text(&pdf, page)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 手搓一份最小的单页 PDF（Helvetica 写一行 "Hello Quire"）。
    fn minimal_pdf() -> Vec<u8> {
        let content = "BT /F1 24 Tf 20 40 Td (Hello Quire) Tj ET";
        let objects: Vec<String> = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".into(),
            format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        ];

        let mut pdf = String::from("%PDF-1.4\n");
        let mut offsets = Vec::new();
        for (i, body) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.push_str(&format!("{} 0 obj\n{}\nendobj\n", i + 1, body));
        }
        let xref_at = pdf.len();
        pdf.push_str(&format!("xref\n0 {}\n", objects.len() + 1));
        pdf.push_str("0000000000 65535 f \n");
        for off in &offsets {
            pdf.push_str(&format!("{off:010} 00000 n \n"));
        }
        pdf.push_str(&format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{}\n%%EOF\n",
            objects.len() + 1,
            xref_at
        ));
        pdf.into_bytes()
    }

    #[test]
    fn counts_pages_and_size() {
        let bytes = minimal_pdf();
        assert_eq!(page_count(&bytes).unwrap(), 1);
        let (w, h) = page_size(&bytes, 0).unwrap();
        assert!((w - 200.0).abs() < 0.01 && (h - 100.0).abs() < 0.01, "size = {w}x{h}");
        assert!(matches!(
            page_size(&bytes, 5),
            Err(PdfError::PageOutOfRange { total: 1, .. })
        ));
        assert_eq!(page_sizes(&bytes).unwrap(), vec![(200.0, 100.0)]);
    }

    #[test]
    fn renders_non_blank_page_at_scale() {
        let bytes = minimal_pdf();
        let page = render_page(&bytes, 0, 1.5).unwrap();
        assert_eq!((page.width, page.height), (300, 150));
        assert_eq!(page.rgba.len(), 300 * 150 * 4);

        // 白底上应该出现非白像素（文字）。
        let ink = page
            .rgba
            .chunks_exact(4)
            .filter(|px| px[0] < 128 && px[1] < 128 && px[2] < 128)
            .count();
        assert!(ink > 20, "expected text pixels, got {ink}");

        let png = page.to_png().unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    }

    #[test]
    fn shared_doc_renders_multiple_scales_without_copying_bytes() {
        let bytes = Arc::new(minimal_pdf());
        let doc = PdfDoc::open(bytes.clone()).unwrap();
        assert_eq!(doc.page_count(), 1);
        assert_eq!(doc.page_sizes(), vec![(200.0, 100.0)]);
        let a = doc.render_page_png(0, 1.0).unwrap();
        let b = doc.render_page_png(0, 2.0).unwrap();
        assert!(a.starts_with(b"\x89PNG"));
        assert!(b.starts_with(b"\x89PNG"));
        assert_ne!(a, b);
        assert!(matches!(
            doc.render_page(1, 1.0),
            Err(PdfError::PageOutOfRange { page: 1, total: 1 })
        ));
    }

    #[test]
    fn rejects_garbage() {
        assert!(matches!(page_count(b"not a pdf"), Err(PdfError::Invalid)));
        let err = PdfDoc::open(Arc::new(b"not a pdf".to_vec())).err().unwrap();
        assert!(matches!(err, PdfError::Invalid));
    }
}
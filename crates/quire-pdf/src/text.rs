//! 离线按页提取 PDF 文字及其几何位置（纯 Rust，不联网、不起常驻服务）。
//!
//! 思路：复用 hayro 的解释器，挂一个只收集字形的 [`Device`]——解释器遍历内容流时
//! 把每个字形的 Unicode、变换矩阵交给我们，我们据此换算出显示空间里的矩形
//! （pt，原点左上，已按 `/Rotate` 与 cropbox 调整，与 `render_dimensions()` 同一套坐标）。
//!
//! 只按当前请求的单页解释，不在打开文档时做全文提取。

use hayro::hayro_interpret::font::{Glyph, GlyphRun};
use hayro::hayro_interpret::hayro_cmap::{BfString, WritingMode};
use hayro::hayro_interpret::{
    BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps,
    InterpreterCache, InterpreterSettings, SoftMask, TransformExt, interpret_page,
};
use hayro::hayro_syntax::Pdf;
use hayro::kurbo::{Affine, Rect, Shape};
use serde::{Deserialize, Serialize};

use crate::PdfError;

/// 显示空间里的一个文字矩形（pt，原点左上，已处理旋转 / cropbox）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextRect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// 页面里的一个可提取文字项（一个字形或一个 cmap 映射出的短串）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextItem {
    /// 提取出的正文（可能为空串表示空格；调用方应过滤）。
    pub text: String,
    pub rect: TextRect,
    /// 字号（pt，估算值；取不到时为 `None`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font_size: Option<f32>,
    /// 是否为竖排字形。
    pub vertical: bool,
}

/// 一页的提取结果。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageText {
    /// 页面显示宽度（pt，已按旋转调整）。
    pub width: f32,
    /// 页面显示高度（pt，已按旋转调整）。
    pub height: f32,
    pub items: Vec<TextItem>,
}

/// 只收集字形、不绘制任何东西的解释器设备。
#[derive(Default)]
struct TextDevice {
    items: Vec<TextItem>,
}

fn bf_to_string(bf: BfString) -> String {
    match bf {
        BfString::Char(c) => c.to_string(),
        BfString::String(s) => s,
    }
}

/// 由字形在文本空间的变换，估算显示空间里的墨色包围盒。
///
/// 轮廓为空（空格等）时按前进宽度补一个矩形，保证选字 / 高亮仍有落点。
fn glyph_bbox(glyph: &Glyph, affine: Affine) -> Option<Rect> {
    match glyph {
        Glyph::Outline(outline) => {
            let ink = outline.outline().bounding_box();
            if ink.width() > 0.0 && ink.height() > 0.0 {
                Some(affine.transform_rect_bbox(ink))
            } else {
                let advance = outline.advance_width().unwrap_or(500.0) as f64 / 1000.0;
                let unit = Rect::new(0.0, -0.2, advance, 0.8);
                Some(affine.transform_rect_bbox(unit))
            }
        }
        Glyph::Type3(type3) => {
            let advance = type3.advance_width().unwrap_or(500.0) as f64 / 1000.0;
            let unit = Rect::new(0.0, -0.2, advance, 0.8);
            Some(affine.transform_rect_bbox(unit))
        }
    }
}

impl Device<'_> for TextDevice {
    fn draw_path(&mut self, _: &hayro::kurbo::BezPath, _: DrawProps, _: &DrawMode) {}

    fn push_clip_path(&mut self, _: &ClipPath) {}

    fn push_transparency_group(
        &mut self,
        _: f32,
        _: Option<SoftMask<'_>>,
        _: BlendMode,
        _: bool,
        _: bool,
    ) {
    }

    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, '_>, props: DrawProps, _: &DrawMode) {
        let vertical = run.writing_mode() == WritingMode::Vertical;
        for glyph in run.glyphs() {
            let Some(bf) = glyph.as_unicode() else {
                continue;
            };
            let text = bf_to_string(bf);
            if text.is_empty() {
                continue;
            }

            let affine = props.transform * glyph.transform();
            let Some(rect) = glyph_bbox(&**glyph, affine) else {
                continue;
            };

            // 线性部分的尺度 ≈ 字号 / 1000（UNITS_PER_EM = 1000），据此估算字号。
            let [_, b, _, d, _, _] = affine.as_coeffs();
            let font_size = (b.hypot(d) * 1000.0)
                .is_finite()
                .then(|| (b.hypot(d) * 1000.0) as f32);

            self.items.push(TextItem {
                text,
                rect: TextRect {
                    x: rect.x0 as f32,
                    y: rect.y0 as f32,
                    w: (rect.x1 - rect.x0) as f32,
                    h: (rect.y1 - rect.y0) as f32,
                },
                font_size,
                vertical,
            });
        }
    }

    fn draw_image(&mut self, _: Image<'_, '_>, _: ImageDrawProps) {}

    fn pop_clip(&mut self) {}

    fn pop_transparency_group(&mut self) {}
}

/// 提取第 `page` 页（从 0 开始）的文字与位置。
///
/// 坐标与 `PdfDoc::page_sizes()`、渲染位图同一套显示空间；扫描页 / 无文本层的页返回空 `items`。
pub fn extract_page_text(pdf: &Pdf, page: usize) -> Result<PageText, PdfError> {
    let pages = pdf.pages();
    let total = pages.len();
    let p = pages
        .get(page)
        .ok_or(PdfError::PageOutOfRange { page, total })?;

    let (width, height) = p.render_dimensions();
    let cache = InterpreterCache::new();
    let transform = p.initial_transform(true).to_kurbo();
    let target = Rect::new(0.0, 0.0, width as f64, height as f64);

    let mut context = Context::new(
        transform,
        target,
        &cache,
        p.xref(),
        InterpreterSettings::default(),
    );
    let mut device = TextDevice::default();
    interpret_page(p, &mut context, &mut device);

    Ok(PageText {
        width,
        height,
        items: device.items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use hayro::hayro_syntax::Pdf;

    /// 手搓单页 PDF；`content` 为页面流内容，`rotate` 为页面 /Rotate（0 / 90 / 180 / 270）。
    fn make_pdf(content: &str, rotate: i32, w: f32, h: f32) -> Vec<u8> {
        let rotate_dict = if rotate != 0 {
            format!(" /Rotate {rotate}")
        } else {
            String::new()
        };
        let objects: Vec<String> = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}]{rotate_dict} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>"
            ),
            format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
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

    fn open(bytes: &[u8]) -> Pdf {
        Pdf::new(bytes.to_vec()).expect("测试 PDF 应可解析")
    }

    #[test]
    fn extracts_english_text_within_page_bounds() {
        let bytes = make_pdf("BT /F1 24 Tf 20 40 Td (Hello Quire) Tj ET", 0, 200.0, 100.0);
        let pdf = open(&bytes);
        let page = extract_page_text(&pdf, 0).unwrap();

        assert_eq!((page.width, page.height), (200.0, 100.0));
        assert!(!page.items.is_empty(), "应该提取到文字项");

        let joined: String = page.items.iter().map(|i| i.text.as_str()).collect();
        assert!(joined.contains("Hello"), "正文应包含 Hello，实际：{joined}");
        assert!(joined.contains("Quire"), "正文应包含 Quire，实际：{joined}");

        for item in &page.items {
            assert!(item.rect.x >= -1.0 && item.rect.y >= -1.0);
            assert!(item.rect.x + item.rect.w <= page.width + 1.0);
            assert!(item.rect.y + item.rect.h <= page.height + 1.0);
            if let Some(size) = item.font_size {
                assert!((size - 24.0).abs() < 4.0, "字号应接近 24，实际 {size}");
            }
        }
    }

    #[test]
    fn two_columns_keep_stream_order() {
        // 内容流先写左栏再写右栏；提取顺序必须跟随流顺序，不能按 y/x 打乱。
        let content = concat!(
            "BT /F1 16 Tf 20 160 Td (LEFT A) Tj ET",
            "BT /F1 16 Tf 120 160 Td (RIGHT B) Tj ET"
        );
        let bytes = make_pdf(content, 0, 220.0, 200.0);
        let pdf = open(&bytes);
        let page = extract_page_text(&pdf, 0).unwrap();
        let joined: String = page.items.iter().map(|i| i.text.as_str()).collect();
        let left = joined.find("LEFT").expect("应有左栏");
        let right = joined.find("RIGHT").expect("应有右栏");
        assert!(left < right, "左栏必须排在右栏之前：{joined}");
    }

    #[test]
    fn rotated_page_reports_swapped_dimensions() {
        let bytes = make_pdf("BT /F1 24 Tf 20 40 Td (Rotated) Tj ET", 90, 300.0, 200.0);
        let pdf = open(&bytes);
        let page = extract_page_text(&pdf, 0).unwrap();
        // /Rotate 90：宽高互换。
        assert_eq!((page.width, page.height), (200.0, 300.0));
        assert!(!page.items.is_empty());
    }

    #[test]
    fn blank_page_yields_no_items() {
        let bytes = make_pdf(" ", 0, 200.0, 100.0);
        let pdf = open(&bytes);
        let page = extract_page_text(&pdf, 0).unwrap();
        assert!(page.items.is_empty());
    }

    #[test]
    fn out_of_range_page_errors() {
        let bytes = make_pdf("BT /F1 24 Tf 20 40 Td (Hi) Tj ET", 0, 200.0, 100.0);
        let pdf = open(&bytes);
        let err = extract_page_text(&pdf, 3).unwrap_err();
        assert!(matches!(
            err,
            PdfError::PageOutOfRange { page: 3, total: 1 }
        ));
    }

    #[test]
    fn garbage_bytes_rejected() {
        assert!(matches!(
            Pdf::new(b"not a pdf".to_vec()).map(|p| extract_page_text(&p, 0)),
            Err(_)
        ));
    }
}

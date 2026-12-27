//! 文字层适配器（M1-T3）：把现有 `text.rs` 的 hayro 字形结果整理成 `PageTextLayer`，
//! 不修改 `text.rs` 本身；当字形无法映射比例过高或结果为空时回退 lopdf 纯文本。

use std::panic::AssertUnwindSafe;

use hayro::hayro_interpret::font::GlyphRun;
use hayro::hayro_interpret::{
    BlendMode, ClipPath, Context, Device, DrawMode, DrawProps, Image, ImageDrawProps,
    InterpreterCache, InterpreterSettings, SoftMask, TransformExt, interpret_page,
};
use hayro::hayro_syntax::Pdf;
use hayro::kurbo::Rect;
use quire_core::{AppError, QuireLimits};

use crate::engine::{PageTextLayer, Quad, TextDir, TextSource, TextSpan};

/// 无法映射比例超过该阈值时回退 lopdf。
const UNMAPPED_RATIO_THRESHOLD: f32 = 0.5;

#[derive(Default)]
struct GlyphCounter {
    total: usize,
    unmapped: usize,
}

impl Device<'_> for GlyphCounter {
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

    fn draw_glyph_run(&mut self, run: &GlyphRun<'_, '_>, _: DrawProps, _: &DrawMode) {
        for glyph in run.glyphs() {
            self.total += 1;
            if glyph.as_unicode().is_none() {
                self.unmapped += 1;
            }
        }
    }

    fn draw_image(&mut self, _: Image<'_, '_>, _: ImageDrawProps) {}

    fn pop_clip(&mut self) {}

    fn pop_transparency_group(&mut self) {}
}

fn count_glyphs(pdf: &Pdf, page: usize) -> (usize, usize) {
    let pages = pdf.pages();
    let Some(p) = pages.get(page) else {
        return (0, 0);
    };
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
    let mut counter = GlyphCounter::default();
    interpret_page(p, &mut context, &mut counter);
    (counter.total, counter.unmapped)
}

fn lopdf_extract(bytes: &[u8], page: usize, limits: &QuireLimits) -> Option<String> {
    let max = limits.lopdf_max_decompressed_bytes.min(usize::MAX as u64) as usize;
    let options = lopdf::LoadOptions {
        max_decompressed_size: Some(max),
        ..Default::default()
    };
    let result = std::panic::catch_unwind(AssertUnwindSafe(|| -> Result<String, String> {
        let doc = lopdf::Document::load_mem_with_options(bytes, options)
            .map_err(|e| format!("{e}"))?;
        let page_number = u32::try_from(page + 1).map_err(|_| "页码溢出".to_string())?;
        doc.extract_text_with_limit(&[page_number], max)
            .map_err(|e| format!("{e}"))
    }));
    match result {
        Ok(Ok(text)) => Some(text),
        _ => None,
    }
}

fn union_quad(a: Quad, b: Quad) -> Quad {
    let x0 = a.x.min(b.x);
    let y0 = a.y.min(b.y);
    let x1 = (a.x + a.w).max(b.x + b.w);
    let y1 = (a.y + a.h).max(b.y + b.h);
    Quad {
        x: x0,
        y: y0,
        w: (x1 - x0).max(0.0),
        h: (y1 - y0).max(0.0),
    }
}

fn horizontal_adjacent(prev: Quad, next: Quad, font_size: f32) -> bool {
    let overlap = (prev.y + prev.h).min(next.y + next.h) - prev.y.max(next.y);
    let min_h = prev.h.min(next.h).max(0.5);
    let center_delta = ((prev.y + prev.h * 0.5) - (next.y + next.h * 0.5)).abs();
    let same_line = overlap >= min_h * 0.3 || center_delta <= font_size.max(min_h).max(prev.h).max(next.h) * 0.6;
    if !same_line {
        return false;
    }
    let gap = next.x - (prev.x + prev.w);
    let limit = font_size.max(1.0) * 1.5;
    (-limit..=limit).contains(&gap)
}

fn vertical_adjacent(prev: Quad, next: Quad, font_size: f32) -> bool {
    let overlap = (prev.x + prev.w).min(next.x + next.w) - prev.x.max(next.x);
    let min_w = prev.w.min(next.w).max(0.5);
    let center_delta = ((prev.x + prev.w * 0.5) - (next.x + next.w * 0.5)).abs();
    let same_col = overlap >= min_w * 0.3 || center_delta <= font_size.max(min_w).max(prev.w).max(next.w) * 0.6;
    if !same_col {
        return false;
    }
    let gap = next.y - (prev.y + prev.h);
    let limit = font_size.max(1.0) * 1.5;
    (-limit..=limit).contains(&gap)
}

fn push_plain_text(plain: &mut String, prev: Option<&TextSpan>, span: &TextSpan) {
    if let Some(prev) = prev {
        let overlap = (prev.bbox.y + prev.bbox.h).min(span.bbox.y + span.bbox.h)
            - prev.bbox.y.max(span.bbox.y);
        let min_h = prev.bbox.h.min(span.bbox.h).max(0.5);
        let center_delta = ((prev.bbox.y + prev.bbox.h * 0.5) - (span.bbox.y + span.bbox.h * 0.5)).abs();
        let same_line = overlap >= min_h * 0.3
            || center_delta <= prev.bbox.h.max(span.bbox.h).max(1.0) * 0.6;
        if !same_line {
            if !plain.ends_with('\n') {
                plain.push('\n');
            }
        } else if prev.dir == TextDir::Horizontal && span.dir == TextDir::Horizontal {
            let gap = span.bbox.x - (prev.bbox.x + prev.bbox.w);
            let threshold = prev.font_size_pt.max(span.font_size_pt).max(1.0) * 0.25;
            if gap > threshold
                && !plain.ends_with(' ')
                && !plain.ends_with('\n')
                && !span.text.starts_with(' ')
            {
                plain.push(' ');
            }
        }
    }
    plain.push_str(&span.text);
}

/// 提取单页文字层。
pub fn extract_layer(
    pdf: &Pdf,
    bytes: &[u8],
    page: usize,
    limits: &QuireLimits,
) -> Result<PageTextLayer, AppError> {
    let page_u32 = u32::try_from(page).map_err(|_| AppError::invalid_argument("页码溢出"))?;

    let extracted = std::panic::catch_unwind(AssertUnwindSafe(|| crate::text::extract_page_text(pdf, page)));
    let items = match extracted {
        Ok(Ok(pt)) => pt.items,
        Ok(Err(e)) => return Err(crate::map_pdf_error(e)),
        Err(_) => return Err(AppError::parse_panic()),
    };

    let (total_glyphs, unmapped_glyphs) =
        std::panic::catch_unwind(AssertUnwindSafe(|| count_glyphs(pdf, page))).unwrap_or((0, 0));
    let had_unmapped_glyphs = unmapped_glyphs > 0;
    let unmapped_ratio = if total_glyphs > 0 {
        unmapped_glyphs as f32 / total_glyphs as f32
    } else {
        0.0
    };

    if items.is_empty() || unmapped_ratio > UNMAPPED_RATIO_THRESHOLD {
        if let Some(text) = lopdf_extract(bytes, page, limits) {
            if items.is_empty() || !text.trim().is_empty() {
                return Ok(PageTextLayer {
                    page: page_u32,
                    spans: Vec::new(),
                    plain_text: text,
                    source: TextSource::LopdfFallback,
                    had_unmapped_glyphs,
                });
            }
        }
    }

    // 相邻字形按方向、字号、间距合并成可选择的文本片段。
    let mut spans: Vec<TextSpan> = Vec::new();
    for item in items {
        if item.text.is_empty() {
            continue;
        }
        let bbox = Quad {
            x: item.rect.x,
            y: item.rect.y,
            w: item.rect.w,
            h: item.rect.h,
        };
        let font_size_pt = item
            .font_size
            .filter(|s| s.is_finite() && *s > 0.0)
            .unwrap_or_else(|| item.rect.h.max(1.0));
        let dir = if item.vertical {
            TextDir::Vertical
        } else {
            TextDir::Horizontal
        };

        if let Some(last) = spans.last_mut() {
            let same_dir = last.dir == dir;
            let whitespace = item.text.trim().is_empty();
            let size_close = whitespace
                || (last.font_size_pt - font_size_pt).abs() <= (font_size_pt * 0.2).max(1.0);
            let adjacent = if item.vertical {
                vertical_adjacent(last.bbox, bbox, font_size_pt)
            } else {
                horizontal_adjacent(last.bbox, bbox, font_size_pt)
            };
            if same_dir && size_close && adjacent && !last.text.ends_with('\n') {
                last.text.push_str(&item.text);
                last.bbox = union_quad(last.bbox, bbox);
                continue;
            }
        }
        spans.push(TextSpan {
            text: item.text,
            bbox,
            font_size_pt,
            dir,
        });
    }

    let mut plain_text = String::new();
    for (i, span) in spans.iter().enumerate() {
        push_plain_text(&mut plain_text, if i == 0 { None } else { spans.get(i - 1) }, span);
    }

    Ok(PageTextLayer {
        page: page_u32,
        spans,
        plain_text,
        source: TextSource::HayroGlyphs,
        had_unmapped_glyphs,
    })
}
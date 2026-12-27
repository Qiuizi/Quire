//! M1 引擎契约：`PdfEngine` / `PdfDoc` trait 与全部 DTO。
//!
//! 约定：
//! - 页面尺寸 `PageSize` 已计入 PDF 自身 `/Rotate`；用户附加旋转由 `RenderRequest.rotation` 表达。
//! - `clip_rect` / `Quad` 均在「用户旋转后的页面坐标」里，单位 pt，原点左上。

use std::sync::Arc;

use quire_core::{AppError, DocId, QuireLimits, Rev, fit_scale_budget};
use serde::{Deserialize, Serialize};

/// 引擎标识。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EngineId {
    HayroLopdf,
    Pdfium,
}

/// 页面显示尺寸（pt，已按页面 `/Rotate` 调整）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageSize {
    pub width_pt: f32,
    pub height_pt: f32,
    /// 页面自身 `/Rotate`：0 / 90 / 180 / 270。
    pub rotation: u16,
}

/// 打开文档后返回的文档信息。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfDocumentInfo {
    pub page_count: u32,
    pub pages: Vec<PageSize>,
    pub encrypted: bool,
    pub pdf_version: String,
    pub engine: EngineId,
}

/// 用户附加旋转。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Rotation {
    #[default]
    R0,
    R90,
    R180,
    R270,
}

impl Rotation {
    pub fn degrees(self) -> u16 {
        match self {
            Rotation::R0 => 0,
            Rotation::R90 => 90,
            Rotation::R180 => 180,
            Rotation::R270 => 270,
        }
    }

    pub fn turns(self) -> u8 {
        match self {
            Rotation::R0 => 0,
            Rotation::R90 => 1,
            Rotation::R180 => 2,
            Rotation::R270 => 3,
        }
    }

    pub fn swaps_axes(self) -> bool {
        matches!(self, Rotation::R90 | Rotation::R270)
    }

    pub fn from_degrees(degrees: i32) -> Option<Self> {
        match degrees.rem_euclid(360) {
            0 => Some(Rotation::R0),
            90 => Some(Rotation::R90),
            180 => Some(Rotation::R180),
            270 => Some(Rotation::R270),
            _ => None,
        }
    }
}

/// 页面坐标系里的矩形（pt，原点左上）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RectPt {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// 文字包围盒（pt，原点左上，已按页面旋转归一）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quad {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

/// 位图输出格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BitmapFormat {
    Rgba,
    Png,
}

/// 一次渲染请求。
#[derive(Debug, Clone, PartialEq)]
pub struct RenderRequest {
    pub doc_id: DocId,
    pub rev: Rev,
    /// 0 起始页码。
    pub page: u32,
    /// 相对 72 DPI 的缩放比。
    pub scale: f32,
    pub rotation: Rotation,
    /// 可选裁剪区域（用户旋转后的页面坐标，pt）；瓦片渲染用它只光栅化局部。
    pub clip_rect: Option<RectPt>,
    pub format: BitmapFormat,
    /// 协议层代次（用于取消过期请求）。
    pub generation: u64,
}

/// 像素预算（渲染池 / 引擎共用）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RenderBudget {
    pub max_page_pixels: u64,
    pub max_bitmap_side: u32,
}

impl RenderBudget {
    pub fn from_limits(limits: &QuireLimits) -> Self {
        Self {
            max_page_pixels: limits.max_page_pixels,
            max_bitmap_side: quire_core::MAX_BITMAP_SIDE,
        }
    }
}

impl From<&QuireLimits> for RenderBudget {
    fn from(limits: &QuireLimits) -> Self {
        Self::from_limits(limits)
    }
}

/// 渲染结果位图（`fmt=rgba` 为非预乘 RGBA8；`fmt=png` 为 PNG 字节）。
#[derive(Debug, Clone, PartialEq)]
pub struct RenderedBitmap {
    pub width: u32,
    pub height: u32,
    pub format: BitmapFormat,
    pub effective_scale: f32,
    pub bytes: Vec<u8>,
}

/// 大纲节点（`page` 为 0 起始页码）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutlineItem {
    pub title: String,
    pub page: Option<u32>,
    pub children: Vec<OutlineItem>,
}

/// 大纲提取结果。
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outline {
    pub items: Vec<OutlineItem>,
    pub warnings: Vec<String>,
}

/// 文字方向。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TextDir {
    Horizontal,
    Vertical,
}

/// 文字层来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TextSource {
    HayroGlyphs,
    LopdfFallback,
}

/// 一个合并后的文字片段。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextSpan {
    pub text: String,
    pub bbox: Quad,
    pub font_size_pt: f32,
    pub dir: TextDir,
}

/// 单页文字层。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageTextLayer {
    pub page: u32,
    pub spans: Vec<TextSpan>,
    pub plain_text: String,
    pub source: TextSource,
    pub had_unmapped_glyphs: bool,
}

/// 用户附加旋转后的页面显示尺寸（pt）。
pub fn rotated_page_size(page: &PageSize, rotation: Rotation) -> (f32, f32) {
    if rotation.swaps_axes() {
        (page.height_pt, page.width_pt)
    } else {
        (page.width_pt, page.height_pt)
    }
}

/// 把 `clip_rect` 钳制到旋转后的页面范围内；空/非法区域返回 `None`。
pub fn clamped_clip(page: &PageSize, rotation: Rotation, clip: Option<RectPt>) -> Option<RectPt> {
    let (rw, rh) = rotated_page_size(page, rotation);
    let Some(c) = clip else {
        return Some(RectPt {
            x: 0.0,
            y: 0.0,
            w: rw,
            h: rh,
        });
    };
    if !c.x.is_finite() || !c.y.is_finite() || !c.w.is_finite() || !c.h.is_finite() {
        return None;
    }
    let x0 = c.x.max(0.0).min(rw);
    let y0 = c.y.max(0.0).min(rh);
    let x1 = (c.x + c.w).max(0.0).min(rw);
    let y1 = (c.y + c.h).max(0.0).min(rh);
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    Some(RectPt {
        x: x0,
        y: y0,
        w: x1 - x0,
        h: y1 - y0,
    })
}

/// 渲染目标（像素尺寸 + 有效缩放比）：按页面像素预算降低缩放并把单边限制在位图上限内。
/// 返回 `(out_w, out_h, effective_scale)`；裁剪区域为空时返回 `(0, 0, scale)`。
pub fn render_target(page: &PageSize, req: &RenderRequest, budget: &RenderBudget) -> (u32, u32, f32) {
    let Some(region) = clamped_clip(page, req.rotation, req.clip_rect) else {
        return (0, 0, req.scale);
    };
    let eff = fit_scale_budget(
        region.w,
        region.h,
        req.scale,
        budget.max_page_pixels,
        budget.max_bitmap_side,
    );
    let w = ((region.w as f64 * eff as f64).ceil() as u64).clamp(1, budget.max_bitmap_side.max(1) as u64);
    let h = ((region.h as f64 * eff as f64).ceil() as u64).clamp(1, budget.max_bitmap_side.max(1) as u64);
    (w as u32, h as u32, eff)
}

/// 有效缩放比：与 [`render_target`] 同源。
pub fn effective_scale_for(page: &PageSize, req: &RenderRequest, budget: &RenderBudget) -> f32 {
    render_target(page, req, budget).2
}

/// PDF 引擎工厂：打开字节得到只读文档句柄。
pub trait PdfEngine: Send + Sync {
    fn id(&self) -> EngineId;

    /// 解析文档；`password` 为空/None 时按无密码打开。
    fn open(&self, bytes: Arc<[u8]>, password: Option<&str>) -> Result<Box<dyn PdfDoc>, AppError>;

    /// 与 [`PdfEngine::open`] 相同，但直接接收 `Arc<Vec<u8>>`，便于 hayro 零拷贝持有
    /// （默认实现退化为一次切片复制）。
    fn open_shared(&self, bytes: Arc<Vec<u8>>, password: Option<&str>) -> Result<Box<dyn PdfDoc>, AppError> {
        self.open(Arc::from(bytes.as_slice()), password)
    }
}

/// 打开后的只读 PDF 文档：元信息、渲染、大纲、文字层。
pub trait PdfDoc: Send + Sync {
    fn info(&self) -> &PdfDocumentInfo;

    /// 渲染一页（或一个瓦片）。
    fn render(&self, req: &RenderRequest, budget: &RenderBudget) -> Result<RenderedBitmap, AppError>;

    /// 提取书签大纲（lopdf 实现；失败时返回空 `items` 并在 `warnings` 说明）。
    fn outline(&self) -> Result<Outline, AppError>;

    /// 提取单页文字层（复用 `text.rs` 的 hayro 字形结果；失败时回退 lopdf）。
    fn page_text(&self, page: u32) -> Result<PageTextLayer, AppError>;
}
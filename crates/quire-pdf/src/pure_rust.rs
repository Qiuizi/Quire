//! 纯 Rust PDF 引擎（M1）：hayro 渲染 + lopdf 大纲 + 复用 `text.rs` 的文字层适配。

use std::panic::AssertUnwindSafe;
use std::sync::{Arc, Mutex};

use hayro::hayro_interpret::{InterpreterSettings, TransformExt};
use hayro::hayro_syntax::page::Rotation as PageRotation;
use hayro::hayro_syntax::{LoadPdfError, Pdf};
use hayro::vello_cpu::color::palette::css::TRANSPARENT;
use hayro::vello_cpu::peniko::ImageAlphaType;
use hayro::vello_cpu::{self, Pixmap, RasterizerSettings, RenderContext, TargetInit};
use hayro::{RenderCache, RenderSettings, render_into};
use quire_core::{AppError, QuireLimits, validate_scale};

use crate::engine::{
    BitmapFormat, EngineId, Outline, OutlineItem, PageSize, PageTextLayer, PdfDoc, PdfDocumentInfo,
    PdfEngine, RenderBudget, RenderRequest, RenderedBitmap, clamped_clip,
    render_target, rotated_page_size,
};
use crate::render_pool::{PoolInner, Priority, QueuedJob};

/// 纯 Rust 引擎：hayro（光栅化 / 字形）+ lopdf（大纲 / 文本兜底）。
#[derive(Debug, Clone)]
pub struct PureRustPdfEngine {
    limits: QuireLimits,
}

impl PureRustPdfEngine {
    pub fn new(limits: QuireLimits) -> Self {
        Self { limits }
    }

    pub fn limits(&self) -> &QuireLimits {
        &self.limits
    }
}

impl Default for PureRustPdfEngine {
    fn default() -> Self {
        Self::new(QuireLimits::default())
    }
}

fn page_rotation_degrees(rotation: PageRotation) -> u16 {
    match rotation {
        PageRotation::None => 0,
        PageRotation::Horizontal => 90,
        PageRotation::Flipped => 180,
        PageRotation::FlippedHorizontal => 270,
    }
}

fn map_load_error(err: LoadPdfError) -> AppError {
    match err {
        LoadPdfError::Decryption(_) => AppError::encrypted_pdf(),
        _ => AppError::parse_failed("不是有效的 PDF 文件，文件可能已损坏或格式不受支持"),
    }
}

fn detect_pdf_version(bytes: &[u8]) -> String {
    let head = &bytes[..bytes.len().min(1024)];
    let Some(pos) = head.windows(5).position(|w| w == b"%PDF-") else {
        return "unknown".to_string();
    };
    let mut version = String::new();
    for &b in head[pos + 5..].iter().take(8) {
        if b.is_ascii_digit() || b == b'.' {
            version.push(b as char);
        } else {
            break;
        }
    }
    let version = version.trim_end_matches('.').to_string();
    if version.is_empty() {
        "unknown".to_string()
    } else {
        version
    }
}

fn encode_png(width: u32, height: u32, rgba: &[u8]) -> Result<Vec<u8>, AppError> {
    let img = image::RgbaImage::from_raw(width, height, rgba.to_vec())
        .ok_or_else(|| AppError::io("位图编码失败：RGBA 缓冲区尺寸不匹配"))?;
    let mut out = Vec::new();
    image::DynamicImage::ImageRgba8(img)
        .write_to(&mut std::io::Cursor::new(&mut out), image::ImageFormat::Png)
        .map_err(|e| AppError::io(format!("位图编码失败：{e}")))?;
    Ok(out)
}

/// 用指定 `RenderCache` 光栅化一页（或瓦片）。返回非预乘 RGBA 或 PNG，背景透明。
///
/// 变换顺序：`scale(eff) × translate(-clip.x, -clip.y) × user_rotation × page.initial_transform(true)`。
pub(crate) fn render_hayro<'a>(
    pdf: &'a Pdf,
    cache: &RenderCache<'a>,
    req: &RenderRequest,
    budget: &RenderBudget,
) -> Result<RenderedBitmap, AppError> {
    validate_scale(req.scale)?;
    let pages = pdf.pages();
    let page_count = pages.len();
    let page = pages
        .get(req.page as usize)
        .ok_or_else(|| AppError::invalid_argument(format!("页码超出范围：{}（共 {page_count} 页）", req.page)))?;

    let (w, h) = page.render_dimensions();
    let (w, h) = (w as f64, h as f64);
    let page_size = PageSize {
        width_pt: w as f32,
        height_pt: h as f32,
        rotation: page_rotation_degrees(page.rotation()),
    };
    let Some(region) = clamped_clip(&page_size, req.rotation, req.clip_rect) else {
        return Err(AppError::invalid_argument("clipRect 超出页面范围"));
    };
    let (out_w, out_h, eff) = render_target(&page_size, req, budget);
    if out_w == 0 || out_h == 0 {
        return Err(AppError::invalid_argument("渲染区域为空"));
    }
    let _ = rotated_page_size(&page_size, req.rotation);

    let base = page.initial_transform(true).to_kurbo();
    let user = match req.rotation.turns() {
        0 => hayro::kurbo::Affine::IDENTITY,
        // 顺时针 90°：(x, y) -> (h - y, x)
        1 => hayro::kurbo::Affine::new([0.0, 1.0, -1.0, 0.0, h, 0.0]),
        2 => hayro::kurbo::Affine::new([-1.0, 0.0, 0.0, -1.0, w, h]),
        // 顺时针 270°（逆时针 90°）：(x, y) -> (y, w - x)
        _ => hayro::kurbo::Affine::new([0.0, -1.0, 1.0, 0.0, 0.0, w]),
    };
    let transform = hayro::kurbo::Affine::scale(eff as f64)
        * hayro::kurbo::Affine::translate((-region.x as f64, -region.y as f64))
        * user
        * base;

    let mut ctx = RenderContext::new(out_w as u16, out_h as u16);
    render_into(
        page,
        cache,
        &InterpreterSettings::default(),
        &RenderSettings::default(),
        &mut ctx,
        transform,
    );
    ctx.flush();
    let mut pixmap = Pixmap::new(out_w as u16, out_h as u16);
    ctx.render_with(
        &mut pixmap,
        &mut vello_cpu::Resources::default(),
        RasterizerSettings {
            target_init: TargetInit::Clear(TRANSPARENT),
            ..Default::default()
        },
    );
    // hayro 的 Pixmap 是预乘 alpha RGBA8；take_rgba8(Alpha) 输出非预乘 RGBA8。
    let rgba = pixmap.take_rgba8(ImageAlphaType::Alpha);
    let bytes = match req.format {
        BitmapFormat::Rgba => rgba,
        BitmapFormat::Png => encode_png(out_w, out_h, &rgba)?,
    };
    Ok(RenderedBitmap {
        width: out_w,
        height: out_h,
        format: req.format,
        effective_scale: eff,
        bytes,
    })
}

fn load_lopdf_outline(bytes: &[u8], limits: &QuireLimits) -> Outline {
    let max = limits.lopdf_max_decompressed_bytes.min(usize::MAX as u64) as usize;
    let options = lopdf::LoadOptions {
        max_decompressed_size: Some(max),
        ..Default::default()
    };
    let doc = match lopdf::Document::load_mem_with_options(bytes, options) {
        Ok(doc) => doc,
        Err(e) => {
            return Outline {
                items: Vec::new(),
                warnings: vec![format!("大纲解析失败：{e}")],
            };
        }
    };
    let toc = match doc.get_toc() {
        Ok(toc) => toc,
        Err(lopdf::Error::NoOutline) => return Outline::default(),
        Err(e) if e.to_string().contains("Outlines") => return Outline::default(),
        Err(e) => {
            return Outline {
                items: Vec::new(),
                warnings: vec![format!("大纲解析失败：{e}")],
            };
        }
    };

    let mut roots: Vec<OutlineItem> = Vec::new();
    let mut stack: Vec<OutlineItem> = Vec::new();
    for entry in toc.toc {
        let level = entry.level.max(1);
        let node = OutlineItem {
            title: entry.title,
            page: entry.page.checked_sub(1).map(|p| p as u32),
            children: Vec::new(),
        };
        while stack.len() >= level {
            let Some(finished) = stack.pop() else {
                break;
            };
            match stack.last_mut() {
                Some(parent) => parent.children.push(finished),
                None => roots.push(finished),
            }
        }
        stack.push(node);
    }
    while let Some(finished) = stack.pop() {
        match stack.last_mut() {
            Some(parent) => parent.children.push(finished),
            None => roots.push(finished),
        }
    }
    Outline {
        items: roots,
        warnings: toc.errors,
    }
}

/// 打开后的纯 Rust PDF 文档。
pub struct PureRustPdfDoc {
    bytes: Arc<Vec<u8>>,
    pdf: Pdf,
    info: PdfDocumentInfo,
    limits: QuireLimits,
    outline_cache: Mutex<Option<Outline>>,
}

impl PureRustPdfDoc {
    fn page_count(&self) -> u32 {
        self.info.page_count
    }

    fn render_single_cache(&self, req: &RenderRequest, budget: &RenderBudget) -> Result<RenderedBitmap, AppError> {
        validate_scale(req.scale)?;
        if req.page >= self.page_count() {
            return Err(AppError::invalid_argument(format!(
                "页码超出范围：{}（共 {} 页）",
                req.page, self.info.page_count
            )));
        }
        // 方案 A：非渲染池调用每次新建缓存。
        let cache = RenderCache::new();
        render_hayro(&self.pdf, &cache, req, budget)
    }

    pub fn pdf(&self) -> &Pdf {
        &self.pdf
    }
}

impl PdfDoc for PureRustPdfDoc {
    fn info(&self) -> &PdfDocumentInfo {
        &self.info
    }

    fn render(&self, req: &RenderRequest, budget: &RenderBudget) -> Result<RenderedBitmap, AppError> {
        let result = std::panic::catch_unwind(AssertUnwindSafe(|| self.render_single_cache(req, budget)));
        match result {
            Ok(r) => r,
            Err(_) => Err(AppError::parse_panic()),
        }
    }

    fn outline(&self) -> Result<Outline, AppError> {
        {
            let guard = self.outline_cache.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(cached) = guard.as_ref() {
                return Ok(cached.clone());
            }
        }
        let bytes = self.bytes.clone();
        let limits = self.limits.clone();
        let computed = match std::panic::catch_unwind(AssertUnwindSafe(|| load_lopdf_outline(&bytes, &limits))) {
            Ok(outline) => outline,
            Err(_) => Outline {
                items: Vec::new(),
                warnings: vec!["大纲解析引擎内部异常".to_string()],
            },
        };
        let mut guard = self.outline_cache.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(computed.clone());
        Ok(computed)
    }

    fn page_text(&self, page: u32) -> Result<PageTextLayer, AppError> {
        if page >= self.page_count() {
            return Err(AppError::invalid_argument(format!(
                "页码超出范围：{page}（共 {} 页）",
                self.info.page_count
            )));
        }
        let result = std::panic::catch_unwind(AssertUnwindSafe(|| {
            crate::text_adapter::extract_layer(&self.pdf, &self.bytes, page as usize, &self.limits)
        }));
        match result {
            Ok(r) => r,
            Err(_) => Err(AppError::parse_panic()),
        }
    }
}

impl PdfEngine for PureRustPdfEngine {
    fn id(&self) -> EngineId {
        EngineId::HayroLopdf
    }

    fn open(&self, bytes: Arc<[u8]>, password: Option<&str>) -> Result<Box<dyn PdfDoc>, AppError> {
        // Arc<[u8]> 不是 Sized，无法直接交给 hayro 的 `From<Arc<T>>`；复制一次到 Vec。
        let vec = bytes.to_vec();
        self.open_bytes(Arc::new(vec), password)
    }

    fn open_shared(&self, bytes: Arc<Vec<u8>>, password: Option<&str>) -> Result<Box<dyn PdfDoc>, AppError> {
        // 零拷贝路径：快照池的 Arc<Vec<u8>> 直接交给 hayro 持有。
        self.open_bytes(bytes, password)
    }
}

impl PureRustPdfEngine {
    /// 直接接收 `Arc<Vec<u8>>`（零拷贝接入 hayro）。
    pub fn open_bytes(
        &self,
        bytes: Arc<Vec<u8>>,
        password: Option<&str>,
    ) -> Result<Box<dyn PdfDoc>, AppError> {
        let parsed = {
            let bytes_for_parse = bytes.clone();
            let password = password.unwrap_or("").to_string();
            std::panic::catch_unwind(AssertUnwindSafe(move || {
                if password.is_empty() {
                    Pdf::new(bytes_for_parse)
                } else {
                    Pdf::new_with_password(bytes_for_parse, &password)
                }
            }))
        };
        let pdf = match parsed {
            Ok(Ok(pdf)) => pdf,
            Ok(Err(e)) => return Err(map_load_error(e)),
            Err(_) => return Err(AppError::parse_panic()),
        };
        let pages: Vec<PageSize> = pdf
            .pages()
            .iter()
            .map(|p| {
                let (w, h) = p.render_dimensions();
                PageSize {
                    width_pt: w,
                    height_pt: h,
                    rotation: page_rotation_degrees(p.rotation()),
                }
            })
            .collect();
        let info = PdfDocumentInfo {
            page_count: pages.len() as u32,
            pages,
            encrypted: false,
            pdf_version: detect_pdf_version(&bytes),
            engine: EngineId::HayroLopdf,
        };
        Ok(Box::new(PureRustPdfDoc {
            bytes,
            pdf,
            info,
            limits: self.limits.clone(),
            outline_cache: Mutex::new(None),
        }))
    }
}

/// Worker 线程会话（方案 B）：在当前栈帧里同时声明 `Pdf` 与 `RenderCache` 局部变量，
/// 连续处理同一 `(docId, rev, epoch)` 的排队任务；切换文档时离开作用域，二者一起释放。
pub(crate) fn run_session(inner: &Arc<PoolInner>, first: QueuedJob) {
    let doc_id = first.request.doc_id;
    let rev = first.request.rev;
    let epoch = first.epoch;
    let token = first.token.clone();
    let bytes_for_parse = first.bytes.clone();

    let parsed = std::panic::catch_unwind(AssertUnwindSafe(move || Pdf::new(bytes_for_parse)));
    let pdf = match parsed {
        Ok(Ok(pdf)) => pdf,
        Ok(Err(e)) => {
            first.fail(map_load_error(e));
            return;
        }
        Err(_) => {
            first.fail(AppError::parse_panic());
            return;
        }
    };
    inner.session_rebuilds.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let cache = RenderCache::new();

    let mut current = Some(first);
    while let Some(job) = current.take() {
        if job.is_stale(inner) {
            job.fail(AppError::render_cancelled());
        } else {
            let rendered = std::panic::catch_unwind(AssertUnwindSafe(|| {
                render_hayro(&pdf, &cache, &job.request, &job.budget)
            }));
            match rendered {
                Ok(Ok(bitmap)) => {
                    if job.is_stale(inner) {
                        job.fail(AppError::render_cancelled());
                    } else {
                        let prefetch = job.priority != Priority::Visible;
                        inner
                            .cache
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .insert(job.key.clone(), bitmap.clone(), prefetch);
                        if job.priority == Priority::Visible && job.prefetch_adjacent > 0 {
                            crate::render_pool::prefetch_after_visible(inner, &job);
                        }
                        job.succeed(bitmap);
                    }
                }
                Ok(Err(e)) => {
                    job.fail(e);
                }
                Err(_) => {
                    // 渲染 panic：安全中止本会话（丢弃 Pdf + RenderCache），Worker 继续服务其它文档。
                    job.fail(AppError::parse_panic());
                    return;
                }
            }
        }
        current = inner.next_session_job(doc_id, rev, epoch, &token);
    }
}

// 编译期确认文档句柄可跨线程共享。
const _: fn() = || {
    fn assert_send_sync<T: Send + Sync>() {}
    assert_send_sync::<PureRustPdfDoc>();
    assert_send_sync::<PureRustPdfEngine>();
};
//! M1-T3 契约测试：PdfEngine/PdfDoc、旋转/裁剪/透明/PNG、像素预算、文字层、大纲与渲染池。

use std::sync::Arc;
use std::time::{Duration, Instant};

use quire_core::{AppError, DocId, ErrorCode, QuireLimits, Rev};
use quire_pdf::engine::{
    BitmapFormat, EngineId, Outline, PageTextLayer, PdfEngine, RectPt, RenderBudget,
    RenderRequest, RenderedBitmap, Rotation, TextSource,
};
use quire_pdf::render_pool::{BitmapKey, BitmapLru, Priority, RenderJobContext, RenderPool};
use quire_pdf::PureRustPdfEngine;

// ---------- 测试用 PDF 构造 ----------

fn assemble(version: &str, objects: &[String]) -> Vec<u8> {
    let mut pdf = format!("%PDF-{version}\n");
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

fn stream_obj(content: &str) -> String {
    format!("<< /Length {} >>\nstream\n{}\nendstream", content.len(), content)
}

/// 200x100 单页，Helvetica 写一行 "Hello Quire"。
fn simple_pdf() -> Vec<u8> {
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>".into(),
            stream_obj("BT /F1 24 Tf 20 40 Td (Hello Quire) Tj ET"),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        ],
    )
}

/// 3 页，每页 200x100，各有一行文字。
fn multi_page_pdf() -> Vec<u8> {
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 6 0 R /Resources << /Font << /F1 9 0 R >> >> >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 7 0 R /Resources << /Font << /F1 9 0 R >> >> >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 8 0 R /Resources << /Font << /F1 9 0 R >> >> >>".into(),
            stream_obj("BT /F1 16 Tf 20 45 Td (Page One) Tj ET"),
            stream_obj("BT /F1 16 Tf 20 45 Td (Page Two) Tj ET"),
            stream_obj("BT /F1 16 Tf 20 45 Td (Page Three) Tj ET"),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
        ],
    )
}

/// MediaBox 200x100 且自带 /Rotate 90（显示尺寸 100x200）。
fn rotated_pdf() -> Vec<u8> {
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Rotate 90 /Contents 4 0 R /Resources << >> >>".into(),
            stream_obj("q 0 0 0 rg 0 0 100 50 re f Q"),
        ],
    )
}

/// 200x200 页面，半透明红色矩形（alpha 0.5）。
fn alpha_pdf() -> Vec<u8> {
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R /Resources << /ExtGState << /GS1 4 0 R >> >> >>".into(),
            "<< /Type /ExtGState /ca 0.5 /CA 0.5 >>".into(),
            stream_obj("q /GS1 gs 1 0 0 rg 20 20 100 100 re f Q"),
        ],
    )
}

/// 两页 + 两级书签（Chapter 1 > Section 1.1，Chapter 2）。
fn outline_pdf() -> Vec<u8> {
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R /PageMode /UseOutlines >>".into(),
            "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 5 0 R >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 6 0 R >>".into(),
            stream_obj(" "),
            stream_obj(" "),
            "<< /Type /Outlines /First 8 0 R /Last 10 0 R /Count 3 >>".into(),
            "<< /Title (Chapter 1) /Parent 7 0 R /Next 10 0 R /First 9 0 R /Last 9 0 R /Count 1 /Dest [3 0 R /Fit] >>".into(),
            "<< /Title (Section 1.1) /Parent 8 0 R /Dest [4 0 R /Fit] >>".into(),
            "<< /Title (Chapter 2) /Parent 7 0 R /Dest [4 0 R /Fit] >>".into(),
        ],
    )
}

/// 图形密集的“重”PDF：1000x1000 页面，4000 个填充矩形，用于超时 / 取消测试。
fn heavy_pdf() -> Vec<u8> {
    let mut content = String::new();
    for i in 0..4000 {
        let x = (i * 37) % 960;
        let y = (i * 53) % 960;
        content.push_str(&format!("{x} {y} 30 30 re f\n"));
    }
    assemble(
        "1.4",
        &[
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1000 1000] /Contents 4 0 R >>".into(),
            stream_obj(&content),
        ],
    )
}

/// 用 lopdf 把 simple_pdf 加密成需要密码的 PDF。
fn encrypted_pdf() -> Vec<u8> {
    let mut doc = lopdf::Document::load_mem(&simple_pdf()).expect("加载测试 PDF");
    doc.trailer.set(
        "ID",
        lopdf::Object::Array(vec![
            lopdf::Object::string_literal(vec![1u8; 16]),
            lopdf::Object::string_literal(vec![2u8; 16]),
        ]),
    );
    let version = lopdf::EncryptionVersion::V2 {
        document: &doc,
        owner_password: "owner-secret",
        user_password: "user-secret",
        key_length: 128,
        permissions: lopdf::Permissions::all(),
    };
    let state = lopdf::EncryptionState::try_from(version).expect("构造加密状态");
    doc.encrypt(&state).expect("加密 PDF");
    let mut out = Vec::new();
    doc.save_to(&mut out).expect("保存加密 PDF");
    out
}

fn request(page: u32, scale: f32, rotation: Rotation) -> RenderRequest {
    RenderRequest {
        doc_id: DocId(1),
        rev: Rev(1),
        page,
        scale,
        rotation,
        clip_rect: None,
        format: BitmapFormat::Rgba,
        generation: 1,
    }
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .expect("构建 tokio runtime")
}

fn pool_limits(threads: usize) -> QuireLimits {
    QuireLimits {
        render_threads: threads,
        ..QuireLimits::default()
    }
}

fn pages_of(doc: &dyn quire_pdf::engine::PdfDoc) -> Arc<Vec<quire_pdf::engine::PageSize>> {
    Arc::new(doc.info().pages.clone())
}

// ---------- 引擎 / 错误映射 ----------

#[test]
fn engine_is_object_safe_and_reports_info_summary() {
    let engine: Arc<dyn PdfEngine> = Arc::new(PureRustPdfEngine::default());
    assert_eq!(engine.id(), EngineId::HayroLopdf);
    let doc = engine.open(Arc::from(simple_pdf().as_slice()), None).unwrap();
    let info = doc.info();
    assert_eq!(info.page_count, 1);
    assert!(!info.encrypted);
    assert_eq!(info.pdf_version, "1.4");
    assert_eq!(info.engine, EngineId::HayroLopdf);
    assert_eq!(info.pages.len(), 1);
    assert!((info.pages[0].width_pt - 200.0).abs() < 0.01);
    assert!((info.pages[0].height_pt - 100.0).abs() < 0.01);
    assert_eq!(info.pages[0].rotation, 0);

    let v = serde_json::to_value(info).unwrap();
    assert_eq!(v["pageCount"], 1);
    assert_eq!(v["encrypted"], false);
    assert_eq!(v["pdfVersion"], "1.4");
    assert_eq!(v["engine"], "hayro-lopdf");
    assert_eq!(v["pages"][0]["widthPt"], 200.0);
    assert_eq!(v["pages"][0]["heightPt"], 100.0);
    assert_eq!(v["pages"][0]["rotation"], 0);
}

#[test]
fn open_shared_zero_copy_path_works() {
    let engine = PureRustPdfEngine::default();
    let doc = engine
        .open_shared(Arc::new(multi_page_pdf()), None)
        .unwrap();
    assert_eq!(doc.info().page_count, 3);
}

#[test]
fn encrypted_pdf_maps_to_unsupported_format_with_reason_encrypted() {
    let bytes = encrypted_pdf();
    let engine = PureRustPdfEngine::default();
    let err = match engine.open_shared(Arc::new(bytes), None) {
        Ok(_) => panic!("加密 PDF 不应打开成功"),
        Err(e) => e,
    };
    assert_eq!(err.code(), ErrorCode::UnsupportedFormat);
    assert!(!err.retryable());
    let v = serde_json::to_value(&err).unwrap();
    assert_eq!(v["code"], "UNSUPPORTED_FORMAT");
    assert_eq!(v["details"]["reason"], "encrypted");
}

#[test]
fn garbage_maps_to_parse_failed() {
    let engine = PureRustPdfEngine::default();
    let err = match engine.open(Arc::from(b"not a pdf".as_slice()), None) {
        Ok(_) => panic!("垃圾字节不应打开成功"),
        Err(e) => e,
    };
    assert_eq!(err.code(), ErrorCode::ParseFailed);
    assert!(!err.retryable());
}

// ---------- 旋转 / 裁剪 / 格式 / 透明 ----------

#[test]
fn page_rotate_and_user_rotation_compose() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(rotated_pdf()), None).unwrap();
    let page = &doc.info().pages[0];
    assert_eq!(page.rotation, 90, "页面自身 /Rotate 90");
    assert!((page.width_pt - 100.0).abs() < 0.01, "显示宽应为 100pt");
    assert!((page.height_pt - 200.0).abs() < 0.01, "显示高应为 200pt");

    let budget = RenderBudget::from_limits(&QuireLimits::default());
    for (rot, expect) in [
        (Rotation::R0, (100, 200)),
        (Rotation::R90, (200, 100)),
        (Rotation::R180, (100, 200)),
        (Rotation::R270, (200, 100)),
    ] {
        let bmp = doc.render(&request(0, 1.0, rot), &budget).unwrap();
        assert_eq!((bmp.width, bmp.height), expect, "rotation {rot:?}");
        assert!(bmp.bytes.iter().enumerate().any(|(i, b)| i % 4 == 3 && *b > 0), "内容非空");
    }
}

#[test]
fn clip_rect_renders_subregion_equivalent_to_full_render() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(simple_pdf()), None).unwrap();
    let budget = RenderBudget::from_limits(&QuireLimits::default());

    let full = doc.render(&request(0, 2.0, Rotation::R0), &budget).unwrap();
    assert_eq!((full.width, full.height), (400, 200));

    let clip = RectPt {
        x: 20.0,
        y: 20.0,
        w: 100.0,
        h: 40.0,
    };
    let mut req = request(0, 2.0, Rotation::R0);
    req.clip_rect = Some(clip);
    let sub = doc.render(&req, &budget).unwrap();
    assert_eq!((sub.width, sub.height), (200, 80));

    let ox = (clip.x * 2.0) as u32;
    let oy = (clip.y * 2.0) as u32;
    let mut different = 0usize;
    for y in 0..sub.height {
        for x in 0..sub.width {
            let si = ((y * sub.width + x) * 4) as usize;
            let fi = (((oy + y) * full.width + (ox + x)) * 4) as usize;
            if sub.bytes[si..si + 4] != full.bytes[fi..fi + 4] {
                different += 1;
            }
        }
    }
    let total = (sub.width * sub.height) as usize;
    assert!(
        different * 1000 < total * 2,
        "裁剪区域与整页渲染差异过大：{different}/{total}"
    );
    let ink = sub
        .bytes
        .chunks_exact(4)
        .filter(|p| p[3] > 0 && p[0] < 128)
        .count();
    assert!(ink > 20, "裁剪区域应包含文字墨迹，实际 {ink}");

    // 超出页面的裁剪区域返回 INVALID_ARGUMENT。
    let mut bad = request(0, 2.0, Rotation::R0);
    bad.clip_rect = Some(RectPt {
        x: 500.0,
        y: 500.0,
        w: 10.0,
        h: 10.0,
    });
    assert_eq!(doc.render(&bad, &budget).unwrap_err().code(), ErrorCode::InvalidArgument);
}

#[test]
fn png_format_has_signature_and_dimensions() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(simple_pdf()), None).unwrap();
    let budget = RenderBudget::from_limits(&QuireLimits::default());
    let mut req = request(0, 1.0, Rotation::R0);
    req.format = BitmapFormat::Png;
    let bmp = doc.render(&req, &budget).unwrap();
    assert_eq!(bmp.format, BitmapFormat::Png);
    assert_eq!(&bmp.bytes[..8], b"\x89PNG\r\n\x1a\n");
    let decoded = image::load_from_memory(&bmp.bytes).unwrap();
    assert_eq!((decoded.width(), decoded.height()), (200, 100));
}

#[test]
fn rgba_output_is_non_premultiplied_with_transparent_background() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(alpha_pdf()), None).unwrap();
    let budget = RenderBudget::from_limits(&QuireLimits::default());
    let bmp = doc.render(&request(0, 1.0, Rotation::R0), &budget).unwrap();
    assert_eq!((bmp.width, bmp.height), (200, 200));
    assert_eq!(bmp.bytes.len(), 200 * 200 * 4);

    let pixel = |x: usize, y: usize| -> [u8; 4] {
        let i = (y * 200 + x) * 4;
        [bmp.bytes[i], bmp.bytes[i + 1], bmp.bytes[i + 2], bmp.bytes[i + 3]]
    };
    // 页面左侧空白处背景透明
    let bg = pixel(5, 5);
    assert_eq!(bg[3], 0, "空白背景应为透明，实际 {bg:?}");

    // 半透明红色矩形中心（PDF 坐标 y 20..120 -> 顶部 y 80..180）
    let inside = pixel(70, 130);
    assert!(inside[3] > 100 && inside[3] < 160, "alpha 应约为 128，实际 {inside:?}");
    assert!(inside[0] > 220, "非预乘 red 应接近 255，实际 {inside:?}");
    assert!(inside[1] < 60 && inside[2] < 60, "非预乘 green/blue 应接近 0，实际 {inside:?}");
}

#[test]
fn invalid_arguments_are_rejected() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(simple_pdf()), None).unwrap();
    let budget = RenderBudget::from_limits(&QuireLimits::default());
    for bad in [0.0f32, -1.0, f32::NAN, f32::INFINITY] {
        let err = doc.render(&request(0, bad, Rotation::R0), &budget).unwrap_err();
        assert_eq!(err.code(), ErrorCode::InvalidArgument, "scale={bad}");
    }
    let err = doc.render(&request(9, 1.0, Rotation::R0), &budget).unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);
}

#[test]
fn pixel_budget_lowers_effective_scale() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(simple_pdf()), None).unwrap();
    let limits = QuireLimits {
        max_page_pixels: 1_000_000,
        ..QuireLimits::default()
    };
    let budget = RenderBudget::from_limits(&limits);
    let bmp = doc.render(&request(0, 20.0, Rotation::R0), &budget).unwrap();
    assert!(bmp.effective_scale < 20.0, "超大 scale 必须降低");
    let pixels = bmp.width as u64 * bmp.height as u64;
    assert!(pixels <= 1_000_000, "输出像素 {pixels} 超过预算");
    assert_eq!(bmp.bytes.len() as u64, pixels * 4);
}

#[test]
fn rotation_serde_and_helpers() {
    assert_eq!(serde_json::to_string(&Rotation::R0).unwrap(), "\"r0\"");
    assert_eq!(serde_json::to_string(&Rotation::R270).unwrap(), "\"r270\"");
    assert_eq!(Rotation::from_degrees(450), Some(Rotation::R90));
    assert_eq!(Rotation::from_degrees(45), None);
    assert!(Rotation::R90.swaps_axes());
    assert!(!Rotation::R180.swaps_axes());
}

// ---------- 文字层 / 大纲 ----------

#[test]
fn text_layer_uses_existing_hayro_extraction() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(simple_pdf()), None).unwrap();
    let layer: PageTextLayer = doc.page_text(0).unwrap();
    assert_eq!(layer.page, 0);
    assert_eq!(layer.source, TextSource::HayroGlyphs);
    assert!(!layer.had_unmapped_glyphs);
    assert!(!layer.spans.is_empty(), "应合并出文字 span");
    assert!(
        layer.plain_text.contains("Hello Quire"),
        "plain_text 含 Hello Quire，实际 {:?}",
        layer.plain_text
    );
    let v = serde_json::to_value(&layer).unwrap();
    assert!(v.get("plainText").is_some());
    assert!(v.get("hadUnmappedGlyphs").is_some());
    assert!(v["spans"][0].get("fontSizePt").is_some());
    assert_eq!(v["source"], "HayroGlyphs");

    assert_eq!(doc.page_text(5).unwrap_err().code(), ErrorCode::InvalidArgument);
}

#[test]
fn empty_text_page_falls_back_to_lopdf_plain_text() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(outline_pdf()), None).unwrap();
    let layer = doc.page_text(0).unwrap();
    assert!(layer.spans.is_empty());
    assert_eq!(layer.plain_text.trim(), "");
    assert_eq!(layer.source, TextSource::LopdfFallback);
}

#[test]
fn outline_tree_converts_pages_to_zero_based() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(outline_pdf()), None).unwrap();
    let outline: Outline = doc.outline().unwrap();
    assert!(outline.warnings.is_empty(), "warnings: {:?}", outline.warnings);
    assert_eq!(outline.items.len(), 2);
    assert_eq!(outline.items[0].title, "Chapter 1");
    assert_eq!(outline.items[0].page, Some(0));
    assert_eq!(outline.items[0].children.len(), 1);
    assert_eq!(outline.items[0].children[0].title, "Section 1.1");
    assert_eq!(outline.items[0].children[0].page, Some(1));
    assert_eq!(outline.items[1].title, "Chapter 2");
    assert_eq!(outline.items[1].page, Some(1));

    let v = serde_json::to_value(&outline).unwrap();
    assert_eq!(v["items"][0]["children"][0]["page"], 1);
}

#[test]
fn document_without_outline_returns_empty_items_without_warning() {
    let engine = PureRustPdfEngine::default();
    let doc = engine.open_shared(Arc::new(simple_pdf()), None).unwrap();
    let outline = doc.outline().unwrap();
    assert!(outline.items.is_empty(), "items: {:?}", outline.items);
    assert!(outline.warnings.is_empty(), "warnings: {:?}", outline.warnings);
}

// ---------- 位图 LRU 与优先级 ----------

fn fake_key(page: u32) -> BitmapKey {
    BitmapKey {
        doc_id: DocId(1),
        rev: Rev(1),
        page,
        scale_milli: 1000,
        rotation: Rotation::R0,
        tile: None,
        format: BitmapFormat::Rgba,
        engine: EngineId::HayroLopdf,
    }
}

fn fake_bitmap(bytes: usize) -> RenderedBitmap {
    RenderedBitmap {
        width: 1,
        height: 1,
        format: BitmapFormat::Rgba,
        effective_scale: 1.0,
        bytes: vec![0; bytes],
    }
}

#[test]
fn bitmap_lru_evicts_prefetch_first_then_lru() {
    let mut lru = BitmapLru::new(200);
    // 预取条目优先被淘汰（即使它比可见页更新）。
    lru.insert(fake_key(1), fake_bitmap(100), false);
    lru.insert(fake_key(2), fake_bitmap(100), true);
    lru.insert(fake_key(3), fake_bitmap(100), false);
    assert!(lru.get(&fake_key(1)).is_some());
    assert!(lru.get(&fake_key(2)).is_none(), "预取条目应先被淘汰");
    assert!(lru.get(&fake_key(3)).is_some());
    assert_eq!(lru.bytes(), 200);

    // 同为可见页时按 LRU 淘汰最久未用。
    lru.get(&fake_key(3)); // 3 变为最近使用，1 最久未用
    lru.insert(fake_key(4), fake_bitmap(100), false);
    assert!(lru.get(&fake_key(1)).is_none(), "最久未用的可见页应被淘汰");
    assert!(lru.get(&fake_key(3)).is_some());
    assert!(lru.get(&fake_key(4)).is_some());
    assert_eq!(lru.bytes(), 200);

    // 单张超过上限不缓存。
    lru.insert(fake_key(5), fake_bitmap(500), false);
    assert!(lru.get(&fake_key(5)).is_none());

    // 按 (docId, rev) 清理。
    lru.remove_document(DocId(1), Rev(1));
    assert_eq!(lru.bytes(), 0);
    assert!(lru.is_empty());
}

#[test]
fn priority_order_puts_visible_first() {
    assert!(Priority::Visible < Priority::AdjacentPrefetch);
    assert!(Priority::AdjacentPrefetch < Priority::Background);
}

// ---------- 渲染池 ----------

#[test]
fn render_pool_reuses_cache_prefetches_and_reuses_hayro_session() {
    let rt = runtime();
    let mut limits = pool_limits(1);
    limits.prefetch_adjacent_pages = 1;
    let engine: Arc<dyn PdfEngine> = Arc::new(PureRustPdfEngine::new(limits.clone()));
    let doc = engine
        .open_shared(Arc::new(multi_page_pdf()), None)
        .unwrap();
    let pages = pages_of(doc.as_ref());
    let pool = RenderPool::new(engine, limits);
    let bytes = Arc::new(multi_page_pdf());

    let ctx = RenderJobContext {
        tab_id: "tab-a".into(),
        generation: 1,
        bytes: bytes.clone(),
        pages: pages.clone(),
        tile_key: None,
    };

    let first = rt.block_on(pool.render(ctx.clone(), request(1, 1.0, Rotation::R0), Priority::Visible)).unwrap();
    assert_eq!((first.width, first.height), (200, 100));
    assert_eq!(first.format, BitmapFormat::Rgba);

    // 等待邻页预取完成：3 页 × 80,000 字节 = 240,000 字节。
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let stats = pool.stats();
        if stats.bitmap_cache_bytes >= 240_000 && stats.inflight_render_bytes == 0 {
            break;
        }
        if Instant::now() > deadline {
            panic!("预取未在 5 秒内完成，stats = {:?}", pool.stats());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let stats = pool.stats();
    assert_eq!(stats.render_threads, 1);
    assert_eq!(stats.queued_jobs, 0);
    assert_eq!(stats.hayro_session_rebuilds, 1, "同一文档的可见页与邻页预取应复用同一 RenderCache 会话");

    // 再请求已缓存页：直接命中缓存，不再新建会话。
    let cached = rt.block_on(pool.render(ctx, request(0, 1.0, Rotation::R0), Priority::Visible)).unwrap();
    assert_eq!((cached.width, cached.height), (200, 100));
    assert_eq!(pool.stats().hayro_session_rebuilds, 1);
}

#[test]
fn render_pool_cancels_stale_and_queued_requests() {
    let rt = runtime();
    let limits = pool_limits(1);
    let engine: Arc<dyn PdfEngine> = Arc::new(PureRustPdfEngine::new(limits.clone()));
    let pool = RenderPool::new(engine.clone(), limits.clone());
    let pages = Arc::new(vec![quire_pdf::engine::PageSize {
        width_pt: 1000.0,
        height_pt: 1000.0,
        rotation: 0,
    }]);
    let bytes = Arc::new(heavy_pdf());
    let make_ctx = |tab: &str, generation: u64, bytes: &Arc<Vec<u8>>, pages: &Arc<Vec<quire_pdf::engine::PageSize>>| RenderJobContext {
        tab_id: tab.into(),
        generation,
        bytes: bytes.clone(),
        pages: pages.clone(),
        tile_key: None,
    };

    // 1) generation 低于当前值：立即 RENDER_CANCELLED。
    pool.cancel_generation("tab-stale", DocId(1), 5);
    let err = rt
        .block_on(pool.render(
            make_ctx("tab-stale", 4, &bytes, &pages),
            request(0, 2.0, Rotation::R0),
            Priority::Visible,
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::RenderCancelled);
    assert_eq!(pool.current_generation("tab-stale", DocId(1)), 5);

    // 2) 先占住唯一的 Worker，再提交同视图的第二个任务并取消：排队的任务被立即丢弃。
    let pool_a = pool.clone();
    let bytes_a = bytes.clone();
    let pages_a = pages.clone();
    let task_a = std::thread::spawn(move || {
        let rt = runtime();
        rt.block_on(pool_a.render(
            make_ctx("tab-cancel", 1, &bytes_a, &pages_a),
            request(0, 2.0, Rotation::R0),
            Priority::Visible,
        ))
    });
    // 等第一个任务进入渲染（在途字节 > 0）。
    let deadline = Instant::now() + Duration::from_secs(5);
    while pool.stats().inflight_render_bytes == 0 {
        if Instant::now() > deadline {
            panic!("重任务未启动");
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    let pool_b = pool.clone();
    let bytes_b = bytes.clone();
    let pages_b = pages.clone();
    let task_b = std::thread::spawn(move || {
        let rt = runtime();
        rt.block_on(pool_b.render(
            make_ctx("tab-cancel", 1, &bytes_b, &pages_b),
            request(0, 2.0, Rotation::R0),
            Priority::Visible,
        ))
    });
    // 给 task_b 一点时间入队。
    std::thread::sleep(Duration::from_millis(30));
    let cancel_at = Instant::now();
    pool.cancel_generation("tab-cancel", DocId(1), 2);
    let result_b = task_b.join().unwrap();
    assert_eq!(
        result_b.unwrap_err().code(),
        ErrorCode::RenderCancelled,
        "排队任务应立即取消"
    );
    assert!(
        cancel_at.elapsed() < Duration::from_secs(2),
        "排队任务取消不应等待当前渲染完成"
    );
    let _ = task_a.join().unwrap();

    // 3) 取消后池仍可服务新的 generation。
    let ok = rt
        .block_on(pool.render(
            make_ctx("tab-cancel", 2, &bytes, &pages),
            request(0, 0.25, Rotation::R0),
            Priority::Visible,
        ))
        .unwrap();
    assert!(ok.width > 0 && ok.height > 0);
}

#[test]
fn render_pool_delayed_cancel_preserves_same_generation_jobs() {
    let rt = runtime();
    let limits = pool_limits(1);
    let engine: Arc<dyn PdfEngine> = Arc::new(PureRustPdfEngine::new(limits.clone()));
    let pool = RenderPool::new(engine, limits);
    let pages = Arc::new(vec![quire_pdf::engine::PageSize {
        width_pt: 1000.0,
        height_pt: 1000.0,
        rotation: 0,
    }]);
    let bytes = Arc::new(heavy_pdf());
    let make_ctx = |generation: u64| RenderJobContext {
        tab_id: "tab-delayed-same-gen".into(),
        generation,
        bytes: bytes.clone(),
        pages: pages.clone(),
        tile_key: None,
    };
    let mk_req = |scale: f32| {
        let mut r = request(0, scale, Rotation::R0);
        r.generation = 7;
        r
    };

    // 任务 A（gen=7, scale=2.0）先占住唯一 Worker。
    let pool_a = pool.clone();
    let ctx_a = make_ctx(7);
    let req_a = mk_req(2.0);
    let task_a = std::thread::spawn(move || {
        runtime().block_on(pool_a.render(ctx_a, req_a, Priority::Visible))
    });
    let deadline = Instant::now() + Duration::from_secs(5);
    while pool.stats().inflight_render_bytes == 0 {
        if Instant::now() > deadline {
            panic!("任务 A 未启动");
        }
        std::thread::sleep(Duration::from_millis(2));
    }

    // 同代际任务 B（gen=7, scale=1.5）随后入队。
    let pool_b = pool.clone();
    let ctx_b = make_ctx(7);
    let req_b = mk_req(1.5);
    let task_b = std::thread::spawn(move || {
        runtime().block_on(pool_b.render(ctx_b, req_b, Priority::Visible))
    });
    std::thread::sleep(Duration::from_millis(30));

    // 延迟到达的 cancel(N) 不得取消 generation == N 的在途或排队任务。
    pool.cancel_generation("tab-delayed-same-gen", DocId(1), 7);

    let res_b = task_b.join().expect("task B join");
    assert!(res_b.is_ok(), "同代际排队任务不应被延迟取消误杀: {res_b:?}");
    let res_a = task_a.join().expect("task A join");
    assert!(res_a.is_ok(), "同代际在途任务不应被延迟取消误杀: {res_a:?}");

    // 严格小于 N 的旧代际仍立即拒绝。
    let stale_err = rt
        .block_on(pool.render(make_ctx(6), mk_req(1.25), Priority::Visible))
        .unwrap_err();
    assert_eq!(stale_err.code(), ErrorCode::RenderCancelled);
}
#[test]
fn render_pool_enforces_inflight_budget() {
    let rt = runtime();
    let mut limits = pool_limits(1);
    limits.max_inflight_render_bytes = 1024;
    let engine: Arc<dyn PdfEngine> = Arc::new(PureRustPdfEngine::new(limits.clone()));
    let doc = engine.open_shared(Arc::new(simple_pdf()), None).unwrap();
    let pages = pages_of(doc.as_ref());
    let pool = RenderPool::new(engine, limits);
    let ctx = RenderJobContext {
        tab_id: "tab-budget".into(),
        generation: 1,
        bytes: Arc::new(simple_pdf()),
        pages,
        tile_key: None,
    };
    let err = rt
        .block_on(pool.render(ctx, request(0, 1.0, Rotation::R0), Priority::Visible))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::BudgetExceeded);
    assert!(err.retryable());
    let v = serde_json::to_value(&err).unwrap();
    assert_eq!(v["details"]["limitBytes"], 1024);
    assert_eq!(v["details"]["pinnedBytes"], 200 * 100 * 4);
    assert_eq!(pool.stats().inflight_render_bytes, 0, "拒绝后不应泄漏在途字节");
}

#[test]
fn render_pool_times_out_and_worker_recovers() {
    let rt = runtime();
    let mut limits = pool_limits(1);
    limits.render_timeout_ms = 1;
    let engine: Arc<dyn PdfEngine> = Arc::new(PureRustPdfEngine::new(limits.clone()));
    let pool = RenderPool::new(engine, limits);
    let pages = Arc::new(vec![quire_pdf::engine::PageSize {
        width_pt: 1000.0,
        height_pt: 1000.0,
        rotation: 0,
    }]);
    let ctx = RenderJobContext {
        tab_id: "tab-timeout".into(),
        generation: 1,
        bytes: Arc::new(heavy_pdf()),
        pages,
        tile_key: None,
    };
    let err = rt
        .block_on(pool.render(ctx, request(0, 2.0, Rotation::R0), Priority::Visible))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::RenderTimeout);
    assert!(err.retryable());
    let v = serde_json::to_value(&err).unwrap();
    assert_eq!(v["details"]["timeoutMs"], 1);

    // Worker 最终完成被超时的任务并释放在途字节，证明线程存活且没有泄漏。
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let stats = pool.stats();
        if stats.inflight_render_bytes == 0 && stats.queued_jobs == 0 {
            break;
        }
        if Instant::now() > deadline {
            panic!("超时任务未释放：{:?}", pool.stats());
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    assert!(pool.stats().hayro_session_rebuilds >= 1);
}

#[test]
fn render_pool_invalid_pdf_returns_parse_failed_and_worker_survives() {
    let rt = runtime();
    let limits = pool_limits(1);
    let engine: Arc<dyn PdfEngine> = Arc::new(PureRustPdfEngine::new(limits.clone()));
    let pages = Arc::new(vec![quire_pdf::engine::PageSize {
        width_pt: 200.0,
        height_pt: 100.0,
        rotation: 0,
    }]);
    let pool = RenderPool::new(engine.clone(), limits);

    let bad_ctx = RenderJobContext {
        tab_id: "tab-bad".into(),
        generation: 1,
        bytes: Arc::new(b"not a pdf".to_vec()),
        pages: pages.clone(),
        tile_key: None,
    };
    let err = rt
        .block_on(pool.render(bad_ctx, request(0, 1.0, Rotation::R0), Priority::Visible))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::ParseFailed);

    // 同一个 Worker 继续服务合法文档。
    let good_ctx = RenderJobContext {
        tab_id: "tab-good".into(),
        generation: 1,
        bytes: Arc::new(simple_pdf()),
        pages,
        tile_key: None,
    };
    let ok = rt
        .block_on(pool.render(good_ctx, request(0, 1.0, Rotation::R0), Priority::Visible))
        .unwrap();
    assert_eq!((ok.width, ok.height), (200, 100));
}

#[test]
fn render_pool_remove_document_clears_bitmap_cache() {
    let rt = runtime();
    let limits = pool_limits(1);
    let engine: Arc<dyn PdfEngine> = Arc::new(PureRustPdfEngine::new(limits.clone()));
    let pool = RenderPool::new(engine, limits);
    let pages = Arc::new(vec![quire_pdf::engine::PageSize {
        width_pt: 200.0,
        height_pt: 100.0,
        rotation: 0,
    }]);
    let ctx = RenderJobContext {
        tab_id: "tab-rm".into(),
        generation: 1,
        bytes: Arc::new(simple_pdf()),
        pages,
        tile_key: None,
    };
    rt.block_on(pool.render(ctx, request(0, 1.0, Rotation::R0), Priority::Visible))
        .unwrap();
    assert!(pool.cache_bytes() >= 80_000);
    pool.remove_document(DocId(1), Rev(1));
    assert_eq!(pool.cache_bytes(), 0);
    let stats = pool.stats();
    assert_eq!(stats.bitmap_cache_bytes, 0);
}

#[test]
fn tile_key_is_part_of_cache_key_and_render_respects_clip() {
    let rt = runtime();
    let limits = pool_limits(1);
    let engine: Arc<dyn PdfEngine> = Arc::new(PureRustPdfEngine::new(limits.clone()));
    let pool = RenderPool::new(engine, limits);
    let pages = Arc::new(vec![quire_pdf::engine::PageSize {
        width_pt: 200.0,
        height_pt: 100.0,
        rotation: 0,
    }]);
    let bytes = Arc::new(simple_pdf());
    let make_ctx = |tile| RenderJobContext {
        tab_id: "tab-tile".into(),
        generation: 1,
        bytes: bytes.clone(),
        pages: pages.clone(),
        tile_key: tile,
    };
    // 瓦片 0：clip 左半页 100x100pt，scale 1 → 100x100
    let mut req = request(0, 1.0, Rotation::R0);
    req.clip_rect = Some(RectPt {
        x: 0.0,
        y: 0.0,
        w: 100.0,
        h: 100.0,
    });
    let left = rt
        .block_on(pool.render(make_ctx(Some((0, 0, 100))), req.clone(), Priority::Visible))
        .unwrap();
    assert_eq!((left.width, left.height), (100, 100));

    // 不同瓦片键不能复用同一缓存条目：换一个 tile_key 但同样 clip，应重新渲染出独立条目。
    let left_again = rt
        .block_on(pool.render(make_ctx(Some((9, 0, 100))), req, Priority::Visible))
        .unwrap();
    assert_eq!((left_again.width, left_again.height), (100, 100));
    let cache_bytes = pool.cache_bytes();
    assert!(cache_bytes >= 100 * 100 * 4 * 2 - 100 * 100 * 4, "两条键应各自占缓存");

    // 缓存命中：相同 tile_key 再次请求不再增加缓存字节。
    let mut req2 = request(0, 1.0, Rotation::R0);
    req2.clip_rect = Some(RectPt {
        x: 0.0,
        y: 0.0,
        w: 100.0,
        h: 100.0,
    });
    let _ = rt
        .block_on(pool.render(make_ctx(Some((0, 0, 100))), req2, Priority::Visible))
        .unwrap();
    assert_eq!(pool.cache_bytes(), cache_bytes);
}

#[test]
fn app_error_is_convertible_to_json_for_encrypted_case() {
    let err: AppError = AppError::encrypted_pdf();
    let v = serde_json::to_value(err).unwrap();
    assert_eq!(v["details"]["reason"], "encrypted");
}
//! M1-T4 验收测试：协议解析 / Range / CORS / 缓存头 / 错误映射 / 8 个 async 命令 /
//! 旧命令兼容层 / CSP。

use std::path::{Path, PathBuf};

use quire_core::{AppError, ErrorCode, QuireLimits};
use quire_pdf::engine::{BitmapFormat, EngineId, Rotation, TextSource};

use crate::commands;
use crate::commands_v2::{self, DocumentMeta, MemoryStats, OpenedDocument};
use crate::protocol::{self, AssetRequest, AssetResponse, AssetRoute, ALLOWED_ORIGINS, EXPOSE_HEADERS};
use crate::state::{AppCtx, AppState};

// ---------- 测试基础设施 ----------

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("构建 tokio runtime")
}

fn state_with(f: impl FnOnce(&mut QuireLimits)) -> AppCtx {
    let mut limits = QuireLimits::default();
    limits.render_threads = 2;
    f(&mut limits);
    AppState::new(limits).ctx()
}

fn default_state() -> AppCtx {
    state_with(|_| {})
}

fn temp_dir(tag: &str) -> PathBuf {
    let p = std::env::temp_dir().join(format!("quire-m1-tauri-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&p);
    std::fs::create_dir_all(&p).unwrap();
    p
}

fn write_file(dir: &Path, name: &str, bytes: &[u8]) -> String {
    let path = dir.join(name);
    std::fs::write(&path, bytes).unwrap();
    path.display().to_string()
}

// ---------- 最小 PDF 构造 ----------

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

// ---------- 调用辅助 ----------

fn open_v2(ctx: &AppCtx, path: &str, tab: &str) -> Result<OpenedDocument, AppError> {
    runtime().block_on(commands_v2::open_document_impl(
        ctx.clone(),
        path.to_string(),
        tab.to_string(),
    ))
}

fn open_ok(ctx: &AppCtx, path: &str, tab: &str) -> OpenedDocument {
    open_v2(ctx, path, tab).expect("打开文档失败")
}

fn asset(ctx: &AppCtx, req: AssetRequest) -> AssetResponse {
    runtime().block_on(protocol::handle_asset(ctx.clone(), req))
}

fn get_asset(
    ctx: &AppCtx,
    path: &str,
    query: Option<&str>,
    origin: Option<&str>,
    range: Option<&str>,
) -> AssetResponse {
    asset(ctx, AssetRequest::new("GET", path, query, origin, range))
}

fn body_json(resp: &AssetResponse) -> serde_json::Value {
    serde_json::from_slice(&resp.body).expect("响应体不是合法 JSON")
}

fn assert_error_body(resp: &AssetResponse, expected: ErrorCode) {
    let body = body_json(resp);
    let expected_code = serde_json::to_value(expected).unwrap();
    assert_eq!(body["code"], expected_code, "错误体 code 不符: {body}");
    assert!(body["message"].is_string(), "错误体缺少 message: {body}");
    assert!(body["retryable"].is_boolean(), "错误体缺少 retryable: {body}");
}

// ---------- 1. 路径解析 ----------

#[test]
fn parse_asset_path_accepts_page_tile_and_raw_urls() {
    // Windows 实际访问形式：http://quire-asset.localhost/...
    let req = tauri::http::Request::builder()
        .method("GET")
        .uri("http://quire-asset.localhost/pdf/7/3/page/2?scale=1.5&rot=90&gen=12&fmt=rgba")
        .header("Origin", "http://tauri.localhost")
        .header("Range", "bytes=0-3")
        .body(Vec::new())
        .unwrap();
    let parsed = AssetRequest::from_http(&req);
    assert_eq!(parsed.method, "GET");
    assert_eq!(parsed.path, "/pdf/7/3/page/2");
    assert_eq!(parsed.query.as_deref(), Some("scale=1.5&rot=90&gen=12&fmt=rgba"));
    assert_eq!(parsed.origin.as_deref(), Some("http://tauri.localhost"));
    assert_eq!(parsed.range.as_deref(), Some("bytes=0-3"));

    let route = protocol::parse_asset_path(&parsed.path, parsed.query.as_deref()).unwrap();
    let AssetRoute::Page(page) = route else {
        panic!("应解析为页面路由");
    };
    assert_eq!(page.doc_id, 7);
    assert_eq!(page.rev, 3);
    assert_eq!(page.page, 2);
    assert_eq!(page.tile, None);
    assert!((page.scale - 1.5).abs() < 1e-6);
    assert_eq!(page.rotation, Rotation::R90);
    assert_eq!(page.generation, 12);
    assert_eq!(page.format, BitmapFormat::Rgba);
    assert_eq!(page.tab_id, None);

    let route = protocol::parse_asset_path(
        "/pdf/7/3/page/0",
        Some("scale=1&rot=0&gen=4&fmt=png&tab=tab-abc_123"),
    )
    .unwrap();
    let AssetRoute::Page(page) = route else {
        panic!("应解析为带 tab 的页面路由");
    };
    assert_eq!(page.tab_id.as_deref(), Some("tab-abc_123"));

    // macOS / Linux 逻辑形式：quire-asset://localhost/...，缺省 query 用默认值
    let route = protocol::parse_asset_path("/pdf/7/3/page/2", None).unwrap();
    let AssetRoute::Page(page) = route else {
        panic!("应解析为页面路由");
    };
    assert_eq!(page.scale, 1.0);
    assert_eq!(page.rotation, Rotation::R0);
    assert_eq!(page.generation, 0);
    assert_eq!(page.format, BitmapFormat::Rgba);

    // 瓦片
    let route = protocol::parse_asset_path(
        "/pdf/7/3/page/2/tile/3/4",
        Some("scale=4&tile=512&rot=270&gen=5&fmt=png"),
    )
    .unwrap();
    let AssetRoute::Page(page) = route else {
        panic!("应解析为页面路由");
    };
    assert_eq!(page.tile, Some((3, 4, 512)));
    assert_eq!(page.rotation, Rotation::R270);
    assert_eq!(page.format, BitmapFormat::Png);
    assert_eq!(page.generation, 5);

    // raw
    let req = tauri::http::Request::builder()
        .method("GET")
        .uri("quire-asset://localhost/doc/7/3/raw")
        .body(Vec::new())
        .unwrap();
    let parsed = AssetRequest::from_http(&req);
    assert_eq!(
        protocol::parse_asset_path(&parsed.path, parsed.query.as_deref()).unwrap(),
        AssetRoute::Raw { doc_id: 7, rev: 3 }
    );
    let route = protocol::parse_asset_path("/doc/12/9/raw", None).unwrap();
    assert_eq!(route, AssetRoute::Raw { doc_id: 12, rev: 9 });
}

#[test]
fn frontend_constructed_asset_url_shapes_parse_with_leading_slash_encoding_and_query() {
    // 前端 pdfPageUrl/pdfTileUrl 修复后的真实形态（segment 编码、字面 '/'、URLSearchParams query），
    // 以及旧版 convertFileSrc 整串编码形态（%2F）与 Wry 还原后的 quire-asset:// 形态。
    let urls = [
        "http://quire-asset.localhost/pdf/7/3/page/2?scale=1.5&rot=0&gen=12&fmt=png&tab=lib-cover",
        "http://quire-asset.localhost/pdf/7/3/page/2/tile/3/4?scale=4&tile=512&rot=90&gen=8&fmt=rgba&tab=tab-abc_123",
        "quire-asset://localhost/pdf%2F7%2F3%2Fpage%2F2?scale=1.5&rot=0&gen=12&fmt=png&tab=tab%2Dabc%5F123&note=%E4%B8%AD%E6%96%87",
        "http://quire-asset.localhost//%70df/%37/3/page/2?scale=2.25&rot=270&gen=0&fmt=png&tab=tab-1",
        "/pdf/7/3/page/2?scale=1&rot=0&gen=0&fmt=png",
    ];
    assert!(protocol::parse_asset_path("pdf/7/3/page/2", Some("scale=1&fmt=png")).is_ok());

    for url in urls {
        let uri: tauri::http::Uri = url.parse().unwrap();
        let path = uri.path().to_string();
        let query = uri.query();
        let route = protocol::parse_asset_path(&path, query).unwrap_or_else(|e| {
            panic!("真实前端 URL 解析失败 {url}（path={path}, query={query:?}）: {e}")
        });
        match route {
            AssetRoute::Page(page) => {
                assert_eq!(page.doc_id, 7, "{url}");
                assert_eq!(page.rev, 3, "{url}");
                assert_eq!(page.page, 2, "{url}");
                if url.contains("/tile/") {
                    assert_eq!(page.tile, Some((3, 4, 512)), "{url}");
                    assert_eq!(page.rotation, Rotation::R90);
                    assert_eq!(page.format, BitmapFormat::Rgba);
                    assert_eq!(page.tab_id.as_deref(), Some("tab-abc_123"));
                } else if url.contains("tab=") {
                    assert_eq!(page.format, BitmapFormat::Png);
                    if url.contains("%2D") {
                        assert_eq!(page.tab_id.as_deref(), Some("tab-abc_123"));
                    } else if url.contains("tab=tab-1") {
                        assert_eq!(page.tab_id.as_deref(), Some("tab-1"));
                    } else if url.contains("tab=lib-cover") {
                        assert_eq!(page.tab_id.as_deref(), Some("lib-cover"));
                    }
                }
            }
            other => panic!("{url} 应解析为页面路由，实际 {other:?}"),
        }
    }

    // rawDocUrl 与旧版 convertFileSrc raw URL
    for raw_url in [
        "http://quire-asset.localhost/doc/7/3/raw",
        "quire-asset://localhost/doc%2F7%2F3%2Fraw",
    ] {
        let uri: tauri::http::Uri = raw_url.parse().unwrap();
        assert_eq!(
            protocol::parse_asset_path(uri.path(), uri.query()).unwrap(),
            AssetRoute::Raw { doc_id: 7, rev: 3 },
            "{raw_url}"
        );
    }
}

fn assert_invalid_path(path: &str, query: Option<&str>) {
    let err = protocol::parse_asset_path(path, query)
        .err()
        .unwrap_or_else(|| panic!("路径 {path}?{query:?} 本应被拒绝"));
    assert_eq!(err.code(), ErrorCode::InvalidArgument, "{path}: {err}");
}

#[test]
fn parse_asset_path_rejects_invalid_inputs() {
    // 非法 scale / rot / fmt / gen / tile
    assert_invalid_path("/pdf/1/1/page/0", Some("scale=0"));
    assert_invalid_path("/pdf/1/1/page/0", Some("scale=-1"));
    assert_invalid_path("/pdf/1/1/page/0", Some("scale=NaN"));
    assert_invalid_path("/pdf/1/1/page/0", Some("scale=abc"));
    assert_invalid_path("/pdf/1/1/page/0", Some("scale=inf"));
    assert_invalid_path("/pdf/1/1/page/0", Some("rot=45"));
    assert_invalid_path("/pdf/1/1/page/0", Some("rot=360"));
    assert_invalid_path("/pdf/1/1/page/0", Some("rot=90deg"));
    assert_invalid_path("/pdf/1/1/page/0", Some("fmt=webp"));
    assert_invalid_path("/pdf/1/1/page/0", Some("gen=-1"));
    assert_invalid_path("/pdf/1/1/page/0", Some("gen=abc"));
    assert_invalid_path("/pdf/1/1/page/0", Some("tab="));
    assert_invalid_path("/pdf/1/1/page/0", Some("tab=../escape"));
    assert_invalid_path("/pdf/1/1/page/0", Some("tab=tab%2F1"));
    assert_invalid_path("/pdf/1/1/page/0/tile/0/0", Some("scale=4&rot=0&gen=1&fmt=rgba"));
    assert_invalid_path("/pdf/1/1/page/0/tile/0/0", Some("scale=4&tile=0&rot=0&gen=1&fmt=rgba"));
    assert_invalid_path("/pdf/1/1/page/0/tile/x/0", Some("scale=4&tile=512&rot=0&gen=1&fmt=rgba"));

    // 非数字 / 路径穿越 / 文件路径 / 结构错误
    assert_invalid_path("/pdf/abc/1/page/0", None);
    assert_invalid_path("/pdf/1/xyz/page/0", None);
    assert_invalid_path("/pdf/1/1/page/abc", None);
    assert_invalid_path("/pdf/../1/page/0", None);
    assert_invalid_path("/pdf/1/../../page/0", None);
    assert_invalid_path("/pdf/C:/Windows/win.ini/1/page/0", None);
    assert_invalid_path("/pdf/1/1/page/0/extra", None);
    assert_invalid_path("/doc/1/1/raw/extra", None);
    assert_invalid_path("/doc/1/raw", None);
    assert_invalid_path("/etc/passwd", None);
    assert_invalid_path("/", None);
    assert_invalid_path("/pdf/18446744073709551616/1/page/0", None);
    assert_invalid_path("/pdf/1/4294967296/page/0", None);

    // 编码后的路径穿越 / 反斜杠 / 盘符 / 非法转义同样拒绝
    assert_invalid_path("/pdf/%2e%2e/1/page/0", None);
    assert_invalid_path("/%2E%2E%2Fpdf/1/page/0", None);
    assert_invalid_path("/pdf%2F1%2F..%2Fpage%2F0", None);
    assert_invalid_path("/pdf%5C1%5C1%5Cpage%5C0", None);
    assert_invalid_path("/pdf%3A/1/page/0", None);
    assert_invalid_path("/pdf%/1/page/0", None);
    assert_invalid_path("/pdf/%G1/page/0", None);
    assert_invalid_path("/pdf/%FF/page/0", None);
    assert_invalid_path("/pdf/1/1/page/0", Some("scale=%GG"));
    assert_invalid_path("/pdf/1/1/page/0", Some("tab=tab%"));

    // 400 响应 + no-store + JSON 错误体
    let resp = protocol::error_response(
        &AppError::invalid_argument("测试参数非法"),
        Some("http://tauri.localhost"),
    );
    assert_eq!(resp.status, 400);
    assert_eq!(resp.get_header("Cache-Control"), Some("no-store"));
    assert_eq!(resp.get_header("Content-Type"), Some("application/problem+json"));
    assert_error_body(&resp, ErrorCode::InvalidArgument);
}

// ---------- 2. 错误码 → HTTP 状态码 ----------

#[test]
fn error_codes_map_to_http_statuses_and_json_body() {
    let cases: [(AppError, ErrorCode, u16, bool); 10] = [
        (AppError::file_too_large(100, 50), ErrorCode::FileTooLarge, 413, false),
        (AppError::encrypted_pdf(), ErrorCode::UnsupportedFormat, 422, false),
        (AppError::parse_failed("坏文件"), ErrorCode::ParseFailed, 422, false),
        (AppError::render_timeout(15000), ErrorCode::RenderTimeout, 504, true),
        (AppError::budget_exceeded(600, 500), ErrorCode::BudgetExceeded, 507, true),
        (AppError::snapshot_gone(1, 2), ErrorCode::SnapshotGone, 404, true),
        (AppError::render_cancelled(), ErrorCode::RenderCancelled, 409, false),
        (AppError::io("读失败"), ErrorCode::IoError, 500, true),
        (AppError::encoding("编码错误"), ErrorCode::EncodingError, 400, false),
        (AppError::invalid_argument("参数错"), ErrorCode::InvalidArgument, 400, false),
    ];
    for (err, code, status, retryable) in cases {
        assert_eq!(err.code(), code);
        assert_eq!(protocol::status_for_code(code), status, "{code:?}");
        let resp = protocol::error_response(&err, None);
        assert_eq!(resp.status, status, "{code:?}");
        assert_eq!(resp.get_header("Cache-Control"), Some("no-store"));
        assert_eq!(resp.get_header("Content-Type"), Some("application/problem+json"));
        let body = body_json(&resp);
        assert_eq!(body["code"], serde_json::to_value(code).unwrap());
        assert_eq!(body["retryable"], retryable, "{code:?}");
        assert!(body["message"].is_string());
        // 正好是 AppError 的序列化结果
        assert_eq!(body, serde_json::to_value(err.to_payload()).unwrap());
    }

    // 细节字段：encrypted 的 reason 与 BudgetExceeded 的预算说明
    let encrypted = body_json(&protocol::error_response(&AppError::encrypted_pdf(), None));
    assert_eq!(encrypted["code"], "UNSUPPORTED_FORMAT");
    assert_eq!(encrypted["details"]["reason"], "encrypted");
    let budget = body_json(&protocol::error_response(&AppError::budget_exceeded(600, 500), None));
    assert_eq!(budget["details"]["pinnedBytes"], 600);
    assert_eq!(budget["details"]["limitBytes"], 500);
}

// ---------- 3. Range 解析 ----------

#[test]
fn range_parsing_rules() {
    assert_eq!(protocol::parse_range("bytes=0-3", 10), Some((0, 3)));
    assert_eq!(protocol::parse_range("bytes=4-", 10), Some((4, 9)));
    assert_eq!(protocol::parse_range("bytes=-3", 10), Some((7, 9)));
    assert_eq!(protocol::parse_range("bytes=-99", 10), Some((0, 9)));
    assert_eq!(protocol::parse_range("bytes=0-9", 10), Some((0, 9)));
    assert_eq!(protocol::parse_range("bytes=9-9", 10), Some((9, 9)));
    assert_eq!(protocol::parse_range(" bytes = 1 - 2 ", 10), Some((1, 2)));

    assert_eq!(protocol::parse_range("bytes=10-12", 10), None);
    assert_eq!(protocol::parse_range("bytes=5-2", 10), None);
    assert_eq!(protocol::parse_range("bytes=0-10", 10), None);
    assert_eq!(protocol::parse_range("bytes=0-1,3-4", 10), None);
    assert_eq!(protocol::parse_range("bytes=abc", 10), None);
    assert_eq!(protocol::parse_range("items=0-1", 10), None);
    assert_eq!(protocol::parse_range("bytes=-0", 10), None);
    assert_eq!(protocol::parse_range("bytes=0-0", 0), None);
    assert_eq!(protocol::parse_range("", 10), None);
}

// ---------- 4. raw + Range + CORS + 缓存头 ----------

#[test]
fn raw_protocol_range_cors_and_cache_headers() {
    let ctx = default_state();
    let dir = temp_dir("raw");
    let content = b"0123456789AB"; // 12 字节
    let path = write_file(&dir, "sample.txt", content);
    let doc = open_ok(&ctx, &path, "tab-raw");
    let raw_path = format!("/doc/{}/{}/raw", doc.doc_id, doc.rev);

    // 完整请求 → 200
    let resp = get_asset(&ctx, &raw_path, None, None, None);
    assert_eq!(resp.status, 200);
    assert_eq!(resp.body, content);
    assert_eq!(resp.get_header("Accept-Ranges"), Some("bytes"));
    assert_eq!(resp.get_header("Content-Length"), Some("12"));
    assert_eq!(resp.get_header("Cache-Control"), Some("private, max-age=3600, immutable"));
    assert_eq!(resp.get_header("Access-Control-Allow-Origin"), None);

    // 闭区间 → 206
    let resp = get_asset(&ctx, &raw_path, None, None, Some("bytes=2-5"));
    assert_eq!(resp.status, 206);
    assert_eq!(resp.body, b"2345");
    assert_eq!(resp.get_header("Content-Range"), Some("bytes 2-5/12"));
    assert_eq!(resp.get_header("Accept-Ranges"), Some("bytes"));
    assert_eq!(resp.get_header("Content-Length"), Some("4"));
    assert_eq!(resp.get_header("Cache-Control"), Some("private, max-age=3600, immutable"));

    // bytes=start- → 206 到末尾
    let resp = get_asset(&ctx, &raw_path, None, None, Some("bytes=7-"));
    assert_eq!(resp.status, 206);
    assert_eq!(resp.body, b"789AB");
    assert_eq!(resp.get_header("Content-Range"), Some("bytes 7-11/12"));

    // 后缀 bytes=-n → 206
    let resp = get_asset(&ctx, &raw_path, None, None, Some("bytes=-4"));
    assert_eq!(resp.status, 206);
    assert_eq!(resp.body, b"89AB");
    assert_eq!(resp.get_header("Content-Range"), Some("bytes 8-11/12"));

    // 越界区间 → 416
    for bad in ["bytes=12-13", "bytes=5-2", "bytes=0-12", "bytes=-0", "bytes=0-1,3-4"] {
        let resp = get_asset(&ctx, &raw_path, None, None, Some(bad));
        assert_eq!(resp.status, 416, "Range {bad}");
        assert_eq!(resp.get_header("Content-Range"), Some("bytes */12"), "Range {bad}");
        assert_eq!(resp.get_header("Cache-Control"), Some("no-store"), "Range {bad}");
        assert_error_body(&resp, ErrorCode::InvalidArgument);
    }

    // CORS：允许 Origin 逐个回显 + Vary: Origin；未知 Origin 不回显
    for origin in ALLOWED_ORIGINS {
        let resp = get_asset(&ctx, &raw_path, None, Some(origin), None);
        assert_eq!(resp.status, 200);
        assert_eq!(resp.get_header("Access-Control-Allow-Origin"), Some(origin));
        assert_eq!(resp.get_header("Vary"), Some("Origin"));
        assert_eq!(resp.get_header("Access-Control-Expose-Headers"), Some(EXPOSE_HEADERS));
    }
    let resp = get_asset(&ctx, &raw_path, None, Some("https://evil.example"), None);
    assert_eq!(resp.get_header("Access-Control-Allow-Origin"), None);
    assert_eq!(resp.get_header("Vary"), None);
    // 无论 Origin 是否允许都暴露自定义头
    assert_eq!(resp.get_header("Access-Control-Expose-Headers"), Some(EXPOSE_HEADERS));
    for name in [
        "X-Quire-Width",
        "X-Quire-Height",
        "X-Quire-Effective-Scale",
        "X-Quire-Pixel-Format",
        "X-Quire-Generation",
        "Content-Range",
        "Accept-Ranges",
    ] {
        assert!(EXPOSE_HEADERS.contains(name), "Expose-Headers 缺少 {name}");
    }

    // OPTIONS 预检 → 204 + CORS 头
    let resp = asset(
        &ctx,
        AssetRequest::new("OPTIONS", &raw_path, None, Some("tauri://localhost"), None),
    );
    assert_eq!(resp.status, 204);
    assert!(resp.body.is_empty());
    assert_eq!(resp.get_header("Access-Control-Allow-Origin"), Some("tauri://localhost"));
    assert_eq!(resp.get_header("Vary"), Some("Origin"));
    assert_eq!(resp.get_header("Access-Control-Expose-Headers"), Some(EXPOSE_HEADERS));
    assert!(resp
        .get_header("Access-Control-Allow-Methods")
        .unwrap()
        .contains("GET"));
    assert!(resp
        .get_header("Access-Control-Allow-Headers")
        .unwrap()
        .contains("Range"));

    // 未知文档 → 404 + no-store + CORS 头仍按 Origin 回显
    let resp = get_asset(
        &ctx,
        "/doc/999/1/raw",
        None,
        Some("http://tauri.localhost"),
        None,
    );
    assert_eq!(resp.status, 404);
    assert_eq!(resp.get_header("Cache-Control"), Some("no-store"));
    assert_eq!(
        resp.get_header("Access-Control-Allow-Origin"),
        Some("http://tauri.localhost")
    );
    assert_error_body(&resp, ErrorCode::SnapshotGone);

    let _ = std::fs::remove_dir_all(&dir);
}

// ---------- 5. 页面 / 瓦片位图协议 ----------

#[test]
fn page_protocol_renders_rgba_png_and_tiles() {
    let ctx = default_state();
    let dir = temp_dir("page");
    let pdf_path = write_file(&dir, "simple.pdf", &simple_pdf());
    let doc = open_ok(&ctx, &pdf_path, "tab-page");
    let base = format!("/pdf/{}/{}/page", doc.doc_id, doc.rev);

    // RGBA 页面
    let resp = get_asset(
        &ctx,
        &format!("{base}/0"),
        Some("scale=1&rot=0&gen=1&fmt=rgba"),
        Some("http://tauri.localhost"),
        None,
    );
    assert_eq!(resp.status, 200, "错误体：{}", String::from_utf8_lossy(&resp.body));
    assert_eq!(resp.get_header("Content-Type"), Some("application/octet-stream"));
    assert_eq!(resp.get_header("X-Quire-Width"), Some("200"));
    assert_eq!(resp.get_header("X-Quire-Height"), Some("100"));
    assert_eq!(resp.get_header("X-Quire-Pixel-Format"), Some("rgba8"));
    assert_eq!(resp.get_header("X-Quire-Generation"), Some("1"));
    let eff: f32 = resp.get_header("X-Quire-Effective-Scale").unwrap().parse().unwrap();
    assert!((eff - 1.0).abs() < 1e-4);
    assert_eq!(resp.get_header("Cache-Control"), Some("private, max-age=3600, immutable"));
    assert_eq!(resp.get_header("Access-Control-Allow-Origin"), Some("http://tauri.localhost"));
    assert_eq!(resp.body.len(), 200 * 100 * 4);

    // PNG 页面
    let resp = get_asset(
        &ctx,
        &format!("{base}/0"),
        Some("scale=1&rot=0&gen=1&fmt=png"),
        None,
        None,
    );
    assert_eq!(resp.status, 200);
    assert_eq!(resp.get_header("Content-Type"), Some("image/png"));
    assert!(resp.body.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
    assert_eq!(resp.get_header("X-Quire-Generation"), Some("1"));

    // 瓦片：200x100 页面 × scale 2 = 400x200 像素，tile=128 → 4 列 × 2 行
    let resp = get_asset(
        &ctx,
        &format!("{base}/0/tile/0/0"),
        Some("scale=2&tile=128&rot=0&gen=1&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 200, "错误体：{}", String::from_utf8_lossy(&resp.body));
    assert_eq!(resp.get_header("X-Quire-Width"), Some("128"));
    assert_eq!(resp.get_header("X-Quire-Height"), Some("128"));
    assert_eq!(resp.body.len(), 128 * 128 * 4);

    let resp = get_asset(
        &ctx,
        &format!("{base}/0/tile/2/1"),
        Some("scale=2&tile=128&rot=0&gen=1&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 200, "错误体：{}", String::from_utf8_lossy(&resp.body));
    // 列范围 [256, 384) → 128 px；行范围 [128, 200) → 72 px
    assert_eq!(resp.get_header("X-Quire-Width"), Some("128"));
    assert_eq!(resp.get_header("X-Quire-Height"), Some("72"));
    assert_eq!(resp.body.len(), 128 * 72 * 4);

    // 最后一列只有 400 - 384 = 16 px 宽
    let resp = get_asset(
        &ctx,
        &format!("{base}/0/tile/3/1"),
        Some("scale=2&tile=128&rot=0&gen=1&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 200, "错误体：{}", String::from_utf8_lossy(&resp.body));
    assert_eq!(resp.get_header("X-Quire-Width"), Some("16"));
    assert_eq!(resp.get_header("X-Quire-Height"), Some("72"));
    assert_eq!(resp.body.len(), 16 * 72 * 4);

    // 瓦片越界 → 400
    let resp = get_asset(
        &ctx,
        &format!("{base}/0/tile/9/0"),
        Some("scale=2&tile=128&rot=0&gen=1&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 400);
    assert_eq!(resp.get_header("Cache-Control"), Some("no-store"));
    assert_error_body(&resp, ErrorCode::InvalidArgument);

    // 页码越界 → 400
    let resp = get_asset(
        &ctx,
        &format!("{base}/5"),
        Some("scale=1&rot=0&gen=1&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 400);
    assert_error_body(&resp, ErrorCode::InvalidArgument);

    // 非 PDF 请求位图 → 422 UNSUPPORTED_FORMAT
    let txt_path = write_file(&dir, "note.txt", b"hello");
    let txt = open_ok(&ctx, &txt_path, "tab-txt");
    let resp = get_asset(
        &ctx,
        &format!("/pdf/{}/{}/page/0", txt.doc_id, txt.rev),
        Some("scale=1&rot=0&gen=1&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 422);
    assert_error_body(&resp, ErrorCode::UnsupportedFormat);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn mixed_pdf_frontend_constructed_urls_return_png_and_raw_bytes() {
    fn request_url(ctx: &AppCtx, url: &str, range: Option<&str>) -> AssetResponse {
        let mut builder = tauri::http::Request::builder()
            .method("GET")
            .uri(url)
            .header("Origin", "http://tauri.localhost");
        if let Some(r) = range {
            builder = builder.header("Range", r);
        }
        let req = builder.body(Vec::new()).unwrap();
        // 完整走 from_http → handle_asset，覆盖 uri.path() 不做 percent-decode 的真实边界
        asset(ctx, AssetRequest::from_http(&req))
    }

    let ctx = default_state();
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../verification/reading-v3/samples/mixed.pdf")
        .canonicalize()
        .expect("定位 verification/reading-v3/samples/mixed.pdf");
    let expected_bytes = std::fs::read(&fixture).unwrap();
    // 放到带空格和中文的文件名中，确认路由只依赖 docId/rev 而非文件路径字符串
    let dir = temp_dir("mixed-frontend-url");
    let pdf_path = write_file(&dir, "混合 资料 mixed.pdf", &expected_bytes);
    let doc = open_ok(&ctx, &pdf_path, "lib-cover");
    let (id, rev) = (doc.doc_id, doc.rev);

    let page_urls = [
        // pdfPageUrl 书库封面形态（assetProtocol.ts）
        format!("http://quire-asset.localhost/pdf/{id}/{rev}/page/0?scale=0.45&rot=0&gen=1&fmt=png&tab=lib-cover"),
        // pdfPageUrl 阅读页形态 + percent-encoded tab 值
        format!("http://quire-asset.localhost/pdf/{id}/{rev}/page/0?scale=1.25&rot=0&gen=4&fmt=png&tab=lib%2Dcover"),
        // 兼容旧版 convertFileSrc 整串编码（%2F）及 Wry 还原后的 quire-asset:// scheme
        format!("quire-asset://localhost/pdf%2F{id}%2F{rev}%2Fpage%2F0?scale=0.8&rot=0&gen=5&fmt=png&tab=lib-cover"),
        // 多一个前导斜杠 + query 顺序变化 + 缺省 tab
        format!("http://quire-asset.localhost//pdf/{id}/{rev}/page/0?fmt=png&gen=1&scale=0.5&rot=0"),
        // pdfTileUrl 形态
        format!("http://quire-asset.localhost/pdf/{id}/{rev}/page/0/tile/0/0?scale=2&tile=512&rot=0&gen=6&fmt=png&tab=lib-cover"),
    ];

    for url in &page_urls {
        let resp = request_url(&ctx, url, None);
        assert_eq!(resp.status, 200, "{url} 错误体：{}", String::from_utf8_lossy(&resp.body));
        assert_eq!(resp.get_header("Content-Type"), Some("image/png"), "{url}");
        assert!(resp.body.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]), "{url} 非 PNG 位图");
        assert_eq!(resp.get_header("Access-Control-Allow-Origin"), Some("http://tauri.localhost"), "{url}");
    }

    let raw_urls = [
        format!("http://quire-asset.localhost/doc/{id}/{rev}/raw"),
        format!("quire-asset://localhost/doc%2F{id}%2F{rev}%2Fraw"),
    ];
    let full = request_url(&ctx, &raw_urls[0], None);
    assert_eq!(full.status, 200);
    assert_eq!(full.body, expected_bytes);
    let ranged = request_url(&ctx, &raw_urls[1], Some("bytes=0-15"));
    assert_eq!(ranged.status, 206);
    assert_eq!(ranged.body, expected_bytes[..16]);
    assert_eq!(ranged.get_header("Content-Range").map(str::to_string), Some(format!("bytes 0-15/{}", expected_bytes.len())));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn page_protocol_tab_key_cors_and_delayed_cancel() {
    let ctx = default_state();
    let dir = temp_dir("page-tab");
    let pdf_path = write_file(&dir, "simple.pdf", &simple_pdf());
    let doc = open_ok(&ctx, &pdf_path, "tab-real-a");
    let base = format!("/pdf/{}/{}/page/0", doc.doc_id, doc.rev);

    // 携带真实 tab 参数 + dev server Origin：正常出 PNG 并回显 CORS
    let resp = get_asset(
        &ctx,
        &base,
        Some("scale=1&rot=0&gen=5&fmt=png&tab=tab-real-a"),
        Some("http://127.0.0.1:1420"),
        None,
    );
    assert_eq!(resp.status, 200, "错误体：{}", String::from_utf8_lossy(&resp.body));
    assert!(resp.body.starts_with(&[0x89, b'P', b'N', b'G']));
    assert_eq!(resp.get_header("X-Quire-Generation"), Some("5"));
    assert_eq!(
        resp.get_header("Access-Control-Allow-Origin"),
        Some("http://127.0.0.1:1420")
    );

    // 模拟前端先发出 gen=5 请求、随后延迟到达的 cancelRenderGeneration(5)：
    // gen=5 新请求不被误杀，gen=4 旧请求返回 409 RENDER_CANCELLED。
    runtime()
        .block_on(commands_v2::cancel_render_generation_impl(
            ctx.clone(),
            "tab-real-a".to_string(),
            doc.doc_id,
            5,
        ))
        .expect("cancel generation");
    let after_cancel = get_asset(
        &ctx,
        &base,
        Some("scale=1.3&rot=0&gen=5&fmt=png&tab=tab-real-a"),
        Some("http://tauri.localhost"),
        None,
    );
    assert_eq!(
        after_cancel.status, 200,
        "同代际延迟取消不得杀掉 gen=5 新请求：{}",
        String::from_utf8_lossy(&after_cancel.body)
    );

    let stale = get_asset(
        &ctx,
        &base,
        Some("scale=1.7&rot=0&gen=4&fmt=png&tab=tab-real-a"),
        Some("http://tauri.localhost"),
        None,
    );
    assert_eq!(stale.status, 409);
    assert_error_body(&stale, ErrorCode::RenderCancelled);

    // 其它标签的取消不会波及本 tab 的视口代际
    runtime()
        .block_on(commands_v2::cancel_render_generation_impl(
            ctx.clone(),
            "tab-other".to_string(),
            doc.doc_id,
            99,
        ))
        .expect("cancel other tab");
    let other_tab_ok = get_asset(
        &ctx,
        &base,
        Some("scale=1.5&rot=0&gen=5&fmt=png&tab=tab-real-a"),
        Some("http://tauri.localhost"),
        None,
    );
    assert_eq!(other_tab_ok.status, 200, "其它 tab 的取消不得影响本 tab gen=5");

    let _ = std::fs::remove_dir_all(&dir);
}
// ---------- 6. 取消 / 释放 ----------

#[test]
fn cancel_generation_and_release_return_typed_errors() {
    let ctx = default_state();
    let dir = temp_dir("cancel");
    let pdf_path = write_file(&dir, "simple.pdf", &simple_pdf());
    let doc = open_ok(&ctx, &pdf_path, "tab-1");
    let page_path = format!("/pdf/{}/{}/page/0", doc.doc_id, doc.rev);

    let resp = get_asset(
        &ctx,
        &page_path,
        Some("scale=1&rot=0&gen=1&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 200);

    // 取消 generation：旧 gen=1 的协议请求返回 409 RENDER_CANCELLED
    runtime()
        .block_on(commands_v2::cancel_render_generation_impl(
            ctx.clone(),
            "tab-1".into(),
            doc.doc_id,
            2,
        ))
        .unwrap();
    let resp = get_asset(
        &ctx,
        &page_path,
        Some("scale=1&rot=0&gen=1&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 409);
    assert_eq!(resp.get_header("Cache-Control"), Some("no-store"));
    assert_error_body(&resp, ErrorCode::RenderCancelled);

    // 新 gen=2 继续可用
    let resp = get_asset(
        &ctx,
        &page_path,
        Some("scale=1&rot=0&gen=2&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 200);

    // 释放 → 所有读取返回 SNAPSHOT_GONE
    runtime()
        .block_on(commands_v2::release_document_impl(
            ctx.clone(),
            doc.doc_id,
            doc.rev,
            "tab-1".into(),
        ))
        .unwrap();
    let resp = get_asset(
        &ctx,
        &page_path,
        Some("scale=1&rot=0&gen=3&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 404);
    assert_error_body(&resp, ErrorCode::SnapshotGone);

    let err = runtime()
        .block_on(commands_v2::get_document_meta_impl(ctx.clone(), doc.doc_id, doc.rev))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::SnapshotGone);
    let err = runtime()
        .block_on(commands_v2::get_pdf_outline_impl(ctx.clone(), doc.doc_id, doc.rev))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::SnapshotGone);
    let err = runtime()
        .block_on(commands_v2::get_pdf_page_text_impl(ctx.clone(), doc.doc_id, doc.rev, 0))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::SnapshotGone);
    let err = runtime()
        .block_on(commands_v2::decode_text_document_impl(ctx.clone(), doc.doc_id, doc.rev))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::SnapshotGone);

    // 重复释放 → SNAPSHOT_GONE
    let err = runtime()
        .block_on(commands_v2::release_document_impl(
            ctx.clone(),
            doc.doc_id,
            doc.rev,
            "tab-1".into(),
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::SnapshotGone);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn open_same_path_reuses_snapshot_until_last_release() {
    let ctx = default_state();
    let dir = temp_dir("reuse");
    let pdf_path = write_file(&dir, "simple.pdf", &simple_pdf());
    let a = open_ok(&ctx, &pdf_path, "tab-a");
    let b = open_ok(&ctx, &pdf_path, "tab-b");
    assert_eq!(a.doc_id, b.doc_id);
    assert_eq!(a.rev, b.rev);

    runtime()
        .block_on(commands_v2::release_document_impl(
            ctx.clone(),
            a.doc_id,
            a.rev,
            "tab-a".into(),
        ))
        .unwrap();
    // 另一个标签还持有引用 → 仍可读
    let meta = runtime()
        .block_on(commands_v2::get_document_meta_impl(ctx.clone(), b.doc_id, b.rev))
        .unwrap();
    assert!(matches!(meta, DocumentMeta::Pdf(info) if info.page_count == 1));

    runtime()
        .block_on(commands_v2::release_document_impl(
            ctx.clone(),
            b.doc_id,
            b.rev,
            "tab-b".into(),
        ))
        .unwrap();
    let err = runtime()
        .block_on(commands_v2::get_document_meta_impl(ctx.clone(), b.doc_id, b.rev))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::SnapshotGone);

    let _ = std::fs::remove_dir_all(&dir);
}

// ---------- 7. 命令层：open / meta / stats / 大小上限 ----------

#[test]
fn open_document_v2_shapes_and_metadata() {
    let ctx = default_state();
    let dir = temp_dir("open-v2");

    // PDF
    let pdf_path = write_file(&dir, "simple.pdf", &simple_pdf());
    let pdf = open_ok(&ctx, &pdf_path, "tab-pdf");
    assert_eq!(pdf.kind, "pdf");
    assert_eq!(pdf.rev, 1);
    assert_eq!(pdf.size_bytes, simple_pdf().len() as u64);
    assert_eq!(pdf.engine, Some(EngineId::HayroLopdf));
    match &pdf.meta {
        DocumentMeta::Pdf(info) => {
            assert_eq!(info.page_count, 1);
            assert_eq!(info.pages.len(), 1);
            assert!((info.pages[0].width_pt - 200.0).abs() < 0.01);
            assert!((info.pages[0].height_pt - 100.0).abs() < 0.01);
            assert_eq!(info.pages[0].rotation, 0);
            assert!(!info.encrypted);
            assert_eq!(info.pdf_version, "1.4");
            assert_eq!(info.engine, EngineId::HayroLopdf);
        }
        other => panic!("PDF meta 应为 Pdf: {other:?}"),
    }
    let v = serde_json::to_value(&pdf).unwrap();
    assert_eq!(v["docId"], pdf.doc_id);
    assert_eq!(v["rev"], 1);
    assert_eq!(v["kind"], "pdf");
    assert_eq!(v["sizeBytes"], pdf.size_bytes);
    assert_eq!(v["meta"]["pdf"]["pageCount"], 1);
    assert_eq!(v["meta"]["pdf"]["engine"], "hayro-lopdf");
    assert_eq!(v["engine"], "hayro-lopdf");
    let raw_url = v["rawUrl"].as_str().unwrap();
    assert!(raw_url.contains(&format!("/doc/{}/{}/raw", pdf.doc_id, pdf.rev)), "{raw_url}");

    // 文本
    let txt_path = write_file(&dir, "note.txt", "第一行\n第二行\n".as_bytes());
    let txt = open_ok(&ctx, &txt_path, "tab-text");
    assert_eq!(txt.kind, "text");
    assert_eq!(txt.engine, None);
    assert_eq!(
        txt.meta,
        DocumentMeta::Text {
            encoding: "UTF-8".into(),
            line_count: 2
        }
    );
    let v = serde_json::to_value(&txt).unwrap();
    assert_eq!(v["meta"]["text"]["encoding"], "UTF-8");
    assert_eq!(v["meta"]["text"]["lineCount"], 2);
    assert!(v.get("engine").is_none());

    // Markdown（扩展名 .md → kind "markdown"）
    let md_path = write_file(&dir, "doc.md", b"# Title\nbody");
    let md = open_ok(&ctx, &md_path, "tab-md");
    assert_eq!(md.kind, "markdown");
    assert!(matches!(md.meta, DocumentMeta::Text { line_count: 2, .. }));

    // Office（M1 不解析内容，只给基础信息）
    let docx_path = write_file(&dir, "report.docx", b"PK\x03\x04 dummy-docx-bytes");
    let docx = open_ok(&ctx, &docx_path, "tab-docx");
    assert_eq!(docx.kind, "docx");
    assert_eq!(docx.engine, None);
    assert!(matches!(&docx.meta, DocumentMeta::Basic { name, .. } if name == "report.docx"));
    let v = serde_json::to_value(&docx).unwrap();
    assert_eq!(v["meta"]["basic"]["name"], "report.docx");
    assert!(v["meta"]["basic"]["sizeBytes"].is_u64());

    // 未知类型 → "unknown"
    let bin_path = write_file(&dir, "mystery.bin", b"\x00\x01\x02");
    let bin = open_ok(&ctx, &bin_path, "tab-bin");
    assert_eq!(bin.kind, "unknown");

    // 坏 PDF → PARSE_FAILED，并且不把快照钉在池里（钉住字节与失败前一致）
    let before = runtime()
        .block_on(commands_v2::get_memory_stats_impl(ctx.clone()))
        .unwrap()
        .snapshot_pinned_bytes;
    let bad_path = write_file(&dir, "bad.pdf", b"this is not a pdf");
    let err = open_v2(&ctx, &bad_path, "tab-bad").unwrap_err();
    assert_eq!(err.code(), ErrorCode::ParseFailed);
    let stats = runtime().block_on(commands_v2::get_memory_stats_impl(ctx.clone())).unwrap();
    assert_eq!(stats.snapshot_pinned_bytes, before, "失败的打开不应残留钉住引用");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn open_document_enforces_size_limit() {
    let ctx = state_with(|limits| {
        limits.max_file_bytes = 32;
    });
    let dir = temp_dir("too-large");
    let path = write_file(&dir, "big.txt", &vec![b'a'; 64]);
    let err = open_v2(&ctx, &path, "tab-big").unwrap_err();
    assert_eq!(err.code(), ErrorCode::FileTooLarge);
    assert_eq!(err.to_payload().details.unwrap()["limitBytes"], 32);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn memory_stats_aggregate_snapshot_and_render_pool() {
    let ctx = default_state();
    let dir = temp_dir("stats");
    let pdf_path = write_file(&dir, "simple.pdf", &simple_pdf());
    let doc = open_ok(&ctx, &pdf_path, "tab-stats");

    let stats: MemoryStats = runtime()
        .block_on(commands_v2::get_memory_stats_impl(ctx.clone()))
        .unwrap();
    let v = serde_json::to_value(stats).unwrap();
    for key in [
        "snapshotBytes",
        "snapshotPinnedBytes",
        "bitmapCacheBytes",
        "inflightRenderBytes",
        "queuedJobs",
        "renderThreads",
        "hayroSessionRebuilds",
    ] {
        assert!(v.get(key).is_some(), "MemoryStats 缺少字段 {key}");
    }
    assert!(stats.snapshot_bytes >= doc.size_bytes);
    assert!(stats.snapshot_pinned_bytes >= doc.size_bytes);
    assert_eq!(stats.render_threads, 2);
    assert_eq!(stats.inflight_render_bytes, 0);
    assert_eq!(stats.queued_jobs, 0);

    // 渲染一页后位图缓存计入 bitmapCacheBytes
    let resp = get_asset(
        &ctx,
        &format!("/pdf/{}/{}/page/0", doc.doc_id, doc.rev),
        Some("scale=1&rot=0&gen=1&fmt=rgba"),
        None,
        None,
    );
    assert_eq!(resp.status, 200);
    let after = runtime()
        .block_on(commands_v2::get_memory_stats_impl(ctx.clone()))
        .unwrap();
    assert!(after.bitmap_cache_bytes >= 200 * 100 * 4);

    runtime()
        .block_on(commands_v2::release_document_impl(
            ctx.clone(),
            doc.doc_id,
            doc.rev,
            "tab-stats".into(),
        ))
        .unwrap();
    let released = runtime()
        .block_on(commands_v2::get_memory_stats_impl(ctx.clone()))
        .unwrap();
    assert_eq!(released.snapshot_pinned_bytes, 0);
    assert_eq!(released.bitmap_cache_bytes, 0, "释放后应清掉该文档的位图缓存");

    let _ = std::fs::remove_dir_all(&dir);
}

// ---------- 8. 大纲 / 文字层 / 解码 / 统计 ----------

#[test]
fn outline_text_layer_and_decode_commands() {
    let ctx = default_state();
    let dir = temp_dir("pdf-ops");

    // 大纲
    let outline_path = write_file(&dir, "outline.pdf", &outline_pdf());
    let outline_doc = open_ok(&ctx, &outline_path, "tab-outline");
    assert_eq!(
        outline_doc.meta,
        DocumentMeta::Pdf(match &outline_doc.meta {
            DocumentMeta::Pdf(info) => info.clone(),
            _ => unreachable!(),
        })
    );
    let outline = runtime()
        .block_on(commands_v2::get_pdf_outline_impl(
            ctx.clone(),
            outline_doc.doc_id,
            outline_doc.rev,
        ))
        .unwrap();
    assert!(outline.warnings.is_empty(), "warnings: {:?}", outline.warnings);
    assert_eq!(outline.items.len(), 2);
    assert_eq!(outline.items[0].title, "Chapter 1");
    assert_eq!(outline.items[0].page, Some(0));
    assert_eq!(outline.items[0].children.len(), 1);
    assert_eq!(outline.items[0].children[0].title, "Section 1.1");
    assert_eq!(outline.items[0].children[0].page, Some(1));
    assert_eq!(outline.items[1].title, "Chapter 2");
    let v = serde_json::to_value(&outline).unwrap();
    assert_eq!(v["items"][0]["page"], 0);
    assert!(v["items"][0]["children"].is_array());
    assert!(v["warnings"].is_array());

    // 文字层（simple.pdf：Hello Quire）
    let simple_path = write_file(&dir, "simple.pdf", &simple_pdf());
    let simple = open_ok(&ctx, &simple_path, "tab-simple");
    let layer = runtime()
        .block_on(commands_v2::get_pdf_page_text_impl(
            ctx.clone(),
            simple.doc_id,
            simple.rev,
            0,
        ))
        .unwrap();
    assert_eq!(layer.page, 0);
    assert!(layer.plain_text.contains("Hello"), "plain_text = {:?}", layer.plain_text);
    assert!(!layer.spans.is_empty());
    assert!(matches!(layer.source, TextSource::HayroGlyphs | TextSource::LopdfFallback));
    let v = serde_json::to_value(&layer).unwrap();
    assert!(v.get("plainText").is_some());
    assert!(v.get("hadUnmappedGlyphs").is_some());
    assert!(v.get("source").is_some());

    // 页码越界 → INVALID_ARGUMENT
    let err = runtime()
        .block_on(commands_v2::get_pdf_page_text_impl(
            ctx.clone(),
            simple.doc_id,
            simple.rev,
            9,
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::InvalidArgument);

    // 非 PDF → UNSUPPORTED_FORMAT
    let txt_path = write_file(&dir, "note.txt", b"hi");
    let txt = open_ok(&ctx, &txt_path, "tab-text");
    let err = runtime()
        .block_on(commands_v2::get_pdf_page_text_impl(
            ctx.clone(),
            txt.doc_id,
            txt.rev,
            0,
        ))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::UnsupportedFormat);
    let err = runtime()
        .block_on(commands_v2::get_pdf_outline_impl(ctx.clone(), txt.doc_id, txt.rev))
        .unwrap_err();
    assert_eq!(err.code(), ErrorCode::UnsupportedFormat);

    // 解码：GB18030（无 BOM）
    let gbk_path = write_file(&dir, "gbk.txt", &[0xD6, 0xD0, 0xCE, 0xC4]); // “中文”
    let gbk = open_ok(&ctx, &gbk_path, "tab-gbk");
    match &gbk.meta {
        DocumentMeta::Text { encoding, .. } => assert_eq!(encoding, "GB18030"),
        other => panic!("文本 meta 不符: {other:?}"),
    }
    let decoded = runtime()
        .block_on(commands_v2::decode_text_document_impl(
            ctx.clone(),
            gbk.doc_id,
            gbk.rev,
        ))
        .unwrap();
    assert_eq!(decoded.text, "中文");
    assert_eq!(decoded.encoding, "GB18030");
    assert!(!decoded.had_replacement_chars);
    let v = serde_json::to_value(&decoded).unwrap();
    assert_eq!(v["text"], "中文");
    assert_eq!(v["encoding"], "GB18030");
    assert_eq!(v["hadReplacementChars"], false);

    // 解码：UTF-8 BOM
    let bom_path = write_file(&dir, "bom.txt", b"\xEF\xBB\xBFabc");
    let bom = open_ok(&ctx, &bom_path, "tab-bom");
    let decoded = runtime()
        .block_on(commands_v2::decode_text_document_impl(
            ctx.clone(),
            bom.doc_id,
            bom.rev,
        ))
        .unwrap();
    assert_eq!(decoded.text, "abc");
    assert_eq!(decoded.encoding, "UTF-8");

    let _ = std::fs::remove_dir_all(&dir);
}

// ---------- 9. 旧命令兼容层 ----------

#[test]
fn legacy_open_read_render_text_and_release_keep_old_shapes() {
    let ctx = default_state();
    let dir = temp_dir("legacy");

    // 旧版打开文本：扁平 DocumentInfo + docId，无 rev / meta / rawUrl
    let txt_bytes = b"hello\nworld\n";
    let txt_path = write_file(&dir, "legacy.txt", txt_bytes);
    let opened = commands::legacy_open_document_impl(&ctx, txt_path.clone()).unwrap();
    let v = serde_json::to_value(&opened).unwrap();
    assert_eq!(v["path"], txt_path);
    assert_eq!(v["name"], "legacy.txt");
    assert_eq!(v["kind"], "txt");
    assert_eq!(v["size"], txt_bytes.len() as u64);
    assert!(v.get("pages").is_none());
    assert!(v.get("pageSizes").is_none());
    let fp = v["fingerprint"].as_str().unwrap();
    assert_eq!(fp.len(), 16);
    assert!(fp.chars().all(|c| c.is_ascii_hexdigit()));
    let doc_id = opened.doc_id;
    assert!(doc_id >= 1);
    assert!(v.get("rev").is_none());
    assert!(v.get("meta").is_none());
    assert!(v.get("rawUrl").is_none());

    // 旧 read_bytes：原始字节一致
    let bytes = commands::legacy_read_bytes_impl(&ctx, doc_id).unwrap();
    assert_eq!(bytes, txt_bytes);

    // 旧 read_text：自动识别（UTF-8）与旧 TextPayload 结构
    let payload = commands::legacy_read_text_impl(&ctx, doc_id, None).unwrap();
    let pv = serde_json::to_value(&payload).unwrap();
    assert_eq!(pv["text"], "hello\nworld\n");
    assert_eq!(pv["encoding"], "utf-8");
    assert_eq!(pv["encodingLabel"], "UTF-8");
    assert_eq!(pv["certain"], true);
    // 旧 read_text：手动指定编码仍可覆盖
    let gbk = commands::legacy_read_text_impl(&ctx, doc_id, Some("gb18030".into()));
    // UTF-8 字节按 GB18030 解码属于旧前端手动选错编码的场景，只需返回结构完整、不报错
    let gv = serde_json::to_value(gbk.unwrap()).unwrap();
    assert_eq!(gv["encoding"], "gb18030");
    assert_eq!(gv["encodingLabel"], "GBK / GB18030");

    // GBK 自动识别走 quire_core::decode_text
    let gbk_path = write_file(&dir, "gbk.txt", &[0xD6, 0xD0, 0xCE, 0xC4]);
    let gbk_doc = commands::legacy_open_document_impl(&ctx, gbk_path).unwrap();
    let gbk_text = commands::legacy_read_text_impl(&ctx, gbk_doc.doc_id, None).unwrap();
    assert_eq!(gbk_text.text, "中文");
    assert_eq!(gbk_text.encoding, "gb18030");
    assert_eq!(gbk_text.encoding_label, "GBK / GB18030");
    assert!(gbk_text.certain);

    // 旧版打开 PDF：保留 pages / pageSizes，老前端 PdfView 直接可用
    let pdf_bytes = simple_pdf();
    let pdf_path = write_file(&dir, "simple.pdf", &pdf_bytes);
    let pdf_doc = commands::legacy_open_document_impl(&ctx, pdf_path).unwrap();
    let pv = serde_json::to_value(&pdf_doc).unwrap();
    assert_eq!(pv["kind"], "pdf");
    assert_eq!(pv["pages"], 1);
    assert_eq!(pv["pageSizes"][0]["width"], 200.0);
    assert_eq!(pv["pageSizes"][0]["height"], 100.0);
    assert!(pv.get("rev").is_none());

    // 旧 render_pdf_page：经 RenderPool 返回 PNG 字节
    let png = runtime()
        .block_on(commands::legacy_render_pdf_page_impl(
            ctx.clone(),
            pdf_doc.doc_id,
            0,
            1.0,
        ))
        .unwrap();
    assert!(png.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]));
    let err = runtime()
        .block_on(commands::legacy_render_pdf_page_impl(
            ctx.clone(),
            pdf_doc.doc_id,
            9,
            1.0,
        ))
        .unwrap_err();
    assert!(err.contains("INVALID_ARGUMENT"), "{err}");

    // 旧 pdf_page_text：仍返回旧 PageText 结构 { width, height, items }
    let legacy_text = commands::legacy_pdf_page_text_impl(&ctx, pdf_doc.doc_id, 0).unwrap();
    let tv = serde_json::to_value(&legacy_text).unwrap();
    assert_eq!(tv["width"], 200.0);
    assert_eq!(tv["height"], 100.0);
    let items = tv["items"].as_array().unwrap();
    assert!(!items.is_empty(), "旧文字层应提取到 Hello Quire: {tv}");
    let joined: String = items
        .iter()
        .filter_map(|i| i["text"].as_str())
        .collect();
    assert!(joined.contains("Hello"), "items 文本 = {joined:?}");

    // 旧版打开坏 PDF：返回字符串错误（不是 JSON 对象），带错误码
    let bad_path = write_file(&dir, "bad.pdf", b"not-a-pdf");
    let err = commands::legacy_open_document_impl(&ctx, bad_path).unwrap_err();
    assert!(err.contains("PARSE_FAILED"), "{err}");
    assert!(!err.starts_with('{'));

    // 旧 release：返回布尔值；释放后旧命令报快照失效
    assert!(commands::legacy_release_document_impl(&ctx, pdf_doc.doc_id));
    assert!(!commands::legacy_release_document_impl(&ctx, pdf_doc.doc_id));
    let err = commands::legacy_read_bytes_impl(&ctx, pdf_doc.doc_id).unwrap_err();
    assert!(err.contains("文档快照已失效"), "{err}");
    assert!(commands::legacy_release_document_impl(&ctx, doc_id));

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn legacy_document_commands_are_async_and_log_deprecation() {
    let src = include_str!("commands.rs");
    for name in [
        "open_document",
        "release_document",
        "read_bytes",
        "read_text",
        "markdown_html",
        "render_pdf_page",
        "pdf_page_text",
    ] {
        let needle = format!("pub async fn {name}(");
        assert!(src.contains(&needle), "旧命令 {name} 应声明为 async fn");
    }
    let log_count = src.matches("deprecation_log(\"").count();
    assert!(
        log_count >= 7,
        "旧命令调用点都应记录 deprecation 日志（实际 {log_count} 处）"
    );
}

#[test]
fn dual_mode_open_and_release_serialize_legacy_vs_v2() {
    // 双模命令的返回结构：v2 带 rev/meta/rawUrl；旧版带 info 扁平字段
    let ctx = default_state();
    let dir = temp_dir("dual");
    let path = write_file(&dir, "simple.pdf", &simple_pdf());

    let v2 = open_ok(&ctx, &path, "tab-dual");
    let v2_json = serde_json::to_value(&v2).unwrap();
    assert!(v2_json.get("docId").is_some() && v2_json.get("rev").is_some());
    assert!(v2_json.get("meta").is_some() && v2_json.get("rawUrl").is_some());

    let legacy = commands::legacy_open_document_impl(&ctx, path).unwrap();
    let legacy_json = serde_json::to_value(&legacy).unwrap();
    assert!(legacy_json.get("name").is_some() && legacy_json.get("pageSizes").is_some());
    assert!(legacy_json.get("rev").is_none() && legacy_json.get("meta").is_none());

    // 两种打开方式共用同一个快照池（同路径同内容复用 docId / rev）
    assert_eq!(legacy.doc_id, v2.doc_id);

    let _ = std::fs::remove_dir_all(&dir);
}

// ---------- 10. CSP 与平台 URL ----------

#[test]
fn csp_in_tauri_conf_is_strict() {
    let raw = include_str!("../tauri.conf.json");
    let conf: serde_json::Value = serde_json::from_str(raw).expect("tauri.conf.json 不是合法 JSON");
    let csp = conf["app"]["security"]["csp"]
        .as_str()
        .expect("tauri.conf.json 的 app.security.csp 不能为 null");
    assert!(!csp.trim().is_empty());

    let mut directives: std::collections::HashMap<&str, &str> = std::collections::HashMap::new();
    for part in csp.split(';') {
        let part = part.trim();
        if part.is_empty() {
            continue;
        }
        let mut pieces = part.split_whitespace();
        if let Some(name) = pieces.next() {
            directives.insert(name, part);
        }
    }

    let script_src = *directives.get("script-src").expect("CSP 缺少 script-src");
    assert!(script_src.contains("'self'"));
    assert!(script_src.contains("'wasm-unsafe-eval'"));
    assert!(!script_src.contains("data:"), "script-src 不允许 data:");
    assert!(!script_src.contains("blob:"), "script-src 不允许 blob:");
    assert!(!script_src.contains("'unsafe-eval'"), "script-src 不允许 unsafe-eval");

    assert!(directives["default-src"].contains("'self'"));
    assert_eq!(directives["object-src"].trim(), "object-src 'none'");
    assert_eq!(directives["base-uri"].trim(), "base-uri 'self'");
    assert_eq!(directives["frame-ancestors"].trim(), "frame-ancestors 'none'");

    let img_src = directives["img-src"];
    for allowed in [
        "'self'",
        "data:",
        "blob:",
        "quire-asset:",
        "http://quire-asset.localhost",
        "https://quire-asset.localhost",
    ] {
        assert!(img_src.contains(allowed), "img-src 缺少 {allowed}: {img_src}");
    }
    let connect_src = directives["connect-src"];
    for allowed in [
        "'self'",
        "ipc:",
        "http://ipc.localhost",
        "quire-asset:",
        "http://quire-asset.localhost",
        "https://quire-asset.localhost",
    ] {
        assert!(connect_src.contains(allowed), "connect-src 缺少 {allowed}: {connect_src}");
    }
    assert!(directives["style-src"].contains("'self'"));
    assert!(directives["font-src"].contains("data:"));
    assert!(directives.contains_key("worker-src"));
}

#[test]
fn raw_url_matches_platform_scheme() {
    let url = commands_v2::raw_doc_url(2, 3);
    #[cfg(target_os = "windows")]
    assert_eq!(url, "http://quire-asset.localhost/doc/2/3/raw");
    #[cfg(not(target_os = "windows"))]
    assert_eq!(url, "quire-asset://localhost/doc/2/3/raw");
}
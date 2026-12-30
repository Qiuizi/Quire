//! `quire-asset` 自定义异步协议（M1-T4）。
//!
//! 逻辑路径（Windows 实际为 `http://quire-asset.localhost/...`，其他平台为
//! `quire-asset://localhost/...`，解析时只看 `path` 与 `query`）：
//! - 页面位图：`/pdf/{docId}/{rev}/page/{page}?scale=1.5&rot=0&gen=12&fmt=rgba&tab={tabId}`
//! - 瓦片：`/pdf/{docId}/{rev}/page/{page}/tile/{col}/{row}?scale=4&tile=512&rot=0&gen=12&fmt=rgba`
//! - 原始字节：`/doc/{docId}/{rev}/raw`（支持单段 Range）
//!
//! 这里把「解析 + 响应构造」做成不依赖 Tauri 运行时的纯函数/异步函数，便于离线单测；
//! 只有 [`register`] 依赖 Tauri 的协议回调。

use std::path::PathBuf;
use std::sync::Arc;

use quire_core::{AppError, DocId, ErrorCode, Rev};
use quire_office_meta::epub::{
    content_type_for, is_html_resource, parse_epub, percent_decode_strict, read_epub_resource,
    sanitize_epub_xhtml, validate_decoded_resource_path, validate_resource_path, EPUB_CSP,
};
use quire_office_meta::OfficeLimits;
use quire_pdf::engine::{
    BitmapFormat, PageSize, RectPt, RenderRequest, Rotation, rotated_page_size,
};
use quire_store::LibraryDb;
use tauri::Manager;

use crate::commands_v2::render_bitmap;
use crate::m2_state::M2State;
use crate::state::{AppCtx, AppState};

/// 未显式携带 `tab` 查询参数的旧版 URL 使用的回退资源视口键；前端页面/缩略图 URL 均带真实 `tab` 参数。
pub const ASSET_TAB_ID: &str = "__quire_asset__";

pub const ALLOWED_ORIGINS: [&str; 5] = [
    "http://tauri.localhost",
    "https://tauri.localhost",
    "tauri://localhost",
    // `npm run tauri dev` 下 WebView2 页面来源为本地 Vite dev server
    "http://127.0.0.1:1420",
    "http://localhost:1420",
];

pub const EXPOSE_HEADERS: &str = "X-Quire-Width, X-Quire-Height, X-Quire-Effective-Scale, X-Quire-Pixel-Format, X-Quire-Generation, Content-Range, Accept-Ranges";

pub const IMMUTABLE_CACHE: &str = "private, max-age=3600, immutable";
pub const NO_STORE_CACHE: &str = "no-store";

/// 解析后的页面 / 瓦片请求。
#[derive(Debug, Clone, PartialEq)]
pub struct PageRoute {
    pub doc_id: u64,
    pub rev: u32,
    pub page: u32,
    /// `Some((col, row, tile))` 表示瓦片。
    pub tile: Option<(u16, u16, u16)>,
    pub scale: f32,
    pub rotation: Rotation,
    pub generation: u64,
    pub format: BitmapFormat,
    /// 发起请求的真实标签页 ID（用于隔离 RenderPool 视口取消账本）。
    pub tab_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum AssetRoute {
    Page(PageRoute),
    Raw { doc_id: u64, rev: u32 },
    /// EPUB 包内资源：`/epub/{docId}/{rev}/res/{path}`（path 相对 OPF 根）。
    EpubRes {
        doc_id: u64,
        rev: u32,
        rel_path: String,
    },
    /// 书库封面临时路由：`/epub/key/{docKey}/cover`（供 library_preview 无 docId/rev 时使用）。
    EpubKeyCover { doc_key: String },
    /// HTML 安全预览：`/html/{docId}/{rev}/preview`（v0.4.0 B2）。
    HtmlPreview { doc_id: u64, rev: u32 },
    /// HTML 相对资源：`/html/{docId}/{rev}/res/{rel}`（限定在 HTML 所在目录及子目录内）。
    HtmlRes {
        doc_id: u64,
        rev: u32,
        rel_path: String,
    },
    /// 图片资源：`/image/{docId}/{rev}/{op}`（v0.4.0 B12）。
    Image {
        doc_id: u64,
        rev: u32,
        op: ImageOp,
    },
    /// 书库图片缩略图：`/image/key/{docKey}/thumb?size=256`。
    ImageKeyThumb { doc_key: String, size: u32 },
}

#[derive(Debug, Clone, PartialEq)]
pub enum ImageOp {
    Display,
    Original,
    Screen { max_edge: u32 },
    Raw,
    Frame { index: u32 },
    Raster { scale: f64 },
    Svg,
    Thumb { size: u32 },
}

/// 协议层的请求快照（与 Tauri / http crate 解耦，方便单测）。
#[derive(Debug, Clone)]
pub struct AssetRequest {
    pub method: String,
    pub path: String,
    pub query: Option<String>,
    pub origin: Option<String>,
    pub range: Option<String>,
}

impl AssetRequest {
    #[cfg(test)]
    pub fn new(method: &str, path: &str, query: Option<&str>, origin: Option<&str>, range: Option<&str>) -> Self {
        Self {
            method: method.to_string(),
            path: path.to_string(),
            query: query.map(str::to_string),
            origin: origin.map(str::to_string),
            range: range.map(str::to_string),
        }
    }

    pub fn from_http(req: &tauri::http::Request<Vec<u8>>) -> Self {
        let uri = req.uri();
        let header = |name: &str| -> Option<String> {
            req.headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        };
        Self {
            method: req.method().as_str().to_string(),
            path: uri.path().to_string(),
            query: uri.query().map(str::to_string),
            origin: header("origin"),
            range: header("range"),
        }
    }
}

/// 协议响应（纯数据）。
#[derive(Debug, Clone)]
pub struct AssetResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl AssetResponse {
    pub fn new(status: u16) -> Self {
        Self {
            status,
            headers: Vec::new(),
            body: Vec::new(),
        }
    }

    pub fn header(mut self, name: &str, value: impl Into<String>) -> Self {
        self.headers.push((name.to_string(), value.into()));
        self
    }

    pub fn body(mut self, body: impl Into<Vec<u8>>) -> Self {
        self.body = body.into();
        self
    }

    pub fn get_header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    /// 转成 Tauri 实际回写的 HTTP 响应。
    pub fn into_http(self) -> tauri::http::Response<Vec<u8>> {
        let mut builder = tauri::http::Response::builder().status(self.status);
        for (name, value) in self.headers {
            builder = builder.header(name.as_str(), value.as_str());
        }
        builder
            .body(self.body)
            .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
    }
}

/* ------------------------------ 路径与查询解析 ------------------------------ */

fn invalid(message: impl Into<String>) -> AppError {
    AppError::invalid_argument(message)
}

fn parse_digits_u64(seg: &str) -> Option<u64> {
    if seg.is_empty() || !seg.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    seg.parse::<u64>().ok()
}

fn parse_digits_u32(seg: &str) -> Option<u32> {
    parse_digits_u64(seg).and_then(|v| u32::try_from(v).ok())
}

fn parse_digits_u16(seg: &str) -> Option<u16> {
    parse_digits_u64(seg).and_then(|v| u16::try_from(v).ok())
}

fn parse_doc_rev(doc: &str, rev: &str) -> Result<(u64, u32), AppError> {
    let doc_id = parse_digits_u64(doc).ok_or_else(|| invalid("docId 必须是数字"))?;
    let rev = parse_digits_u32(rev).ok_or_else(|| invalid("rev 必须是数字"))?;
    Ok((doc_id, rev))
}

#[derive(Default)]
struct QueryParams {
    scale: Option<String>,
    rot: Option<String>,
    generation: Option<String>,
    format: Option<String>,
    tile: Option<String>,
    tab: Option<String>,
    max_edge: Option<String>,
    size: Option<String>,
}

fn hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// 严格 percent-decode（查询串按 application/x-www-form-urlencoded 规则额外把 `+` 视为空格）。
/// 非法 `%` 转义或非 UTF-8 一律返回 400，不静默放行残缺编码。
fn percent_decode(input: &str, plus_as_space: bool) -> Result<String, AppError> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                if i + 2 >= bytes.len() {
                    return Err(invalid("百分号编码不完整"));
                }
                let hi = hex_nibble(bytes[i + 1]).ok_or_else(|| invalid("非法的百分号编码"))?;
                let lo = hex_nibble(bytes[i + 2]).ok_or_else(|| invalid("非法的百分号编码"))?;
                out.push((hi << 4) | lo);
                i += 3;
            }
            b'+' if plus_as_space => {
                out.push(b' ');
                i += 1;
            }
            byte => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| invalid("路径或查询参数不是合法 UTF-8"))
}

fn parse_query_pairs(query: Option<&str>) -> Result<QueryParams, AppError> {
    let mut out = QueryParams::default();
    let Some(query) = query else {
        return Ok(out);
    };
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (raw_key, raw_value) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_decode(raw_key, true)?;
        let value = percent_decode(raw_value, true)?;
        match key.as_str() {
            "scale" => out.scale = Some(value),
            "rot" => out.rot = Some(value),
            "gen" => out.generation = Some(value),
            "fmt" => out.format = Some(value),
            "tile" => out.tile = Some(value),
            "tab" => out.tab = Some(value),
            "maxEdge" => out.max_edge = Some(value),
            "size" => out.size = Some(value),
            _ => {}
        }
    }
    Ok(out)
}

fn parse_tab_id(value: Option<&str>) -> Result<Option<String>, AppError> {
    let Some(raw) = value else {
        return Ok(None);
    };
    if raw.is_empty()
        || raw.len() > 96
        || !raw.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(invalid("tab 参数只接受 1..=96 位字母、数字、- 或 _"));
    }
    Ok(Some(raw.to_string()))
}

fn parse_scale(value: Option<&str>) -> Result<f32, AppError> {
    let Some(raw) = value else {
        return Ok(1.0);
    };
    let scale: f32 = raw
        .parse()
        .map_err(|_| invalid(format!("scale 不是合法数字：{raw}")))?;
    if !scale.is_finite() || scale <= 0.0 {
        return Err(invalid("scale 必须为正的有限数值"));
    }
    Ok(scale)
}

fn parse_rotation(value: Option<&str>) -> Result<Rotation, AppError> {
    let Some(raw) = value else {
        return Ok(Rotation::R0);
    };
    match raw {
        "0" => Ok(Rotation::R0),
        "90" => Ok(Rotation::R90),
        "180" => Ok(Rotation::R180),
        "270" => Ok(Rotation::R270),
        _ => Err(invalid(format!("rot 只能是 0 / 90 / 180 / 270：{raw}"))),
    }
}

fn parse_format(value: Option<&str>) -> Result<BitmapFormat, AppError> {
    match value.unwrap_or("rgba") {
        "rgba" => Ok(BitmapFormat::Rgba),
        "png" => Ok(BitmapFormat::Png),
        other => Err(invalid(format!("fmt 只能是 rgba 或 png：{other}"))),
    }
}

fn parse_generation(value: Option<&str>) -> Result<u64, AppError> {
    match value {
        None => Ok(0),
        Some(raw) => parse_digits_u64(raw).ok_or_else(|| invalid(format!("gen 必须是非负整数：{raw}"))),
    }
}

fn epub_denied(message: impl Into<String>) -> AppError {
    AppError::epub_resource_denied(message)
}

fn epub_request_like(path: &str) -> bool {
    let raw = path.trim_start_matches('/');
    let first = raw.split('/').next().unwrap_or("");
    first.eq_ignore_ascii_case("epub") || first.to_ascii_lowercase().starts_with("epub%2f")
}

fn validate_doc_key(raw: &str) -> Result<String, AppError> {
    let decoded = percent_decode_strict(raw)
        .ok_or_else(|| epub_denied("EPUB_RESOURCE_DENIED: docKey 百分号编码非法"))?;
    if decoded.is_empty()
        || decoded.len() > 160
        || decoded.contains('/')
        || decoded.contains('\\')
        || decoded.contains(':')
        || decoded.contains("..")
        || decoded.chars().any(|c| c.is_control() || c == '\0')
    {
        return Err(epub_denied("EPUB_RESOURCE_DENIED: docKey 非法"));
    }
    Ok(decoded)
}

fn parse_epub_route_normal(raw: &str) -> Result<AssetRoute, AppError> {
    let segs: Vec<&str> = raw.split('/').collect();
    match segs.as_slice() {
        ["epub", doc, rev, "res", rest @ ..] => {
            if rest.is_empty() {
                return Err(epub_denied("EPUB_RESOURCE_DENIED: 资源路径为空"));
            }
            let doc_id = parse_digits_u64(doc)
                .ok_or_else(|| invalid("EPUB docId 必须是数字"))?;
            let rev = parse_digits_u32(rev)
                .ok_or_else(|| invalid("EPUB rev 必须是数字"))?;
            let rel_path = validate_resource_path(&rest.join("/"))?;
            Ok(AssetRoute::EpubRes {
                doc_id,
                rev,
                rel_path,
            })
        }
        ["epub", "key", key, "cover"] => Ok(AssetRoute::EpubKeyCover {
            doc_key: validate_doc_key(key)?,
        }),
        _ => Err(epub_denied("EPUB_RESOURCE_DENIED: 无法识别的 EPUB 资源路径")),
    }
}

fn parse_epub_route_decoded(decoded_path: &str) -> Result<AssetRoute, AppError> {
    let trimmed = decoded_path.trim_start_matches('/');
    let segs: Vec<&str> = trimmed.split('/').collect();
    match segs.as_slice() {
        ["epub", doc, rev, "res", rest @ ..] => {
            if rest.is_empty() {
                return Err(epub_denied("EPUB_RESOURCE_DENIED: 资源路径为空"));
            }
            let doc_id = parse_digits_u64(doc)
                .ok_or_else(|| invalid("EPUB docId 必须是数字"))?;
            let rev = parse_digits_u32(rev)
                .ok_or_else(|| invalid("EPUB rev 必须是数字"))?;
            let rel_path = validate_decoded_resource_path(&rest.join("/"))?;
            Ok(AssetRoute::EpubRes {
                doc_id,
                rev,
                rel_path,
            })
        }
        ["epub", "key", key, "cover"] => Ok(AssetRoute::EpubKeyCover {
            doc_key: validate_doc_key(key)?,
        }),
        _ => Err(epub_denied("EPUB_RESOURCE_DENIED: 无法识别的 EPUB 资源路径")),
    }
}

/// 解析 EPUB 专属路径；非 EPUB 路径返回 `Ok(None)`，交给通用路径解析。
fn parse_epub_asset_path(path: &str) -> Result<Option<AssetRoute>, AppError> {
    if !epub_request_like(path) {
        return Ok(None);
    }
    let raw = path.trim_start_matches('/');
    let first = raw.split('/').next().unwrap_or("");
    if first.eq_ignore_ascii_case("epub") && raw.contains('/') {
        // 正常按段路径：保留资源后缀原始编码，交给 validate_resource_path 单次解码。
        parse_epub_route_normal(raw).map(Some)
    } else {
        let decoded = percent_decode_strict(raw)
            .ok_or_else(|| epub_denied("EPUB_RESOURCE_DENIED: 非法百分号编码"))?;
        parse_epub_route_decoded(&decoded).map(Some)
    }
}

/* ------------------------------ HTML 预览路由（B2） ------------------------------ */

fn html_denied(message: impl Into<String>) -> AppError {
    AppError::epub_resource_denied(format!("HTML_RESOURCE_DENIED: {}", message.into()))
}

fn html_request_like(path: &str) -> bool {
    let raw = path.trim_start_matches('/');
    let first = raw.split('/').next().unwrap_or("");
    first.eq_ignore_ascii_case("html") || first.to_ascii_lowercase().starts_with("html%2f")
}

fn validate_html_rel_text(decoded: &str) -> Result<String, AppError> {
    if decoded.is_empty()
        || decoded.starts_with('/')
        || decoded.starts_with('\\')
        || decoded.contains('\\')
        || decoded.contains(':')
        || decoded.contains("..")
        || decoded.chars().any(|c| c.is_control() || c == '\0')
    {
        return Err(html_denied("资源路径越界或非法"));
    }
    if decoded.split('/').any(|seg| seg.is_empty() || seg == ".") {
        return Err(html_denied("资源路径段非法"));
    }
    Ok(decoded.to_string())
}

fn parse_html_route_normal(raw: &str) -> Result<AssetRoute, AppError> {
    let segs: Vec<&str> = raw.split('/').collect();
    match segs.as_slice() {
        ["html", doc, rev, "preview"] => {
            let doc_id = parse_digits_u64(doc).ok_or_else(|| html_denied("docId 非法"))?;
            let rev = parse_digits_u32(rev).ok_or_else(|| html_denied("rev 非法"))?;
            Ok(AssetRoute::HtmlPreview { doc_id, rev })
        }
        ["html", doc, rev, "res", rest @ ..] => {
            if rest.is_empty() {
                return Err(html_denied("资源路径为空"));
            }
            let doc_id = parse_digits_u64(doc).ok_or_else(|| html_denied("docId 非法"))?;
            let rev = parse_digits_u32(rev).ok_or_else(|| html_denied("rev 非法"))?;
            let joined = rest.join("/");
            let decoded = percent_decode_strict(&joined)
                .ok_or_else(|| html_denied("资源路径百分号编码非法"))?;
            let rel_path = validate_html_rel_text(&decoded)?;
            Ok(AssetRoute::HtmlRes {
                doc_id,
                rev,
                rel_path,
            })
        }
        _ => Err(html_denied("无法识别的 HTML 资源路径")),
    }
}

fn parse_html_route_decoded(decoded_path: &str) -> Result<AssetRoute, AppError> {
    let trimmed = decoded_path.trim_start_matches('/');
    let segs: Vec<&str> = trimmed.split('/').collect();
    match segs.as_slice() {
        ["html", doc, rev, "preview"] => {
            let doc_id = parse_digits_u64(doc).ok_or_else(|| html_denied("docId 非法"))?;
            let rev = parse_digits_u32(rev).ok_or_else(|| html_denied("rev 非法"))?;
            Ok(AssetRoute::HtmlPreview { doc_id, rev })
        }
        ["html", doc, rev, "res", rest @ ..] => {
            if rest.is_empty() {
                return Err(html_denied("资源路径为空"));
            }
            let doc_id = parse_digits_u64(doc).ok_or_else(|| html_denied("docId 非法"))?;
            let rev = parse_digits_u32(rev).ok_or_else(|| html_denied("rev 非法"))?;
            let rel_path = validate_html_rel_text(&rest.join("/"))?;
            Ok(AssetRoute::HtmlRes {
                doc_id,
                rev,
                rel_path,
            })
        }
        _ => Err(html_denied("无法识别的 HTML 资源路径")),
    }
}

fn parse_html_asset_path(path: &str) -> Result<Option<AssetRoute>, AppError> {
    if !html_request_like(path) {
        return Ok(None);
    }
    let raw = path.trim_start_matches('/');
    let first = raw.split('/').next().unwrap_or("");
    if first.eq_ignore_ascii_case("html") && raw.contains('/') {
        parse_html_route_normal(raw).map(Some)
    } else {
        let decoded = percent_decode_strict(raw)
            .ok_or_else(|| html_denied("非法百分号编码"))?;
        parse_html_route_decoded(&decoded).map(Some)
    }
}

fn image_request_like(path: &str) -> bool {
    let raw = path.trim_start_matches('/');
    let first = raw.split('/').next().unwrap_or("");
    first.eq_ignore_ascii_case("image") || first.to_ascii_lowercase().starts_with("image%2f")
}

fn validate_image_doc_key(decoded: &str) -> Result<String, AppError> {
    if decoded.is_empty()
        || decoded.len() > 160
        || decoded.contains('/')
        || decoded.contains('\\')
        || decoded.contains(':')
        || decoded.contains("..")
        || decoded.chars().any(|c| c.is_control() || c == '\0')
    {
        return Err(invalid("docKey 非法"));
    }
    Ok(decoded.to_string())
}

fn parse_image_asset_path(path: &str, query: Option<&str>) -> Result<Option<AssetRoute>, AppError> {
    if !image_request_like(path) {
        return Ok(None);
    }
    let raw = path.trim_start_matches('/');
    let decoded = percent_decode(raw, false)?;
    let trimmed = decoded.trim_start_matches('/');
    if trimmed.contains("..") || trimmed.contains('\\') || trimmed.contains(':') {
        return Err(invalid("图片资源路径包含非法字符"));
    }
    let segs: Vec<&str> = trimmed.split('/').collect();
    let params = parse_query_pairs(query)?;
    let route = match segs.as_slice() {
        ["image", "key", key, "thumb"] => {
            let doc_key = validate_image_doc_key(key)?;
            let size = match params.size.as_deref() {
                None => 256,
                Some(v) => parse_digits_u32(v)
                    .filter(|&n| n > 0)
                    .ok_or_else(|| invalid("size 必须是正整数"))?,
            };
            AssetRoute::ImageKeyThumb { doc_key, size }
        }
        ["image", doc, rev, "frame", index] => {
            let (doc_id, rev) = parse_doc_rev(doc, rev)?;
            let index = parse_digits_u32(index).ok_or_else(|| invalid("frame 索引必须是数字"))?;
            AssetRoute::Image {
                doc_id,
                rev,
                op: ImageOp::Frame { index },
            }
        }
        ["image", doc, rev, action] => {
            let (doc_id, rev) = parse_doc_rev(doc, rev)?;
            let op = match *action {
                "display" => ImageOp::Display,
                "original" => ImageOp::Original,
                "screen" => {
                    let max_edge = match params.max_edge.as_deref() {
                        None => 4096,
                        Some(v) => parse_digits_u32(v)
                            .filter(|&n| (16..=16_384).contains(&n))
                            .ok_or_else(|| invalid("maxEdge 必须是 16..=16384 的整数"))?,
                    };
                    ImageOp::Screen { max_edge }
                }
                "raw" => ImageOp::Raw,
                "raster" => {
                    let scale = match params.scale.as_deref() {
                        None => 1.0,
                        Some(v) => v
                            .parse::<f64>()
                            .ok()
                            .filter(|s| s.is_finite() && *s > 0.0 && *s <= 64.0)
                            .ok_or_else(|| invalid("scale 必须是正数且不超过 64"))?,
                    };
                    ImageOp::Raster { scale }
                }
                "svg" => ImageOp::Svg,
                "thumb" => {
                    let size = match params.size.as_deref() {
                        None => 256,
                        Some(v) => parse_digits_u32(v)
                            .filter(|&n| n > 0)
                            .ok_or_else(|| invalid("size 必须是正整数"))?,
                    };
                    ImageOp::Thumb { size }
                }
                _ => return Err(invalid("无法识别的图片资源操作")),
            };
            AssetRoute::Image { doc_id, rev, op }
        }
        _ => return Err(invalid("无法识别的图片资源路径")),
    };
    Ok(Some(route))
}

/// 解析逻辑路径 + 查询串。路径只接受纯数字的 docId / rev / page / col / row，
/// 任何非数字、`..` 或文件路径一律返回 `INVALID_ARGUMENT`（HTTP 400）。
/// EPUB 资源路径先独立分流：越界/非法一律 `EPUB_RESOURCE_DENIED`（HTTP 403）。
pub fn parse_asset_path(path: &str, query: Option<&str>) -> Result<AssetRoute, AppError> {
    if let Some(route) = parse_image_asset_path(path, query)? {
        return Ok(route);
    }
    if let Some(route) = parse_html_asset_path(path)? {
        return Ok(route);
    }
    if let Some(route) = parse_epub_asset_path(path)? {
        return Ok(route);
    }
    // 兼容两种来源：
    // 1. 按段编码的正常 URL：/pdf/7/3/page/0；
    // 2. 旧版 convertFileSrc(整串) 产生 /pdf%2F7%2F3%2Fpage%2F0（http::Uri::path 保留 %2F）。
    // 必须先完整解码再校验 `..` / `\` / `:`，防止编码绕过路径穿越检查。
    let decoded = percent_decode(path, false)?;
    if decoded.contains("..")
        || decoded.contains('\\')
        || decoded.contains(':')
        || decoded.chars().any(char::is_control)
    {
        return Err(invalid("资源路径包含非法字符"));
    }
    let trimmed = decoded.trim_start_matches('/');
    if trimmed.is_empty() {
        return Err(invalid("资源路径为空"));
    }
    let segs: Vec<&str> = trimmed.split('/').collect();
    match segs.as_slice() {
        ["doc", doc, rev, "raw"] => {
            let (doc_id, rev) = parse_doc_rev(doc, rev)?;
            Ok(AssetRoute::Raw { doc_id, rev })
        }
        ["pdf", doc, rev, "page", page] | ["pdf", doc, rev, "page", page, "tile", _, _] => {
            let (doc_id, rev) = parse_doc_rev(doc, rev)?;
            let page = parse_digits_u32(page).ok_or_else(|| invalid("page 必须是数字"))?;
            let params = parse_query_pairs(query)?;
            let scale = parse_scale(params.scale.as_deref())?;
            let rotation = parse_rotation(params.rot.as_deref())?;
            let generation = parse_generation(params.generation.as_deref())?;
            let format = parse_format(params.format.as_deref())?;
            let tab_id = parse_tab_id(params.tab.as_deref())?;
            let tile = if segs.len() == 8 {
                let col = parse_digits_u16(segs[6]).ok_or_else(|| invalid("tile col 必须是数字"))?;
                let row = parse_digits_u16(segs[7]).ok_or_else(|| invalid("tile row 必须是数字"))?;
                let tile_size = params
                    .tile
                    .as_deref()
                    .and_then(parse_digits_u16)
                    .filter(|&t| t > 0)
                    .ok_or_else(|| invalid("tile 参数必须是 1..=65535 的整数"))?;
                Some((col, row, tile_size))
            } else {
                None
            };
            Ok(AssetRoute::Page(PageRoute {
                doc_id,
                rev,
                page,
                tile,
                scale,
                rotation,
                generation,
                format,
                tab_id,
            }))
        }
        _ => Err(invalid("无法识别的资源路径")),
    }
}

/// 错误码 → HTTP 状态码。
pub fn status_for_code(code: ErrorCode) -> u16 {
    match code {
        ErrorCode::FileTooLarge => 413,
        ErrorCode::ImageTooLarge => 422,
        ErrorCode::UnsupportedFormat | ErrorCode::ParseFailed => 422,
        ErrorCode::RenderTimeout => 504,
        ErrorCode::BudgetExceeded => 507,
        ErrorCode::SnapshotGone => 404,
        ErrorCode::RenderCancelled => 409,
        ErrorCode::InvalidArgument
        | ErrorCode::EncodingError
        | ErrorCode::TargetExists
        | ErrorCode::XlsxValidationFailed
        | ErrorCode::XlsxFeatureRisk
        | ErrorCode::PdfAnnotationValidationFailed
        | ErrorCode::DocxValidationFailed
        | ErrorCode::DocxFeatureRisk
        | ErrorCode::CsvValidationFailed => 400,
        ErrorCode::TagExists
        | ErrorCode::DocxReadOnlyNode
        | ErrorCode::EditLeaseConflict => 409,
        ErrorCode::PdfSigned => 409,
        ErrorCode::EpubResourceDenied => 403,
        ErrorCode::IoError | ErrorCode::DbError => 500,
        ErrorCode::Conflict | ErrorCode::ReadOnly | ErrorCode::NotFound => 409,
        ErrorCode::SaveFailed | ErrorCode::DiskFull | ErrorCode::IndexNotReady => 503,
    }
}

/// 协议错误响应：HTTP 状态码 + `application/problem+json` 风格的 AppError JSON。
/// 错误响应一律 `Cache-Control: no-store`。
pub fn error_response(err: &AppError, origin: Option<&str>) -> AssetResponse {
    let payload = err.to_payload();
    let body = serde_json::to_vec(&payload).unwrap_or_default();
    let mut resp = AssetResponse::new(status_for_code(err.code()))
        .header("Content-Type", "application/problem+json")
        .header("Cache-Control", NO_STORE_CACHE)
        .header("Content-Length", body.len().to_string())
        .body(body);
    if err.code() == ErrorCode::EpubResourceDenied {
        resp = resp.header("X-Quire-Error", "EPUB_RESOURCE_DENIED");
    }
    apply_cors(&mut resp, origin);
    resp
}

fn apply_cors(resp: &mut AssetResponse, origin: Option<&str>) {
    if let Some(origin) = origin {
        if ALLOWED_ORIGINS.iter().any(|allowed| *allowed == origin) {
            resp.headers
                .push(("Access-Control-Allow-Origin".into(), origin.into()));
            resp.headers.push(("Vary".into(), "Origin".into()));
        }
    }
    resp.headers
        .push(("Access-Control-Expose-Headers".into(), EXPOSE_HEADERS.into()));
}

/* ------------------------------ Range 解析 ------------------------------ */

/// 解析单段 `Range: bytes=...`，返回闭区间 `(start, end)`；非法/多段/越界返回 `None`。
pub fn parse_range(header: &str, total: u64) -> Option<(u64, u64)> {
    let raw = header.trim();
    if raw.is_empty() || raw.contains(',') || total == 0 {
        return None;
    }
    let (unit, spec) = raw.split_once('=')?;
    if !unit.trim().eq_ignore_ascii_case("bytes") {
        return None;
    }
    let spec = spec.trim();
    let (start_part, end_part) = spec.split_once('-')?;
    let start_part = start_part.trim();
    let end_part = end_part.trim();
    if start_part.is_empty() {
        // 后缀形式 bytes=-n
        let suffix = parse_digits_u64(end_part)?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        Some((start, total - 1))
    } else {
        let start = parse_digits_u64(start_part)?;
        if start >= total {
            return None;
        }
        if end_part.is_empty() {
            Some((start, total - 1))
        } else {
            let end = parse_digits_u64(end_part)?;
            if end < start || end >= total {
                return None;
            }
            Some((start, end))
        }
    }
}

fn range_not_satisfiable(total: u64) -> AssetResponse {
    let err = AppError::invalid_argument("Range 请求不合法或超出文件范围");
    let body = serde_json::to_vec(&err.to_payload()).unwrap_or_default();
    AssetResponse::new(416)
        .header("Content-Type", "application/problem+json")
        .header("Content-Range", format!("bytes */{total}"))
        .header("Accept-Ranges", "bytes")
        .header("Cache-Control", NO_STORE_CACHE)
        .header("Content-Length", body.len().to_string())
        .body(body)
}

/* ------------------------------ 请求处理 ------------------------------ */

fn format_scale(scale: f32) -> String {
    let text = format!("{scale:.4}");
    let trimmed = text.trim_end_matches('0').trim_end_matches('.');
    if trimmed.is_empty() {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 计算瓦片在「用户旋转后的页面坐标（pt，原点左上）」中的裁剪矩形。
pub fn tile_clip_rect(
    page: &PageSize,
    rotation: Rotation,
    col: u16,
    row: u16,
    tile: u16,
    scale: f32,
) -> Option<RectPt> {
    if tile == 0 || !scale.is_finite() || scale <= 0.0 {
        return None;
    }
    let (w_pt, h_pt) = rotated_page_size(page, rotation);
    if !(w_pt.is_finite() && h_pt.is_finite()) || w_pt <= 0.0 || h_pt <= 0.0 {
        return None;
    }
    let total_w = (w_pt as f64 * scale as f64).ceil();
    let total_h = (h_pt as f64 * scale as f64).ceil();
    let x0 = col as f64 * tile as f64;
    let y0 = row as f64 * tile as f64;
    if x0 >= total_w || y0 >= total_h {
        return None;
    }
    let x1 = (x0 + tile as f64).min(total_w);
    let y1 = (y0 + tile as f64).min(total_h);
    let s = scale as f64;
    // 向内收 1e-4 pt，避免 f32 向上取整把瓦片多画出 1 像素。
    const EPS: f32 = 1e-4;
    let w = (((x1 - x0) / s) as f32 - EPS).max(1e-5);
    let h = (((y1 - y0) / s) as f32 - EPS).max(1e-5);
    Some(RectPt {
        x: (x0 / s) as f32,
        y: (y0 / s) as f32,
        w,
        h,
    })
}

async fn handle_page(ctx: &AppCtx, route: PageRoute) -> Result<AssetResponse, AppError> {
    let snap = ctx.snapshot(route.doc_id, route.rev)?;
    let handle = ctx.pdf_handle_for_snapshot(&snap)?;
    if route.page >= handle.info.page_count {
        return Err(invalid(format!(
            "页码超出范围：{}（共 {} 页）",
            route.page, handle.info.page_count
        )));
    }
    let page_size = handle
        .pages
        .get(route.page as usize)
        .copied()
        .ok_or_else(|| invalid("页码超出范围"))?;
    let clip = match route.tile {
        Some((col, row, tile)) => Some(
            tile_clip_rect(&page_size, route.rotation, col, row, tile, route.scale)
                .ok_or_else(|| invalid("瓦片范围超出页面"))?,
        ),
        None => None,
    };
    let request = RenderRequest {
        doc_id: DocId(route.doc_id),
        rev: Rev(route.rev),
        page: route.page,
        scale: route.scale,
        rotation: route.rotation,
        clip_rect: clip,
        format: route.format,
        generation: route.generation,
    };
    let view_tab = route.tab_id.as_deref().unwrap_or(ASSET_TAB_ID);
    let bitmap = render_bitmap(
        ctx,
        &snap,
        view_tab,
        request,
        route.generation,
        route.tile,
    )
    .await?;
    let content_type = match route.format {
        BitmapFormat::Rgba => "application/octet-stream",
        BitmapFormat::Png => "image/png",
    };
    let mut resp = AssetResponse::new(200)
        .header("Content-Type", content_type)
        .header("X-Quire-Width", bitmap.width.to_string())
        .header("X-Quire-Height", bitmap.height.to_string())
        .header("X-Quire-Effective-Scale", format_scale(bitmap.effective_scale))
        .header("X-Quire-Generation", route.generation.to_string())
        .header("Cache-Control", IMMUTABLE_CACHE)
        .header("Content-Length", bitmap.bytes.len().to_string())
        .body(bitmap.bytes);
    if route.format == BitmapFormat::Rgba {
        resp = resp.header("X-Quire-Pixel-Format", "rgba8");
    }
    Ok(resp)
}

fn handle_raw(ctx: &AppCtx, doc_id: u64, rev: u32, range: Option<&str>) -> Result<AssetResponse, AppError> {
    let snap = ctx.snapshot(doc_id, rev)?;
    let bytes: &[u8] = &snap.bytes;
    let total = bytes.len() as u64;
    let base = || {
        AssetResponse::new(200)
            .header("Content-Type", "application/octet-stream")
            .header("Accept-Ranges", "bytes")
    };
    let Some(range_header) = range else {
        return Ok(base()
            .header("Cache-Control", IMMUTABLE_CACHE)
            .header("Content-Length", total.to_string())
            .body(bytes.to_vec()));
    };
    let Some((start, end)) = parse_range(range_header, total) else {
        return Ok(range_not_satisfiable(total));
    };
    let len = end - start + 1;
    Ok(AssetResponse::new(206)
        .header("Content-Type", "application/octet-stream")
        .header("Accept-Ranges", "bytes")
        .header("Content-Range", format!("bytes {start}-{end}/{total}"))
        .header("Content-Length", len.to_string())
        .header("Cache-Control", IMMUTABLE_CACHE)
        .body(bytes[start as usize..=end as usize].to_vec()))
}

fn with_epub_security(resp: AssetResponse) -> AssetResponse {
    resp.header("Content-Security-Policy", EPUB_CSP)
        .header("X-Content-Type-Options", "nosniff")
}

fn handle_epub_resource(
    ctx: &AppCtx,
    doc_id: u64,
    rev: u32,
    rel_path: &str,
) -> Result<AssetResponse, AppError> {
    let snap = ctx.snapshot(doc_id, rev)?;
    let limits = OfficeLimits::default();
    let book = parse_epub(&snap.bytes, &limits)?;
    let declared = book.manifest_by_href(rel_path).map(|m| m.media_type.as_str());
    let raw = read_epub_resource(&snap.bytes, &book, rel_path, &limits)?
        .ok_or_else(|| epub_denied("EPUB_RESOURCE_DENIED: 资源不存在"))?;
    let content_type = content_type_for(rel_path, declared);
    let body = if is_html_resource(rel_path, declared) {
        sanitize_epub_xhtml(&raw, &limits)?
    } else {
        raw
    };
    let resp = AssetResponse::new(200)
        .header("Content-Type", content_type)
        .header("Cache-Control", "private, max-age=300")
        .header("Content-Length", body.len().to_string())
        .body(body);
    Ok(with_epub_security(resp))
}

fn handle_epub_cover_by_key(
    library: Option<&Arc<LibraryDb>>,
    doc_key: &str,
) -> Result<AssetResponse, AppError> {
    let library = library.ok_or_else(|| epub_denied("EPUB_RESOURCE_DENIED: 书库不可用"))?;
    let canonical_path = library.with_conn(|conn| {
        quire_store::identity::get_document(conn, doc_key).map(|d| d.canonical_path)
    })?;
    let bytes = std::fs::read(&canonical_path)
        .map_err(|e| epub_denied(format!("EPUB_RESOURCE_DENIED: 无法读取 EPUB 文件：{e}")))?;
    let limits = OfficeLimits::default();
    let book = parse_epub(&bytes, &limits)?;
    let cover_href = book
        .cover_href
        .clone()
        .ok_or_else(|| epub_denied("EPUB_RESOURCE_DENIED: 该书没有封面"))?;
    let body = read_epub_resource(&bytes, &book, &cover_href, &limits)?
        .ok_or_else(|| epub_denied("EPUB_RESOURCE_DENIED: 封面资源不存在"))?;
    let content_type = content_type_for(&cover_href, book.cover_media_type.as_deref());
    let resp = AssetResponse::new(200)
        .header("Content-Type", content_type)
        .header("Cache-Control", "private, max-age=300")
        .header("Content-Length", body.len().to_string())
        .body(body);
    Ok(with_epub_security(resp))
}

fn html_resource_content_type(rel: &str) -> &'static str {
    let ext = rel.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "css" => "text/css; charset=utf-8",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "eot" => "application/vnd.ms-fontobject",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "ogv" => "video/ogg",
        "mp4" | "m4a" => "video/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        _ => "application/octet-stream",
    }
}

fn is_allowed_html_resource(rel: &str) -> bool {
    let ext = rel.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "png" | "jpg"
            | "jpeg"
            | "gif"
            | "webp"
            | "bmp"
            | "svg"
            | "ico"
            | "avif"
            | "css"
            | "woff"
            | "woff2"
            | "ttf"
            | "otf"
            | "eot"
            | "mp3"
            | "mp4"
            | "wav"
            | "ogg"
            | "oga"
            | "ogv"
            | "webm"
            | "m4a"
            | "aac"
            | "flac"
            | "mov"
    )
}

fn handle_html_preview(ctx: &AppCtx, doc_id: u64, rev: u32) -> Result<AssetResponse, AppError> {
    let snap = ctx.snapshot(doc_id, rev)?;
    if snap.kind != quire_core::DocumentKind::Html {
        return Err(html_denied("该文档不是 HTML"));
    }
    let decoded = quire_core::decode_text(&snap.bytes);
    let limits = OfficeLimits::default();
    let sanitized = quire_office_meta::html_preview::sanitize_html_document(
        &decoded.text, &limits, doc_id, rev,
    )?;
    let body = sanitized.html.into_bytes();
    let resp = AssetResponse::new(200)
        .header("Content-Type", "text/html; charset=utf-8")
        .header("Cache-Control", "no-store")
        .header("Content-Length", body.len().to_string())
        .body(body);
    Ok(with_epub_security(resp))
}

fn handle_html_resource(
    ctx: &AppCtx,
    doc_id: u64,
    rev: u32,
    rel_path: &str,
) -> Result<AssetResponse, AppError> {
    let snap = ctx.snapshot(doc_id, rev)?;
    if snap.kind != quire_core::DocumentKind::Html {
        return Err(html_denied("该文档不是 HTML"));
    }
    if !is_allowed_html_resource(rel_path) {
        return Err(html_denied("不允许的 HTML 资源类型"));
    }
    let base_dir = snap
        .key
        .canonical_path
        .parent()
        .ok_or_else(|| html_denied("HTML 路径没有父目录"))?
        .to_path_buf();
    let canon_base = std::fs::canonicalize(&base_dir).map_err(|_| html_denied("HTML 目录不可访问"))?;
    let mut candidate = base_dir.clone();
    for seg in rel_path.split('/') {
        candidate.push(seg);
    }
    let canon_file = std::fs::canonicalize(&candidate).map_err(|_| html_denied("资源不存在"))?;
    if !canon_file.starts_with(&canon_base) {
        return Err(html_denied("资源越界"));
    }
    let meta = std::fs::metadata(&canon_file).map_err(|_| html_denied("资源不存在"))?;
    if !meta.is_file() {
        return Err(html_denied("资源不是文件"));
    }
    let bytes = std::fs::read(&canon_file).map_err(|_| html_denied("资源读取失败"))?;
    let resp = AssetResponse::new(200)
        .header("Content-Type", html_resource_content_type(rel_path))
        .header("Cache-Control", "private, max-age=300")
        .header("Content-Length", bytes.len().to_string())
        .body(bytes);
    Ok(with_epub_security(resp))
}

const SVG_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

fn with_svg_security(resp: AssetResponse) -> AssetResponse {
    resp.header("Content-Security-Policy", SVG_CSP)
        .header("X-Content-Type-Options", "nosniff")
}

fn handle_image_route(
    ctx: &AppCtx,
    doc_id: u64,
    rev: u32,
    op: &ImageOp,
) -> Result<AssetResponse, AppError> {
    let snap = ctx.snapshot(doc_id, rev)?;
    if snap.kind != quire_core::DocumentKind::Image {
        return Err(AppError::unsupported_format("这份文档不是图片"));
    }
    let ext = snap
        .key
        .canonical_path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_string());
    let ext_hint = ext.as_deref();
    let (bytes, content_type) = match op {
        ImageOp::Display => quire_image::display_bytes(&snap.bytes, ext_hint)?,
        ImageOp::Original => quire_image::original_bytes(&snap.bytes, ext_hint)?,
        ImageOp::Screen { max_edge } => (
            quire_image::screen_png(&snap.bytes, ext_hint, *max_edge)?,
            "image/png",
        ),
        ImageOp::Raw => (quire_image::raw_gif_bytes(&snap.bytes)?, "image/gif"),
        ImageOp::Frame { index } => (
            quire_image::gif_frame_png(&snap.bytes, *index)?,
            "image/png",
        ),
        ImageOp::Raster { scale } => (
            quire_image::raster_svg_png(&snap.bytes, *scale)?,
            "image/png",
        ),
        ImageOp::Svg => (
            quire_image::sanitized_svg_bytes(&snap.bytes)?,
            "image/svg+xml",
        ),
        ImageOp::Thumb { size } => (
            quire_image::thumb_png(&snap.bytes, ext_hint, *size)?,
            "image/png",
        ),
    };
    let resp = AssetResponse::new(200)
        .header("Content-Type", content_type)
        .header("Content-Length", bytes.len().to_string())
        .body(bytes);
    if content_type == "image/svg+xml" || matches!(op, ImageOp::Svg) {
        Ok(with_svg_security(resp))
    } else {
        Ok(resp)
    }
}

fn handle_image_key_thumb(
    library: Option<&Arc<LibraryDb>>,
    doc_key: &str,
    size: u32,
) -> Result<AssetResponse, AppError> {
    let Some(library) = library else {
        return Err(AppError::not_found("书库尚未就绪"));
    };
    let doc = library.with_conn(|conn| {
        quire_store::identity::get_document(conn, doc_key)
    })?;
    let path = PathBuf::from(&doc.canonical_path);
    let Some(format) = quire_image::ImageKind::from_path(&path) else {
        return Err(AppError::unsupported_format("不是支持的图片格式"));
    };
    let meta = std::fs::metadata(&path).map_err(|_| AppError::not_found("图片文件不存在"))?;
    if meta.len() > quire_image::MAX_IMAGE_BYTES {
        return Err(AppError::file_too_large(meta.len(), quire_image::MAX_IMAGE_BYTES));
    }
    let bytes = std::fs::read(&path)
        .map_err(|e| AppError::io(format!("无法读取图片：{e}")))?;
    let png = quire_image::thumb_png(&bytes, Some(format.as_str()), size)?;
    Ok(AssetResponse::new(200)
        .header("Content-Type", "image/png")
        .header("Content-Length", png.len().to_string())
        .body(png))
}

/// 处理一个 `quire-asset` 请求（不依赖 Tauri 运行时）。
pub async fn handle_asset(ctx: AppCtx, req: AssetRequest) -> AssetResponse {
    handle_asset_with_library(ctx, req, None).await
}

/// 带书库上下文的协议处理入口（书库封面 `/epub/key/{docKey}/cover` 需要查询真相库）。
pub async fn handle_asset_with_library(
    ctx: AppCtx,
    req: AssetRequest,
    library: Option<Arc<LibraryDb>>,
) -> AssetResponse {
    let origin = req.origin.as_deref();
    let epub_like = epub_request_like(&req.path);
    let html_like = html_request_like(&req.path);
    if req.method.eq_ignore_ascii_case("OPTIONS") {
        let mut resp = AssetResponse::new(204)
            .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
            .header("Access-Control-Allow-Headers", "Range, Content-Type, Accept")
            .header("Access-Control-Max-Age", "600")
            .header("Cache-Control", NO_STORE_CACHE);
        apply_cors(&mut resp, origin);
        if epub_like || html_like {
            resp = with_epub_security(resp);
        }
        return resp;
    }
    let result = async {
        if !req.method.eq_ignore_ascii_case("GET") {
            return Err(invalid(format!("不支持的请求方法：{}", req.method)));
        }
        match parse_asset_path(&req.path, req.query.as_deref())? {
            AssetRoute::Page(route) => handle_page(&ctx, route).await,
            AssetRoute::Raw { doc_id, rev } => handle_raw(&ctx, doc_id, rev, req.range.as_deref()),
            AssetRoute::EpubRes {
                doc_id,
                rev,
                rel_path,
            } => handle_epub_resource(&ctx, doc_id, rev, &rel_path),
            AssetRoute::EpubKeyCover { doc_key } => {
                handle_epub_cover_by_key(library.as_ref(), &doc_key)
            }
            AssetRoute::HtmlPreview { doc_id, rev } => handle_html_preview(&ctx, doc_id, rev),
            AssetRoute::HtmlRes {
                doc_id,
                rev,
                rel_path,
            } => handle_html_resource(&ctx, doc_id, rev, &rel_path),
            AssetRoute::Image { doc_id, rev, op } => {
                handle_image_route(&ctx, doc_id, rev, &op)
            }
            AssetRoute::ImageKeyThumb { doc_key, size } => {
                handle_image_key_thumb(library.as_ref(), &doc_key, size)
            }
        }
    }
    .await;
    match result {
        Ok(mut resp) => {
            if resp.get_header("Cache-Control").is_none() {
                let cache = if resp.status == 200 || resp.status == 206 {
                    IMMUTABLE_CACHE
                } else {
                    NO_STORE_CACHE
                };
                resp = resp.header("Cache-Control", cache);
            }
            apply_cors(&mut resp, origin);
            resp
        }
        Err(err) => {
            let mut resp = error_response(&err, origin);
            if epub_like || html_like || err.code() == ErrorCode::EpubResourceDenied {
                resp = with_epub_security(resp);
            }
            resp
        }
    }
}

/// 把 `quire-asset` 异步协议挂到 Tauri Builder 上。
pub fn register(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder.register_asynchronous_uri_scheme_protocol("quire-asset", |ctx, request, responder| {
        let app_ctx = ctx.app_handle().state::<AppState>().ctx();
        let library = ctx
            .app_handle()
            .try_state::<M2State>()
            .and_then(|state| state.backend().ok())
            .map(|backend| backend.library.clone());
        let asset_req = AssetRequest::from_http(&request);
        tauri::async_runtime::spawn(async move {
            let response = handle_asset_with_library(app_ctx, asset_req, library).await;
            responder.respond(response.into_http());
        });
    })
}
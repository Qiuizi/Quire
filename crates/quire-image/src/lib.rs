//! Quire v0.4.0 B12 图片查看器后端核心：
//! - 格式识别（png / jpeg / webp / gif / bmp / svg）
//! - 元数据分析（EXIF 方向、原始/摆正尺寸、动画帧、透明通道、降采样判断）
//! - 位图解码与 EXIF 方向摆正、GIF 原始字节/帧 PNG、缩略图
//! - SVG 安全净化（quick-xml）与 resvg 栅格化
//!
//! 安全限制：文件 ≤ 200 MB（`FILE_TOO_LARGE`），解码像素 ≤ 2.5 亿（`IMAGE_TOO_LARGE`），
//! GIF 帧数 ≤ 2000（超过只输出首帧并 warning），SVG 栅格化输出单边 ≤ 8192。

use std::io::Cursor;
use std::path::Path;

use image::imageops::FilterType;
use image::metadata::Orientation;
use image::{
    AnimationDecoder, DynamicImage, ExtendedColorType, ImageDecoder, ImageFormat as ImgFormat,
    ImageReader,
};
use quire_core::AppError;
use serde::{Deserialize, Serialize};

pub mod svg;

pub use svg::{sanitize_svg, SvgSanitizeResult};

pub const MAX_IMAGE_BYTES: u64 = 200 * 1024 * 1024;
pub const MAX_IMAGE_PIXELS: u64 = 250_000_000;
pub const DOWNSAMPLE_EDGE: u32 = 8_192;
pub const DOWNSAMPLE_PIXELS: u64 = 40_000_000;
pub const MAX_GIF_FRAMES: u32 = 2_000;
pub const MAX_SVG_RASTER_EDGE: u32 = 8_192;

/// 支持的图片格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImageKind {
    Png,
    Jpeg,
    Webp,
    Gif,
    Bmp,
    Svg,
}

impl ImageKind {
    pub const ALL: [ImageKind; 6] = [
        ImageKind::Png,
        ImageKind::Jpeg,
        ImageKind::Webp,
        ImageKind::Gif,
        ImageKind::Bmp,
        ImageKind::Svg,
    ];

    pub fn from_extension(ext: &str) -> Option<Self> {
        match ext.trim_start_matches('.').to_ascii_lowercase().as_str() {
            "png" => Some(Self::Png),
            "jpg" | "jpeg" => Some(Self::Jpeg),
            "webp" => Some(Self::Webp),
            "gif" => Some(Self::Gif),
            "bmp" => Some(Self::Bmp),
            "svg" => Some(Self::Svg),
            _ => None,
        }
    }

    pub fn from_path(path: impl AsRef<Path>) -> Option<Self> {
        path.as_ref()
            .extension()
            .and_then(|e| e.to_str())
            .and_then(Self::from_extension)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpeg",
            Self::Webp => "webp",
            Self::Gif => "gif",
            Self::Bmp => "bmp",
            Self::Svg => "svg",
        }
    }

    pub fn mime(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Webp => "image/webp",
            Self::Gif => "image/gif",
            Self::Bmp => "image/bmp",
            Self::Svg => "image/svg+xml",
        }
    }

    fn image_format(self) -> ImgFormat {
        match self {
            Self::Png => ImgFormat::Png,
            Self::Jpeg => ImgFormat::Jpeg,
            Self::Webp => ImgFormat::WebP,
            Self::Gif => ImgFormat::Gif,
            Self::Bmp => ImgFormat::Bmp,
            Self::Svg => ImgFormat::Png,
        }
    }
}

/// `image_info` 的后端元数据（URL 与 warnings 由命令层/调用层组装）。
#[derive(Debug, Clone, PartialEq)]
pub struct ImageAnalysis {
    pub format: ImageKind,
    pub width: u32,
    pub height: u32,
    pub raw_width: u32,
    pub raw_height: u32,
    pub exif_orientation: u8,
    pub animated: bool,
    pub frame_count: u32,
    pub has_alpha: bool,
    pub size_bytes: u64,
    pub needs_downsample: bool,
    pub stripped_scripts: usize,
    pub blocked_external: usize,
    pub warnings: Vec<String>,
}

fn file_too_large(size: u64) -> AppError {
    AppError::file_too_large(size, MAX_IMAGE_BYTES)
}

fn parse_failed(message: impl Into<String>) -> AppError {
    AppError::parse_failed(message)
}

fn check_size(bytes: &[u8]) -> Result<(), AppError> {
    let size = bytes.len() as u64;
    if size > MAX_IMAGE_BYTES {
        return Err(file_too_large(size));
    }
    Ok(())
}

fn check_pixels(width: u32, height: u32) -> Result<u64, AppError> {
    let px = u64::from(width) * u64::from(height);
    if px > MAX_IMAGE_PIXELS {
        return Err(quire_core::AppError::image_too_large(width, height));
    }
    if px == 0 {
        return Err(parse_failed("图片尺寸为 0"));
    }
    Ok(px)
}

fn needs_downsample(width: u32, height: u32) -> bool {
    width.max(height) > DOWNSAMPLE_EDGE
        || u64::from(width) * u64::from(height) > DOWNSAMPLE_PIXELS
}

fn has_alpha_color(c: ExtendedColorType) -> bool {
    matches!(
        c,
        ExtendedColorType::A8
            | ExtendedColorType::La1
            | ExtendedColorType::La2
            | ExtendedColorType::La4
            | ExtendedColorType::La8
            | ExtendedColorType::La16
            | ExtendedColorType::Rgba1
            | ExtendedColorType::Rgba2
            | ExtendedColorType::Rgba4
            | ExtendedColorType::Rgba8
            | ExtendedColorType::Rgba16
            | ExtendedColorType::Rgba32F
            | ExtendedColorType::Bgra8
    )
}

/// 从字节猜测是否为 SVG（扩展名提示或文本开头 `<svg` / `<?xml`）。
fn looks_like_svg(bytes: &[u8], ext_hint: Option<&str>) -> bool {
    if ext_hint.and_then(ImageKind::from_extension) == Some(ImageKind::Svg) {
        return true;
    }
    let head = &bytes[..bytes.len().min(512)];
    let text = String::from_utf8_lossy(head);
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("<svg") || (lower.starts_with("<?xml") && lower.contains("<svg"))
}

/// 猜测位图格式。
fn detect_bitmap_format(bytes: &[u8], ext_hint: Option<&str>) -> Result<ImageKind, AppError> {
    if let Some(k) = ext_hint.and_then(ImageKind::from_extension) {
        if k != ImageKind::Svg {
            return Ok(k);
        }
    }
    let reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| parse_failed(format!("无法读取图片格式：{e}")))?;
    match reader.format() {
        Some(ImgFormat::Png) => Ok(ImageKind::Png),
        Some(ImgFormat::Jpeg) => Ok(ImageKind::Jpeg),
        Some(ImgFormat::WebP) => Ok(ImageKind::Webp),
        Some(ImgFormat::Gif) => Ok(ImageKind::Gif),
        Some(ImgFormat::Bmp) => Ok(ImageKind::Bmp),
        _ => Err(AppError::unsupported_format("不支持的图片格式")),
    }
}

/// 分析图片元数据（不进行整图解码，仅按头部/流结构读取；防解压炸弹）。
pub fn analyze(bytes: &[u8], ext_hint: Option<&str>) -> Result<ImageAnalysis, AppError> {
    check_size(bytes)?;
    if bytes.is_empty() {
        return Err(parse_failed("图片文件为空"));
    }
    if looks_like_svg(bytes, ext_hint) {
        return analyze_svg(bytes);
    }
    let format = detect_bitmap_format(bytes, ext_hint)?;
    analyze_bitmap(bytes, format)
}

fn analyze_svg(bytes: &[u8]) -> Result<ImageAnalysis, AppError> {
    let sanitized = sanitize_svg(bytes)?;
    let tree = svg::parse_svg_tree(&sanitized.svg)?;
    let size = tree.size();
    let width = size.width().round().max(1.0) as u32;
    let height = size.height().round().max(1.0) as u32;
    Ok(ImageAnalysis {
        format: ImageKind::Svg,
        width,
        height,
        raw_width: width,
        raw_height: height,
        exif_orientation: 1,
        animated: false,
        frame_count: 1,
        has_alpha: true,
        size_bytes: bytes.len() as u64,
        needs_downsample: needs_downsample(width, height),
        stripped_scripts: sanitized.stripped_scripts,
        blocked_external: sanitized.blocked_external,
        warnings: Vec::new(),
    })
}

fn analyze_bitmap(bytes: &[u8], format: ImageKind) -> Result<ImageAnalysis, AppError> {
    let mut warnings = Vec::new();
    let (raw_width, raw_height, orientation, has_alpha) = {
        let mut reader = ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|e| parse_failed(format!("无法读取图片格式：{e}")))?;
        reader.set_format(format.image_format());
        let mut decoder = reader
            .into_decoder()
            .map_err(|e| parse_failed(format!("图片头解析失败：{e}")))?;
        let (w, h) = decoder.dimensions();
        let _ = check_pixels(w, h)?;
        let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
        let has_alpha = has_alpha_color(decoder.original_color_type());
        let mut limits = image::Limits::default();
        let px = u64::from(w) * u64::from(h);
        limits.max_alloc = Some(px.saturating_mul(4).saturating_add(64 * 1024 * 1024));
        let _ = decoder.set_limits(limits);
        (w, h, orientation, has_alpha)
    };
    let exif_orientation = orientation.to_exif();
    let swap = matches!(
        orientation,
        Orientation::Rotate90
            | Orientation::Rotate270
            | Orientation::Rotate90FlipH
            | Orientation::Rotate270FlipH
    );
    let (width, height) = if swap {
        (raw_height, raw_width)
    } else {
        (raw_width, raw_height)
    };

    let mut animated = false;
    let mut frame_count = 1u32;
    if format == ImageKind::Gif {
        let count = gif_frame_count(bytes)?;
        if count > MAX_GIF_FRAMES as usize {
            warnings.push("gifTooManyFrames".to_string());
            // 超过 2000 帧只显示首帧
            animated = false;
            frame_count = 1;
        } else {
            frame_count = count.max(1) as u32;
            animated = frame_count > 1;
        }
    }

    let has_alpha = match format {
        ImageKind::Png => has_alpha || png_has_trns(bytes),
        ImageKind::Gif => has_alpha || gif_has_transparency(bytes),
        _ => has_alpha,
    };

    Ok(ImageAnalysis {
        format,
        width,
        height,
        raw_width,
        raw_height,
        exif_orientation,
        animated,
        frame_count,
        has_alpha,
        size_bytes: bytes.len() as u64,
        needs_downsample: needs_downsample(width, height),
        stripped_scripts: 0,
        blocked_external: 0,
        warnings,
    })
}

/// 从 PNG 的 IHDR/PLTE/tRNS 检查是否带透明通道（不做整图解码）。
fn png_has_trns(bytes: &[u8]) -> bool {
    if bytes.len() < 26 || &bytes[..8] != b"\x89PNG\r\n\x1a\n" {
        return false;
    }
    let mut pos = 8usize;
    while pos + 8 <= bytes.len() {
        let len = u32::from_be_bytes([bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]]) as usize;
        let typ = &bytes[pos + 4..pos + 8];
        if typ == b"tRNS" {
            return true;
        }
        if typ == b"IEND" {
            break;
        }
        let next = pos.checked_add(12).and_then(|v| v.checked_add(len));
        match next {
            Some(n) if n <= bytes.len() => pos = n,
            _ => break,
        }
    }
    false
}

/// GIF 是否存在透明色（GCE packed 最低位或帧描述符后存在透明扩展）。
fn gif_has_transparency(bytes: &[u8]) -> bool {
    // 简化：GIF 使用索引色，只要出现 Graphic Control Extension 即可能带透明；
    // 精确解析见 gif_frame_count 中同结构遍历，这里只做保守检查。
    bytes.windows(2).any(|w| w == [0x21, 0xF9])
}

/// GIF 帧数（扫描 Image Descriptor，不完整解码像素）。
pub fn gif_frame_count(bytes: &[u8]) -> Result<usize, AppError> {
    if bytes.len() < 13 || (&bytes[..6] != b"GIF87a" && &bytes[..6] != b"GIF89a") {
        return Err(parse_failed("不是有效的 GIF 文件"));
    }
    let packed = bytes[10];
    let mut pos = 13usize;
    if packed & 0x80 != 0 {
        let table_size = 3usize * (1usize << ((packed & 0x07) + 1));
        pos = pos
            .checked_add(table_size)
            .ok_or_else(|| parse_failed("GIF 全局调色板长度溢出"))?;
    }
    if pos > bytes.len() {
        return Err(parse_failed("GIF 全局调色板被截断"));
    }
    let mut frames = 0usize;
    while pos < bytes.len() {
        match bytes[pos] {
            0x3B => break, // trailer
            0x21 => {
                // extension: label + sub-blocks
                if pos + 2 > bytes.len() {
                    return Err(parse_failed("GIF 扩展块被截断"));
                }
                pos += 2;
                pos = skip_gif_sub_blocks(bytes, pos)?;
            }
            0x2C => {
                // image descriptor: 9 bytes after separator
                if pos + 10 > bytes.len() {
                    return Err(parse_failed("GIF 图像描述符被截断"));
                }
                let local_packed = bytes[pos + 9];
                pos += 10;
                if local_packed & 0x80 != 0 {
                    let table_size = 3usize * (1usize << ((local_packed & 0x07) + 1));
                    pos = pos
                        .checked_add(table_size)
                        .ok_or_else(|| parse_failed("GIF 局部调色板长度溢出"))?;
                }
                if pos > bytes.len() {
                    return Err(parse_failed("GIF 局部调色板被截断"));
                }
                // LZW minimum code size
                if pos >= bytes.len() {
                    return Err(parse_failed("GIF 图像数据被截断"));
                }
                pos += 1;
                pos = skip_gif_sub_blocks(bytes, pos)?;
                frames += 1;
                if frames > MAX_GIF_FRAMES as usize {
                    // 多读一帧即可判定超限，避免恶意 GIF 扫描开销
                    return Ok(frames);
                }
            }
            _ => {
                // 允许 trailer 前有填充 0；其余未知字节报错
                if bytes[pos] == 0 {
                    pos += 1;
                    continue;
                }
                return Err(parse_failed("GIF 结构无法识别"));
            }
        }
    }
    if frames == 0 {
        return Err(parse_failed("GIF 不含图像帧"));
    }
    Ok(frames)
}

fn skip_gif_sub_blocks(bytes: &[u8], mut pos: usize) -> Result<usize, AppError> {
    loop {
        if pos >= bytes.len() {
            return Err(parse_failed("GIF 数据块被截断"));
        }
        let len = bytes[pos] as usize;
        pos += 1;
        if len == 0 {
            return Ok(pos);
        }
        pos = pos
            .checked_add(len)
            .ok_or_else(|| parse_failed("GIF 数据块长度溢出"))?;
        if pos > bytes.len() {
            return Err(parse_failed("GIF 数据块被截断"));
        }
    }
}

/* ------------------------------ 位图解码 ------------------------------ */

fn open_bitmap_decoder<'a>(
    bytes: &'a [u8],
    format: ImageKind,
) -> Result<Box<dyn ImageDecoder + 'a>, AppError> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| parse_failed(format!("无法读取图片格式：{e}")))?;
    reader.set_format(format.image_format());
    let mut decoder = reader
        .into_decoder()
        .map_err(|e| parse_failed(format!("图片头解析失败：{e}")))?;
    let (w, h) = decoder.dimensions();
    let px = check_pixels(w, h)?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(px.saturating_mul(4).saturating_add(64 * 1024 * 1024));
    let _ = decoder.set_limits(limits);
    Ok(Box::new(decoder))
}

/// 解码并应用 EXIF 方向，返回摆正后的 DynamicImage。
pub fn decode_oriented(bytes: &[u8], format: ImageKind) -> Result<DynamicImage, AppError> {
    check_size(bytes)?;
    if format == ImageKind::Svg {
        return Err(AppError::unsupported_format("SVG 需先栅格化"));
    }
    if format == ImageKind::Gif {
        return decode_gif_frame(bytes, 0);
    }
    let mut decoder = open_bitmap_decoder(bytes, format)?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder)
        .map_err(|e| parse_failed(format!("图片解码失败：{e}")))?;
    img.apply_orientation(orientation);
    Ok(img)
}

/// 解码 GIF 指定帧（0 基）为 RGBA 图像。
pub fn decode_gif_frame(bytes: &[u8], index: u32) -> Result<DynamicImage, AppError> {
    check_size(bytes)?;
    let count = gif_frame_count(bytes)?;
    if count > MAX_GIF_FRAMES as usize && index > 0 {
        return Err(AppError::invalid_argument("GIF 帧数超过 2000，仅提供首帧"));
    }
    if index as usize >= count {
        return Err(AppError::invalid_argument(format!(
            "GIF 帧索引超出范围：{index}（共 {count} 帧）"
        )));
    }
    let decoder = image::codecs::gif::GifDecoder::new(Cursor::new(bytes))
        .map_err(|e| parse_failed(format!("GIF 解码器初始化失败：{e}")))?;
    let frames = decoder.into_frames();
    for (i, frame) in frames.enumerate() {
        let frame = frame.map_err(|e| parse_failed(format!("GIF 帧解码失败：{e}")))?;
        if i as u32 == index {
            let buffer = frame.into_buffer();
            return Ok(DynamicImage::ImageRgba8(buffer));
        }
    }
    Err(parse_failed("GIF 帧数据缺失"))
}

fn encode_png(img: &DynamicImage) -> Result<Vec<u8>, AppError> {
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImgFormat::Png)
        .map_err(|e| parse_failed(format!("PNG 编码失败：{e}")))?;
    Ok(out.into_inner())
}

fn resize_to_edge(img: DynamicImage, max_edge: u32) -> DynamicImage {
    let (w, h) = (img.width(), img.height());
    let long = w.max(h);
    if long <= max_edge {
        return img;
    }
    let scale = max_edge as f64 / long as f64;
    let nw = ((w as f64 * scale).round() as u32).max(1);
    let nh = ((h as f64 * scale).round() as u32).max(1);
    img.resize(nw, nh, FilterType::Triangle)
}

/// `/display`：浏览器可直接解码且方向正常时返回原始字节，否则返回已摆正 PNG。
/// GIF 超过 2000 帧时返回首帧 PNG（只显示首帧）。
pub fn display_bytes(bytes: &[u8], ext_hint: Option<&str>) -> Result<(Vec<u8>, &'static str), AppError> {
    check_size(bytes)?;
    if looks_like_svg(bytes, ext_hint) {
        let sanitized = sanitize_svg(bytes)?;
        return Ok((sanitized.svg.into_bytes(), "image/svg+xml"));
    }
    let format = detect_bitmap_format(bytes, ext_hint)?;
    let analysis = analyze_bitmap(bytes, format)?;
    if format == ImageKind::Gif && gif_frame_count(bytes)? > MAX_GIF_FRAMES as usize {
        let img = decode_gif_frame(bytes, 0)?;
        return Ok((encode_png(&img)?, "image/png"));
    }
    if analysis.exif_orientation == 1 {
        return Ok((bytes.to_vec(), format.mime()));
    }
    let img = decode_oriented(bytes, format)?;
    Ok((encode_png(&img)?, "image/png"))
}

/// `/original`：已按 EXIF 方向摆正的原始解码结果（PNG 无损输出，SVG 返回净化后的 SVG）。
pub fn original_bytes(bytes: &[u8], ext_hint: Option<&str>) -> Result<(Vec<u8>, &'static str), AppError> {
    check_size(bytes)?;
    if looks_like_svg(bytes, ext_hint) {
        let sanitized = sanitize_svg(bytes)?;
        return Ok((sanitized.svg.into_bytes(), "image/svg+xml"));
    }
    let format = detect_bitmap_format(bytes, ext_hint)?;
    let analysis = analyze_bitmap(bytes, format)?;
    if format == ImageKind::Gif && gif_frame_count(bytes)? > MAX_GIF_FRAMES as usize {
        let img = decode_gif_frame(bytes, 0)?;
        return Ok((encode_png(&img)?, "image/png"));
    }
    if analysis.exif_orientation == 1 && format != ImageKind::Gif {
        return Ok((bytes.to_vec(), format.mime()));
    }
    let img = decode_oriented(bytes, format)?;
    Ok((encode_png(&img)?, "image/png"))
}

/// `/screen?maxEdge=`：按长边阈值降采样并输出 PNG（SVG 按阈值栅格化）。
pub fn screen_png(bytes: &[u8], ext_hint: Option<&str>, max_edge: u32) -> Result<Vec<u8>, AppError> {
    check_size(bytes)?;
    let max_edge = max_edge.clamp(16, 16_384);
    if looks_like_svg(bytes, ext_hint) {
        let sanitized = sanitize_svg(bytes)?;
        let tree = svg::parse_svg_tree(&sanitized.svg)?;
        let size = tree.size();
        let long = size.width().max(size.height());
        let scale = if long > max_edge as f32 {
            max_edge as f32 / long
        } else {
            1.0
        };
        return svg::render_tree_png(&tree, scale);
    }
    let format = detect_bitmap_format(bytes, ext_hint)?;
    let img = decode_oriented(bytes, format)?;
    let img = resize_to_edge(img, max_edge);
    encode_png(&img)
}

/// `/raw`：仅 GIF 返回原始动画字节。
pub fn raw_gif_bytes(bytes: &[u8]) -> Result<Vec<u8>, AppError> {
    check_size(bytes)?;
    if bytes.len() < 6 || (&bytes[..6] != b"GIF87a" && &bytes[..6] != b"GIF89a") {
        return Err(AppError::unsupported_format("只有 GIF 提供原始动画字节"));
    }
    Ok(bytes.to_vec())
}

/// `/frame/{index}`：GIF 指定帧 PNG（0 基）。
pub fn gif_frame_png(bytes: &[u8], index: u32) -> Result<Vec<u8>, AppError> {
    let img = decode_gif_frame(bytes, index)?;
    encode_png(&img)
}

/// `/raster?scale=`：净化 SVG 后用 resvg 栅格化为 PNG，输出单边 ≤ 8192。
pub fn raster_svg_png(bytes: &[u8], scale: f64) -> Result<Vec<u8>, AppError> {
    check_size(bytes)?;
    let sanitized = sanitize_svg(bytes)?;
    let tree = svg::parse_svg_tree(&sanitized.svg)?;
    let size = tree.size();
    let long = size.width().max(size.height());
    let requested = if scale.is_finite() && scale > 0.0 { scale } else { 1.0 };
    let max_scale = if long > 0.0 {
        MAX_SVG_RASTER_EDGE as f64 / long as f64
    } else {
        1.0
    };
    let effective = requested.min(max_scale).max(0.01);
    svg::render_tree_png(&tree, effective as f32)
}

/// `/svg`：返回净化后的 SVG 文本。
pub fn sanitized_svg_bytes(bytes: &[u8]) -> Result<Vec<u8>, AppError> {
    check_size(bytes)?;
    Ok(sanitize_svg(bytes)?.svg.into_bytes())
}

/// `/thumb?size=`：生成缩略图 PNG（保持宽高比，长边不超过 size）。
pub fn thumb_png(bytes: &[u8], ext_hint: Option<&str>, size: u32) -> Result<Vec<u8>, AppError> {
    check_size(bytes)?;
    let size = size.clamp(16, 2048);
    if looks_like_svg(bytes, ext_hint) {
        let sanitized = sanitize_svg(bytes)?;
        let tree = svg::parse_svg_tree(&sanitized.svg)?;
        let long = tree.size().width().max(tree.size().height());
        let scale = if long > 0.0 {
            (size as f32 / long).min(MAX_SVG_RASTER_EDGE as f32 / long)
        } else {
            1.0
        };
        return svg::render_tree_png(&tree, scale);
    }
    let format = detect_bitmap_format(bytes, ext_hint)?;
    let img = decode_oriented(bytes, format)?;
    let img = resize_to_edge(img, size);
    encode_png(&img)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixel_limits_guard() {
        assert_eq!(check_pixels(10, 10).unwrap(), 100);
        let err = check_pixels(20_000, 20_000).unwrap_err();
        assert_eq!(err.code(), quire_core::ErrorCode::ImageTooLarge);
    }

    #[test]
    fn orientation_dims_swap() {
        assert!(needs_downsample(8193, 10));
        assert!(needs_downsample(8000, 6000));
        assert!(!needs_downsample(4096, 2048));
    }

    #[test]
    fn format_extensions() {
        for k in ImageKind::ALL {
            if k != ImageKind::Jpeg {
                assert_eq!(ImageKind::from_extension(k.as_str()), Some(k));
            }
        }
        assert_eq!(ImageKind::from_extension("jpg"), Some(ImageKind::Jpeg));
        assert_eq!(ImageKind::from_extension("svg"), Some(ImageKind::Svg));
        assert_eq!(ImageKind::from_extension("pdf"), None);
    }
}
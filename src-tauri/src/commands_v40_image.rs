//! v0.4.0 B12：图片查看器命令（`image_info` / `image_list_siblings` / `image_open_sibling`）。

use std::cmp::Ordering;
use std::path::Path;
use std::sync::Arc;
use std::time::SystemTime;

use quire_core::{AppError, DocumentKind};
use quire_image::{ImageAnalysis, ImageKind};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::commands_v2::{OpenedDocument, open_document_impl};
use crate::m2_state::{M2Backend, M2State};
use crate::state::{AppCtx, AppState};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSvgInfo {
    pub raster_url: String,
    pub sanitized_url: String,
    pub stripped_scripts: usize,
    pub blocked_external: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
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
    pub display_url: String,
    pub original_url: String,
    pub screen_url: Option<String>,
    pub raw_url: Option<String>,
    pub thumb_url: String,
    pub svg: Option<ImageSvgInfo>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSiblingItem {
    pub path: String,
    pub name: String,
    pub format: ImageKind,
    pub size_bytes: u64,
    pub mtime: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSiblings {
    pub sort: String,
    pub current_index: usize,
    pub items: Vec<ImageSiblingItem>,
    pub warnings: Vec<String>,
}

pub fn image_asset_base(doc_id: u64, rev: u32) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://quire-asset.localhost/image/{doc_id}/{rev}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("quire-asset://localhost/image/{doc_id}/{rev}")
    }
}

async fn blocking<T, F>(f: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    match tokio::task::spawn_blocking(f).await {
        Ok(result) => result,
        Err(e) => Err(AppError::parse_failed(format!("后台任务异常：{e}"))),
    }
}

fn require_image_kind(snap: &quire_docs::pool::Snapshot) -> Result<ImageKind, AppError> {
    if snap.kind != DocumentKind::Image {
        return Err(AppError::unsupported_format("这份文档不是图片，无法执行图片操作"));
    }
    ImageKind::from_path(&snap.key.canonical_path)
        .ok_or_else(|| AppError::unsupported_format("不支持的图片格式"))
}

pub fn image_info_from_analysis(doc_id: u64, rev: u32, analysis: &ImageAnalysis) -> ImageInfo {
    let base = image_asset_base(doc_id, rev);
    let is_gif = analysis.format == ImageKind::Gif;
    let is_svg = analysis.format == ImageKind::Svg;
    ImageInfo {
        format: analysis.format,
        width: analysis.width,
        height: analysis.height,
        raw_width: analysis.raw_width,
        raw_height: analysis.raw_height,
        exif_orientation: analysis.exif_orientation,
        animated: analysis.animated,
        frame_count: analysis.frame_count,
        has_alpha: analysis.has_alpha,
        size_bytes: analysis.size_bytes,
        needs_downsample: analysis.needs_downsample,
        display_url: format!("{base}/display"),
        original_url: format!("{base}/original"),
        screen_url: analysis
            .needs_downsample
            .then(|| format!("{base}/screen?maxEdge=4096")),
        raw_url: is_gif.then(|| format!("{base}/raw")),
        thumb_url: format!("{base}/thumb?size=256"),
        svg: is_svg.then(|| ImageSvgInfo {
            raster_url: format!("{base}/raster?scale=1"),
            sanitized_url: format!("{base}/svg"),
            stripped_scripts: analysis.stripped_scripts,
            blocked_external: analysis.blocked_external,
        }),
        warnings: analysis.warnings.clone(),
    }
}

pub async fn image_info_impl(ctx: AppCtx, doc_id: u64, rev: u32) -> Result<ImageInfo, AppError> {
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let format = require_image_kind(&snap)?;
        let analysis = quire_image::analyze(&snap.bytes, Some(format.as_str()))?;
        Ok(image_info_from_analysis(doc_id, rev, &analysis))
    })
    .await
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SiblingSort {
    Natural,
    Name,
    Mtime,
}

impl SiblingSort {
    fn parse(s: Option<&str>) -> Result<Self, AppError> {
        match s.unwrap_or("natural") {
            "natural" => Ok(Self::Natural),
            "name" => Ok(Self::Name),
            "mtime" => Ok(Self::Mtime),
            other => Err(AppError::invalid_argument(format!(
                "sort 只支持 natural / name / mtime，收到：{other}"
            ))),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Natural => "natural",
            Self::Name => "name",
            Self::Mtime => "mtime",
        }
    }
}

fn natural_cmp(a: &str, b: &str) -> Ordering {
    let ac: Vec<char> = a.to_lowercase().chars().collect();
    let bc: Vec<char> = b.to_lowercase().chars().collect();
    let (mut i, mut j) = (0usize, 0usize);
    while i < ac.len() && j < bc.len() {
        if ac[i].is_ascii_digit() && bc[j].is_ascii_digit() {
            let si = i;
            while i < ac.len() && ac[i].is_ascii_digit() {
                i += 1;
            }
            let sj = j;
            while j < bc.len() && bc[j].is_ascii_digit() {
                j += 1;
            }
            let na: String = ac[si..i].iter().collect();
            let nb: String = bc[sj..j].iter().collect();
            let ta = na.trim_start_matches('0');
            let tb = nb.trim_start_matches('0');
            let ord = ta.len().cmp(&tb.len()).then_with(|| ta.cmp(tb));
            if ord != Ordering::Equal {
                return ord;
            }
            // 数值相等时继续比较剩余部分；完全相等的数字串再按原始长度决定（12 与 012）
            let raw_ord = na.len().cmp(&nb.len());
            if raw_ord != Ordering::Equal {
                // 继续看后续字符，只有后续也相同才需要该 tie-break，简化保留原顺序
                continue;
            }
            continue;
        }
        let ord = ac[i].cmp(&bc[j]);
        if ord != Ordering::Equal {
            return ord;
        }
        i += 1;
        j += 1;
    }
    i.cmp(&j)
}

fn name_cmp(a: &str, b: &str) -> Ordering {
    a.to_lowercase().cmp(&b.to_lowercase())
}

fn sibling_item_for(path: &Path, name: &str, format: ImageKind, meta: Option<&std::fs::Metadata>) -> ImageSiblingItem {
    let size = meta.map(|m| m.len()).unwrap_or(0);
    let mtime = meta
        .and_then(|m| m.modified().ok())
        .map(quire_store::iso_utc_from_system_time)
        .unwrap_or_else(|| "1970-01-01T00:00:00.000Z".to_string());
    ImageSiblingItem {
        path: path.to_string_lossy().into_owned(),
        name: name.to_string(),
        format,
        size_bytes: size,
        mtime,
    }
}

pub async fn image_list_siblings_impl(
    ctx: AppCtx,
    doc_id: u64,
    rev: u32,
    sort: Option<String>,
) -> Result<ImageSiblings, AppError> {
    let sort_kind = SiblingSort::parse(sort.as_deref())?;
    blocking(move || {
        let snap = ctx.snapshot(doc_id, rev)?;
        let current_format = require_image_kind(&snap)?;
        let current_path = snap.key.canonical_path.clone();
        let current_name = current_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| snap.name.clone());
        let parent = current_path.parent().map(Path::to_path_buf);
        let mut warnings = Vec::new();
        let mut rows: Vec<(ImageSiblingItem, SystemTime)> = Vec::new();

        let mut dir_ok = false;
        if let Some(parent) = parent.as_deref() {
            match std::fs::read_dir(parent) {
                Ok(entries) => {
                    dir_ok = true;
                    for entry in entries.flatten() {
                        let p = entry.path();
                        let Ok(meta) = entry.metadata() else {
                            continue;
                        };
                        if !meta.is_file() {
                            continue;
                        }
                        let Some(format) = ImageKind::from_path(&p) else {
                            continue;
                        };
                        let name = entry.file_name().to_string_lossy().into_owned();
                        let item = sibling_item_for(&p, &name, format, Some(&meta));
                        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                        rows.push((item, mtime));
                    }
                }
                Err(_) => {
                    warnings.push("directoryUnreadable".to_string());
                }
            }
        }

        if !dir_ok {
            let meta = std::fs::metadata(&current_path).ok();
            rows.push((
                sibling_item_for(&current_path, &current_name, current_format, meta.as_ref()),
                meta.and_then(|m| m.modified().ok()).unwrap_or(SystemTime::UNIX_EPOCH),
            ));
        } else if !rows.iter().any(|(item, _)| Path::new(&item.path) == current_path) {
            let meta = std::fs::metadata(&current_path).ok();
            rows.push((
                sibling_item_for(&current_path, &current_name, current_format, meta.as_ref()),
                meta.and_then(|m| m.modified().ok()).unwrap_or(SystemTime::UNIX_EPOCH),
            ));
        }

        match sort_kind {
            SiblingSort::Natural => rows.sort_by(|(a, _), (b, _)| {
                natural_cmp(&a.name, &b.name).then_with(|| a.name.cmp(&b.name))
            }),
            SiblingSort::Name => rows.sort_by(|(a, _), (b, _)| {
                name_cmp(&a.name, &b.name).then_with(|| a.name.cmp(&b.name))
            }),
            SiblingSort::Mtime => rows.sort_by(|(a, ma), (b, mb)| {
                ma.cmp(mb)
                    .then_with(|| natural_cmp(&a.name, &b.name))
                    .then_with(|| a.name.cmp(&b.name))
            }),
        }

        let items: Vec<ImageSiblingItem> = rows.into_iter().map(|(item, _)| item).collect();
        let current_index = items
            .iter()
            .position(|item| Path::new(&item.path) == current_path)
            .unwrap_or(0);

        // 更新允许列表：image_open_sibling 只允许打开最近一次列表中的图片。
        {
            let mut guard = ctx
                .image_sibling_allowlist
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard.clear();
            for item in &items {
                guard.insert(item.path.clone());
            }
        }

        Ok(ImageSiblings {
            sort: sort_kind.as_str().to_string(),
            current_index,
            items,
            warnings,
        })
    })
    .await
}

pub async fn image_open_sibling_impl(
    ctx: AppCtx,
    m2: Arc<M2Backend>,
    path: String,
    tab_id: String,
) -> Result<OpenedDocument, AppError> {
    let allowed = {
        let guard = ctx
            .image_sibling_allowlist
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.contains(&path)
    };
    if !allowed {
        return Err(AppError::invalid_argument_reason(
            "只能打开最近一次 image_list_siblings 返回的同目录图片",
            "pathNotAllowed",
        ));
    }
    let opened = open_document_impl(ctx.clone(), path, tab_id).await?;
    // 登记到书库（复用 document_resolve 的路径 / 指纹 / 索引流程）。
    let _ = crate::commands_m2_store::document_resolve_impl(ctx, m2, opened.doc_id, opened.rev)
        .await?;
    Ok(opened)
}

/// 胶片栏真实缩略图：仅允许最近一次 `image_list_siblings` 返回的同目录图片，返回 96px PNG 字节。
pub async fn image_sibling_thumb_impl(ctx: AppCtx, path: String) -> Result<Vec<u8>, AppError> {
    let allowed = {
        let guard = ctx
            .image_sibling_allowlist
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.contains(&path)
    };
    if !allowed {
        return Err(AppError::invalid_argument_reason(
            "只能读取最近一次 image_list_siblings 返回的同目录图片",
            "pathNotAllowed",
        ));
    }
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        let format = ImageKind::from_path(p)
            .ok_or_else(|| AppError::unsupported_format("不是支持的图片格式"))?;
        let meta = std::fs::metadata(p).map_err(|_| AppError::not_found("图片文件不存在"))?;
        if meta.len() > quire_image::MAX_IMAGE_BYTES {
            return Err(AppError::file_too_large(meta.len(), quire_image::MAX_IMAGE_BYTES));
        }
        let bytes = std::fs::read(p).map_err(|e| AppError::io(format!("无法读取图片：{e}")))?;
        quire_image::thumb_png(&bytes, Some(format.as_str()), 96)
    })
    .await
    .map_err(|e| AppError::parse_failed(format!("缩略图任务异常：{e}")))?
}

#[tauri::command]
pub async fn image_info(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
) -> Result<ImageInfo, AppError> {
    image_info_impl(state.ctx(), doc_id, rev).await
}

#[tauri::command]
pub async fn image_list_siblings(
    state: State<'_, AppState>,
    doc_id: u64,
    rev: u32,
    sort: Option<String>,
) -> Result<ImageSiblings, AppError> {
    image_list_siblings_impl(state.ctx(), doc_id, rev, sort).await
}

#[tauri::command]
pub async fn image_open_sibling(
    state: State<'_, AppState>,
    m2: State<'_, M2State>,
    path: String,
    tab_id: String,
) -> Result<OpenedDocument, AppError> {
    image_open_sibling_impl(state.ctx(), m2.backend()?, path, tab_id).await
}

/// 书库图片卡片缩略图：按本地路径生成 256px PNG 字节（用于最近阅读等尚未登记 docKey 的图片项）。
pub async fn image_path_thumb_impl(path: String, size: Option<u32>) -> Result<Vec<u8>, AppError> {
    tokio::task::spawn_blocking(move || {
        let p = Path::new(&path);
        let format = ImageKind::from_path(p)
            .ok_or_else(|| AppError::unsupported_format("不是支持的图片格式"))?;
        let meta = std::fs::metadata(p).map_err(|_| AppError::not_found("图片文件不存在"))?;
        if meta.len() > quire_image::MAX_IMAGE_BYTES {
            return Err(AppError::file_too_large(meta.len(), quire_image::MAX_IMAGE_BYTES));
        }
        let bytes = std::fs::read(p).map_err(|e| AppError::io(format!("无法读取图片：{e}")))?;
        let target = size.unwrap_or(256).clamp(16, 512);
        quire_image::thumb_png(&bytes, Some(format.as_str()), target)
    })
    .await
    .map_err(|e| AppError::parse_failed(format!("缩略图任务异常：{e}")))?
}

#[tauri::command]
pub async fn image_path_thumb(path: String, size: Option<u32>) -> Result<Vec<u8>, AppError> {
    image_path_thumb_impl(path, size).await
}

#[tauri::command]
pub async fn image_sibling_thumb(
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<u8>, AppError> {
    image_sibling_thumb_impl(state.ctx(), path).await
}
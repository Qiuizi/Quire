//! 预算配置与像素预算（M1 落地包 1.3）。

use serde_json::Value;

/// 位图单边最大像素（hayro 内部用 u16，超过会被截断）。
pub const MAX_BITMAP_SIDE: u32 = 65_535;

/// 像素预算降采样后低于该缩放比时，认为单页位图已不具可读性，改走瓦片路径。
pub const MIN_RENDER_SCALE: f32 = 0.05;

const MIB: u64 = 1024 * 1024;

/// 全部可配置的运行时预算。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QuireLimits {
    pub max_file_bytes: u64,
    pub max_page_pixels: u64,
    pub max_snapshot_pool_bytes: u64,
    pub max_render_cache_bytes: u64,
    pub max_inflight_render_bytes: u64,
    pub render_timeout_ms: u64,
    pub render_threads: usize,
    pub lopdf_max_decompressed_bytes: u64,
    pub prefetch_adjacent_pages: u32,
}

impl Default for QuireLimits {
    fn default() -> Self {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(2)
            .clamp(2, 4);
        Self {
            max_file_bytes: 512 * MIB,
            max_page_pixels: 32_000_000,
            max_snapshot_pool_bytes: 512 * MIB,
            max_render_cache_bytes: 256 * MIB,
            max_inflight_render_bytes: 256 * MIB,
            render_timeout_ms: 15_000,
            render_threads: threads,
            lopdf_max_decompressed_bytes: 64 * MIB,
            prefetch_adjacent_pages: 1,
        }
    }
}

fn read_u64(value: &Value, key: &str, current: &mut u64, warnings: &mut Vec<String>) -> bool {
    let Some(raw) = value.get(key) else {
        return false;
    };
    let ok = raw
        .as_u64()
        .filter(|v| *v > 0)
        .or_else(|| raw.as_i64().filter(|v| *v > 0).map(|v| v as u64))
        .or_else(|| {
            raw.as_f64().filter(|v| v.is_finite() && *v >= 1.0).map(|v| v as u64)
        });
    match ok {
        Some(v) => {
            *current = v;
            true
        }
        None => {
            warnings.push(format!("{key}: 非法值 {raw}，回退默认"));
            false
        }
    }
}

impl QuireLimits {
    /// 用 JSON 对象部分覆盖当前预算；非法值（0、负数、非数字）保持原值并返回告警。
    pub fn apply_json(&mut self, value: &Value) -> Vec<String> {
        let mut warnings = Vec::new();
        if !value.is_object() {
            warnings.push("预算配置不是 JSON 对象，忽略".into());
            return warnings;
        }
        let _ = read_u64(value, "maxFileBytes", &mut self.max_file_bytes, &mut warnings);
        let _ = read_u64(value, "max_file_bytes", &mut self.max_file_bytes, &mut warnings);
        let _ = read_u64(value, "maxPagePixels", &mut self.max_page_pixels, &mut warnings);
        let _ = read_u64(value, "max_page_pixels", &mut self.max_page_pixels, &mut warnings);
        let _ = read_u64(
            value,
            "maxSnapshotPoolBytes",
            &mut self.max_snapshot_pool_bytes,
            &mut warnings,
        );
        let _ = read_u64(
            value,
            "max_snapshot_pool_bytes",
            &mut self.max_snapshot_pool_bytes,
            &mut warnings,
        );
        let _ = read_u64(
            value,
            "maxRenderCacheBytes",
            &mut self.max_render_cache_bytes,
            &mut warnings,
        );
        let _ = read_u64(
            value,
            "max_render_cache_bytes",
            &mut self.max_render_cache_bytes,
            &mut warnings,
        );
        let _ = read_u64(
            value,
            "maxInflightRenderBytes",
            &mut self.max_inflight_render_bytes,
            &mut warnings,
        );
        let _ = read_u64(
            value,
            "max_inflight_render_bytes",
            &mut self.max_inflight_render_bytes,
            &mut warnings,
        );
        let _ = read_u64(value, "renderTimeoutMs", &mut self.render_timeout_ms, &mut warnings);
        let _ = read_u64(value, "render_timeout_ms", &mut self.render_timeout_ms, &mut warnings);

        if let Some(raw) = value.get("renderThreads").or_else(|| value.get("render_threads")) {
            match raw
                .as_u64()
                .filter(|v| (1..=32).contains(v))
                .or_else(|| raw.as_i64().filter(|v| (1..=32).contains(v)).map(|v| v as u64))
            {
                Some(v) => self.render_threads = v as usize,
                None => warnings.push(format!("renderThreads: 非法值 {raw}，回退默认")),
            }
        }
        let _ = read_u64(
            value,
            "lopdfMaxDecompressedBytes",
            &mut self.lopdf_max_decompressed_bytes,
            &mut warnings,
        );
        let _ = read_u64(
            value,
            "lopdf_max_decompressed_bytes",
            &mut self.lopdf_max_decompressed_bytes,
            &mut warnings,
        );
        let mut prefetch = self.prefetch_adjacent_pages as u64;
        if read_u64(
            value,
            "prefetchAdjacentPages",
            &mut prefetch,
            &mut warnings,
        ) {
            self.prefetch_adjacent_pages = prefetch.min(32) as u32;
        }
        if read_u64(
            value,
            "prefetch_adjacent_pages",
            &mut prefetch,
            &mut warnings,
        ) {
            self.prefetch_adjacent_pages = prefetch.min(32) as u32;
        }
        warnings
    }

    /// 默认值 + JSON 部分覆盖。
    pub fn from_json(value: &Value) -> (Self, Vec<String>) {
        let mut limits = Self::default();
        let warnings = limits.apply_json(value);
        (limits, warnings)
    }

    pub fn from_json_str(json: &str) -> Result<(Self, Vec<String>), serde_json::Error> {
        let value: Value = serde_json::from_str(json)?;
        Ok(Self::from_json(&value))
    }

    fn env_u64(name: &str, current: &mut u64, warnings: &mut Vec<String>) {
        let Ok(raw) = std::env::var(name) else {
            return;
        };
        if raw.trim().is_empty() {
            return;
        }
        match raw.trim().parse::<u64>() {
            Ok(v) if v > 0 => *current = v,
            _ => warnings.push(format!("环境变量 {name}={raw} 非法，回退原值")),
        }
    }

    /// 读取 `QUIRE_*` 环境变量覆盖；非法值回退并返回告警。
    pub fn apply_env(&mut self) -> Vec<String> {
        let mut warnings = Vec::new();
        Self::env_u64("QUIRE_MAX_FILE_BYTES", &mut self.max_file_bytes, &mut warnings);
        Self::env_u64("QUIRE_MAX_PAGE_PIXELS", &mut self.max_page_pixels, &mut warnings);
        Self::env_u64(
            "QUIRE_MAX_SNAPSHOT_POOL_BYTES",
            &mut self.max_snapshot_pool_bytes,
            &mut warnings,
        );
        Self::env_u64(
            "QUIRE_MAX_RENDER_CACHE_BYTES",
            &mut self.max_render_cache_bytes,
            &mut warnings,
        );
        Self::env_u64(
            "QUIRE_MAX_INFLIGHT_RENDER_BYTES",
            &mut self.max_inflight_render_bytes,
            &mut warnings,
        );
        Self::env_u64("QUIRE_RENDER_TIMEOUT_MS", &mut self.render_timeout_ms, &mut warnings);
        Self::env_u64(
            "QUIRE_LOPDF_MAX_DECOMPRESSED_BYTES",
            &mut self.lopdf_max_decompressed_bytes,
            &mut warnings,
        );
        if let Ok(raw) = std::env::var("QUIRE_RENDER_THREADS") {
            match raw.trim().parse::<usize>() {
                Ok(v) if (1..=32).contains(&v) => self.render_threads = v,
                _ => warnings.push(format!("环境变量 QUIRE_RENDER_THREADS={raw} 非法，回退原值")),
            }
        }
        if let Ok(raw) = std::env::var("QUIRE_PREFETCH_ADJACENT_PAGES") {
            match raw.trim().parse::<u32>() {
                Ok(v) if (1..=32).contains(&v) => self.prefetch_adjacent_pages = v,
                _ => warnings.push(format!(
                    "环境变量 QUIRE_PREFETCH_ADJACENT_PAGES={raw} 非法，回退原值"
                )),
            }
        }
        warnings
    }

    /// 默认值 → 可选配置文件（`QUIRE_LIMITS_FILE` 或 `~/.quire/limits.json`）→ 环境变量。
    /// 告警写入 stderr（不包含文档内容）。
    pub fn load() -> Self {
        let mut limits = Self::default();
        let mut warnings = Vec::new();
        let config_path = std::env::var_os("QUIRE_LIMITS_FILE")
            .map(std::path::PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME")
                    .or_else(|| std::env::var_os("USERPROFILE"))
                    .map(|home| std::path::PathBuf::from(home).join(".quire").join("limits.json"))
            });
        if let Some(path) = config_path {
            if path.is_file() {
                match std::fs::read_to_string(&path)
                    .map_err(|e| e.to_string())
                    .and_then(|s| serde_json::from_str::<Value>(&s).map_err(|e| e.to_string()))
                {
                    Ok(value) => warnings.extend(limits.apply_json(&value)),
                    Err(e) => warnings.push(format!("读取预算配置文件失败：{e}")),
                }
            }
        }
        warnings.extend(limits.apply_env());
        for w in &warnings {
            eprintln!("[quire-limits] {w}");
        }
        limits
    }
}

/// 校验渲染缩放比：必须为有限正数，否则返回 INVALID_ARGUMENT。
pub fn validate_scale(scale: f32) -> Result<f32, crate::AppError> {
    if scale.is_finite() && scale > 0.0 {
        Ok(scale)
    } else {
        Err(crate::AppError::invalid_argument("scale 必须为正的有限数值"))
    }
}

/// 像素预算内的有效缩放比。
///
/// 目标像素 = ceil(宽_pt × scale) × ceil(高_pt × scale)；超过 `max_page_pixels` 时按
/// `scale × sqrt(max_page_pixels / 目标像素)` 降低；同时保证单边不超过 65535 像素。
/// `width_pt` / `height_pt` 应为旋转后的页面显示尺寸。
pub fn fit_scale(width_pt: f32, height_pt: f32, scale: f32, limits: &QuireLimits) -> f32 {
    fit_scale_budget(
        width_pt,
        height_pt,
        scale,
        limits.max_page_pixels,
        MAX_BITMAP_SIDE,
    )
}

/// 与 [`fit_scale`] 相同的预算逻辑，但直接接收像素上限与单边上限（供渲染池 / 引擎复用）。
pub fn fit_scale_budget(
    width_pt: f32,
    height_pt: f32,
    scale: f32,
    max_page_pixels: u64,
    max_bitmap_side: u32,
) -> f32 {
    if !scale.is_finite() || scale <= 0.0 {
        return scale;
    }
    let w = width_pt.max(0.0) as f64;
    let h = height_pt.max(0.0) as f64;
    if w <= 0.0 || h <= 0.0 {
        return scale;
    }
    let max_side = max_bitmap_side.max(1) as f64;
    let mut eff = scale as f64;

    // 单边上限（hayro 内部 u16，默认 65535），留极小余量防止 ceil 进位。
    let max_side_scale = (max_side / w).min(max_side / h);
    if eff > max_side_scale {
        eff = max_side_scale * (1.0 - 1e-6);
    }

    let pixels = (w * eff).ceil() * (h * eff).ceil();
    let limit = max_page_pixels.max(1) as f64;
    if pixels > limit {
        eff *= (limit / pixels).sqrt();
        // ceil 进位可能让结果略超上限，逐次微调直到严格满足预算。
        let mut guard = 0;
        while (w * eff).ceil() * (h * eff).ceil() > limit && guard < 64 {
            eff *= 1.0 - 1e-6;
            guard += 1;
        }
    }

    // 降采样后再次检查单边（极端长边页面）。
    if (w * eff).ceil() > max_side || (h * eff).ceil() > max_side {
        let side = (max_side / w).min(max_side / h);
        eff = eff.min(side * (1.0 - 1e-6));
    }

    // 以 f32 精度复核：ceil 进位与 f64→f32 舍入都可能让结果略超预算，逐步微调到严格满足。
    let pixel_limit = max_page_pixels.max(1);
    let side_limit = max_bitmap_side.max(1) as u64;
    let mut eff32 = eff as f32;
    let mut guard = 0u32;
    while guard < 100_000 {
        let pw = (w * eff32 as f64).ceil() as u64;
        let ph = (h * eff32 as f64).ceil() as u64;
        if pw.saturating_mul(ph) <= pixel_limit && pw <= side_limit && ph <= side_limit {
            break;
        }
        eff32 = (eff32 as f64 * (1.0 - 1e-6)) as f32;
        guard += 1;
    }
    eff32
}

/// 降低缩放后仍不适合单页位图（需要走瓦片）的极大页面。
pub fn needs_tiles(width_pt: f32, height_pt: f32, scale: f32, limits: &QuireLimits) -> bool {
    if !scale.is_finite() || scale <= 0.0 || !width_pt.is_finite() || !height_pt.is_finite() {
        return false;
    }
    let w = width_pt.max(0.0) as f64;
    let h = height_pt.max(0.0) as f64;
    if w <= 0.0 || h <= 0.0 {
        return false;
    }
    // 页面本身超过单边上限，或按预算降低后缩放比低于可读下限。
    if w > MAX_BITMAP_SIDE as f64 || h > MAX_BITMAP_SIDE as f64 {
        return true;
    }
    let eff = fit_scale(width_pt, height_pt, scale, limits) as f64;
    if eff < MIN_RENDER_SCALE as f64 {
        return true;
    }
    let pixels = (w * eff).ceil() * (h * eff).ceil();
    pixels > limits.max_page_pixels.max(1) as f64
}
//! 应用共享状态（M1-T4）：引擎、快照池、有界渲染池与预算。
//!
//! `AppState` 由 Tauri 管理；内部异步任务与 `quire-asset` 协议只拿它的 `AppCtx`
//! 克隆（全是 `Arc`），因此可以安全地移交给 `spawn_blocking` 或协议回调线程。

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use quire_core::{AppError, DocId, DocumentKind, QuireLimits, Rev};
use quire_docs::pool::{DocSnapshotStore, Snapshot};
use quire_pdf::engine::{PageSize, PdfDoc, PdfDocumentInfo, PdfEngine};
use quire_pdf::{PureRustPdfEngine, RenderPool};

/// 缓存在快照上的 PDF 句柄：文档 + 元信息 + 页尺寸表（`Arc` 共享，渲染池直接复用）。
pub struct PdfHandle {
    pub doc: Arc<dyn PdfDoc>,
    pub info: PdfDocumentInfo,
    pub pages: Arc<Vec<PageSize>>,
}

/// 旧版前端兼容层需要的临时映射（仅兼容期内使用，前端切换完成后随兼容层一起删除）。
#[derive(Default)]
pub(crate) struct LegacyCompat {
    /// 旧 `open_document(path)` 返回的 `docId` → 快照 `rev`（旧命令没有 rev 参数）。
    pub(crate) revs: HashMap<u64, u32>,
    /// 旧 `pdf_page_text` 使用的旧解析句柄（保持旧 `PageText` 返回格式）。
    pub(crate) pdfs: HashMap<u64, Arc<quire_pdf::PdfDoc>>,
}

/// 可从 `AppState` 克隆出来的任务上下文。
#[derive(Clone)]
pub struct AppCtx {
    pub pdf_engine: Arc<dyn PdfEngine + Send + Sync>,
    pub snapshots: Arc<DocSnapshotStore>,
    pub render_pool: Arc<RenderPool>,
    /// B12：最近一次 `image_list_siblings` 的结果路径白名单（`image_open_sibling` 只允许打开这里面的路径）。
    pub(crate) image_sibling_allowlist: Arc<Mutex<HashSet<String>>>,
    pub(crate) legacy: Arc<Mutex<LegacyCompat>>,
}

/// Tauri 管理的全局状态。
pub struct AppState {
    pub pdf_engine: Arc<dyn PdfEngine + Send + Sync>,
    pub snapshots: Arc<DocSnapshotStore>,
    pub render_pool: Arc<RenderPool>,
    /// 契约要求保留的预算快照，供诊断与后续命令查询。
    #[allow(dead_code)]
    pub limits: Arc<QuireLimits>,
    image_sibling_allowlist: Arc<Mutex<HashSet<String>>>,
    legacy: Arc<Mutex<LegacyCompat>>,
}

/// 选择 PDF 引擎：M1 默认只启用纯 Rust 的 hayro + lopdf 实现。
///
/// `pdfium` feature 在 M1 中不编译进来（默认 feature 不含它）；将来接入时也放在
/// `#[cfg(feature = "pdfium")]` 分支里。
pub fn select_pdf_engine(limits: &QuireLimits) -> Arc<dyn PdfEngine + Send + Sync> {
    #[cfg(feature = "pdfium")]
    {
        // M1 尚未实现 pdfium 引擎；即使启用该 feature 也回落到纯 Rust 引擎。
        Arc::new(PureRustPdfEngine::new(limits.clone()))
    }
    #[cfg(not(feature = "pdfium"))]
    {
        Arc::new(PureRustPdfEngine::new(limits.clone()))
    }
}

impl AppState {
    pub fn new(limits: QuireLimits) -> Self {
        let limits = Arc::new(limits);
        let pdf_engine = select_pdf_engine(&limits);
        let snapshots = Arc::new(DocSnapshotStore::new((*limits).clone()));
        let render_pool = RenderPool::new(pdf_engine.clone(), (*limits).clone());
        Self {
            pdf_engine,
            snapshots,
            render_pool,
            limits,
            image_sibling_allowlist: Arc::new(Mutex::new(HashSet::new())),
            legacy: Arc::new(Mutex::new(LegacyCompat::default())),
        }
    }

    /// 生成任务上下文（克隆 Arc，不持有 `State` 借用）。
    pub fn ctx(&self) -> AppCtx {
        AppCtx {
            pdf_engine: self.pdf_engine.clone(),
            snapshots: self.snapshots.clone(),
            render_pool: self.render_pool.clone(),
            image_sibling_allowlist: self.image_sibling_allowlist.clone(),
            legacy: self.legacy.clone(),
        }
    }
}

impl AppCtx {
    /// 取快照（不改 refs；`Arc<Snapshot>` 本身保证在途期间字典与字节存活）。
    ///
    /// `release_document` 把 `refs` 减到 0 后，该快照在 LRU 淘汰前仍留在池里，
    /// 但新的读取一律视为 `SNAPSHOT_GONE`（与「关闭标签后不再可访问」契约一致）。
    pub fn snapshot(&self, doc_id: u64, rev: u32) -> Result<Arc<Snapshot>, AppError> {
        let snap = self
            .snapshots
            .snapshot(DocId(doc_id), Rev(rev))
            .ok_or_else(|| AppError::snapshot_gone(doc_id, rev))?;
        if snap.ref_count() == 0 {
            return Err(AppError::snapshot_gone(doc_id, rev));
        }
        Ok(snap)
    }

    /// 取（或惰性打开并缓存）PDF 句柄。
    pub fn pdf_handle(&self, doc_id: u64, rev: u32) -> Result<Arc<PdfHandle>, AppError> {
        let snap = self.snapshot(doc_id, rev)?;
        self.pdf_handle_for_snapshot(&snap)
    }

    pub fn pdf_handle_for_snapshot(&self, snap: &Arc<Snapshot>) -> Result<Arc<PdfHandle>, AppError> {
        if snap.kind != DocumentKind::Pdf {
            return Err(AppError::unsupported_format("这份文档不是 PDF，无法进行 PDF 操作"));
        }
        if let Some(handle) = snap.pdf_handle::<PdfHandle>() {
            return Ok(handle);
        }
        let boxed = self.pdf_engine.open_shared(snap.bytes.clone(), None)?;
        let info = boxed.info().clone();
        let handle = Arc::new(PdfHandle {
            doc: Arc::from(boxed),
            info: info.clone(),
            pages: Arc::new(info.pages),
        });
        snap.set_pdf_handle(handle.clone());
        Ok(handle)
    }

    pub(crate) fn legacy(&self) -> std::sync::MutexGuard<'_, LegacyCompat> {
        self.legacy.lock().unwrap_or_else(|e| e.into_inner())
    }
}
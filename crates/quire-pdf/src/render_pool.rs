//! M1 渲染池：有界后台线程、优先级队列、generation 取消、位图 LRU 与在途字节预算。
//!
//! 线程模型：`render_threads` 个常驻 Worker；每个 Worker 的循环里持有当前文档的
//! hayro `Pdf` 与 `RenderCache` 局部变量（见 `pure_rust::run_session`），同一文档的
//! 连续任务复用同一份缓存，切换文档时一起释放（方案 B）。

use std::cmp::Ordering as CmpOrdering;
use std::collections::{BinaryHeap, HashMap};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use quire_core::{AppError, DocId, QuireLimits, Rev, validate_scale};
use tokio::sync::{Semaphore, oneshot};
use tokio_util::sync::CancellationToken;

use crate::engine::{
    BitmapFormat, EngineId, PageSize, PdfEngine, RenderBudget, RenderRequest, RenderedBitmap,
    Rotation, clamped_clip, render_target,
};

/// 任务优先级：可见页 > 邻页预取 > 后台任务。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Priority {
    Visible = 0,
    AdjacentPrefetch = 1,
    Background = 2,
}

/// 视图键：每个标签页 + 文档一组 generation / 取消令牌。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ViewportKey {
    pub tab_id: String,
    pub doc_id: DocId,
}

impl ViewportKey {
    pub fn new(tab_id: impl Into<String>, doc_id: DocId) -> Self {
        Self {
            tab_id: tab_id.into(),
            doc_id,
        }
    }
}

pub(crate) struct ViewportState {
    pub(crate) generation: AtomicU64,
    pub(crate) cancel: Mutex<CancellationToken>,
}

impl ViewportState {
    fn new() -> Self {
        Self {
            generation: AtomicU64::new(0),
            cancel: Mutex::new(CancellationToken::new()),
        }
    }

    fn token(&self) -> CancellationToken {
        self.cancel.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

/// 位图缓存键。
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct BitmapKey {
    pub doc_id: DocId,
    pub rev: Rev,
    pub page: u32,
    pub scale_milli: u32,
    pub rotation: Rotation,
    pub tile: Option<(u16, u16, u16)>,
    pub format: BitmapFormat,
    pub engine: EngineId,
}

struct CacheEntry {
    bitmap: RenderedBitmap,
    bytes: u64,
    last_used: u64,
    prefetch: bool,
}

/// 按字节上限淘汰的位图 LRU（预取条目优先淘汰）。
pub struct BitmapLru {
    map: HashMap<BitmapKey, CacheEntry>,
    total_bytes: u64,
    clock: u64,
    capacity_bytes: u64,
}

impl BitmapLru {
    pub fn new(capacity_bytes: u64) -> Self {
        Self {
            map: HashMap::new(),
            total_bytes: 0,
            clock: 0,
            capacity_bytes,
        }
    }

    pub fn get(&mut self, key: &BitmapKey) -> Option<RenderedBitmap> {
        self.clock += 1;
        let entry = self.map.get_mut(key)?;
        entry.last_used = self.clock;
        Some(entry.bitmap.clone())
    }

    pub fn contains(&self, key: &BitmapKey) -> bool {
        self.map.contains_key(key)
    }

    /// 插入位图；超出字节上限时淘汰最久未用条目（预取优先）。单张超过上限则不缓存。
    pub fn insert(&mut self, key: BitmapKey, bitmap: RenderedBitmap, prefetch: bool) {
        let bytes = bitmap.bytes.len() as u64;
        if bytes > self.capacity_bytes {
            return;
        }
        if let Some(old) = self.map.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
        }
        while self.total_bytes + bytes > self.capacity_bytes {
            let victim = self
                .map
                .iter()
                .min_by_key(|(_, e)| (u8::from(!e.prefetch), e.last_used))
                .map(|(k, e)| (k.clone(), e.bytes));
            let Some((victim_key, victim_bytes)) = victim else {
                break;
            };
            self.map.remove(&victim_key);
            self.total_bytes = self.total_bytes.saturating_sub(victim_bytes);
        }
        self.clock += 1;
        self.total_bytes += bytes;
        self.map.insert(
            key,
            CacheEntry {
                bitmap,
                bytes,
                last_used: self.clock,
                prefetch,
            },
        );
    }

    pub fn remove_document(&mut self, doc_id: DocId, rev: Rev) {
        let keys: Vec<BitmapKey> = self
            .map
            .keys()
            .filter(|k| k.doc_id == doc_id && k.rev == rev)
            .cloned()
            .collect();
        for key in keys {
            if let Some(old) = self.map.remove(&key) {
                self.total_bytes = self.total_bytes.saturating_sub(old.bytes);
            }
        }
    }

    pub fn clear(&mut self) {
        self.map.clear();
        self.total_bytes = 0;
    }

    pub fn bytes(&self) -> u64 {
        self.total_bytes
    }

    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
}

/// 渲染池统计（并入 T4 的 MemoryStats）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderPoolStats {
    pub bitmap_cache_bytes: u64,
    pub inflight_render_bytes: u64,
    pub queued_jobs: u64,
    pub render_threads: u32,
    pub hayro_session_rebuilds: u64,
}

/// 提交渲染所需的上下文（与 `RenderRequest` 配合）。
#[derive(Clone)]
pub struct RenderJobContext {
    pub tab_id: String,
    pub generation: u64,
    /// 快照字节（Arc 克隆保护在途）。
    pub bytes: Arc<Vec<u8>>,
    /// 文档页尺寸表（长度即页数）。
    pub pages: Arc<Vec<PageSize>>,
    /// 瓦片键 `(col, row, tile)`；非瓦片为 `None`。
    pub tile_key: Option<(u16, u16, u16)>,
}

pub(crate) struct InflightGuard {
    inner: Arc<PoolInner>,
    bytes: u64,
}

impl Drop for InflightGuard {
    fn drop(&mut self) {
        self.inner
            .inflight_bytes
            .fetch_sub(self.bytes, Ordering::SeqCst);
    }
}

pub(crate) struct QueuedJob {
    pub(crate) priority: Priority,
    pub(crate) seq: u64,
    pub(crate) viewport: Arc<ViewportState>,
    pub(crate) token: CancellationToken,
    pub(crate) generation: u64,
    pub(crate) request: RenderRequest,
    pub(crate) key: BitmapKey,
    pub(crate) budget: RenderBudget,
    pub(crate) bytes: Arc<Vec<u8>>,
    pub(crate) pages: Arc<Vec<PageSize>>,
    pub(crate) prefetch_adjacent: u32,
    pub(crate) respond: Option<oneshot::Sender<Result<RenderedBitmap, AppError>>>,
    pub(crate) cancel_flag: Arc<AtomicBool>,
    pub(crate) guard: Option<InflightGuard>,
    pub(crate) epoch: u64,
}

impl QueuedJob {
    pub(crate) fn is_stale(&self, inner: &PoolInner) -> bool {
        self.is_stale_with_token(inner, &self.token)
    }

    fn is_stale_with_token(&self, inner: &PoolInner, token: &CancellationToken) -> bool {
        self.cancel_flag.load(Ordering::SeqCst)
            || token.is_cancelled()
            || self.viewport.generation.load(Ordering::SeqCst) > self.generation
            || inner.epoch_of(self.request.doc_id, self.request.rev) != self.epoch
    }

    /// 发送错误结果并释放预算（消耗自身）。
    pub(crate) fn fail(mut self, err: AppError) {
        if let Some(tx) = self.respond.take() {
            let _ = tx.send(Err(err));
        }
        drop(self.guard.take());
    }

    pub(crate) fn succeed(mut self, bitmap: RenderedBitmap) {
        if let Some(tx) = self.respond.take() {
            let _ = tx.send(Ok(bitmap));
        }
        drop(self.guard.take());
    }
}

impl PartialEq for QueuedJob {
    fn eq(&self, other: &Self) -> bool {
        self.seq == other.seq
    }
}

impl Eq for QueuedJob {}

impl PartialOrd for QueuedJob {
    fn partial_cmp(&self, other: &Self) -> Option<CmpOrdering> {
        Some(self.cmp(other))
    }
}

impl Ord for QueuedJob {
    fn cmp(&self, other: &Self) -> CmpOrdering {
        // BinaryHeap 是大顶堆：priority 更小 / seq 更早的任务排更前。
        other
            .priority
            .cmp(&self.priority)
            .then_with(|| other.seq.cmp(&self.seq))
    }
}

fn estimate_bitmap_bytes(width: u32, height: u32) -> u64 {
    (width as u64)
        .saturating_mul(height as u64)
        .saturating_mul(4)
}

pub(crate) struct PoolInner {
    pub(crate) engine: Arc<dyn PdfEngine>,
    pub(crate) limits: QuireLimits,
    pub(crate) queue: Mutex<BinaryHeap<QueuedJob>>,
    pub(crate) cond: Condvar,
    pub(crate) inflight_bytes: AtomicU64,
    pub(crate) pending_jobs: AtomicU64,
    pub(crate) cache: Mutex<BitmapLru>,
    viewports: Mutex<HashMap<ViewportKey, Arc<ViewportState>>>,
    epochs: Mutex<HashMap<(DocId, Rev), u64>>,
    epoch_counter: AtomicU64,
    pub(crate) session_rebuilds: AtomicU64,
    shutdown: AtomicBool,
    semaphore: Arc<Semaphore>,
    next_seq: AtomicU64,
}

impl PoolInner {
    fn viewport(&self, key: &ViewportKey) -> Arc<ViewportState> {
        let mut map = self.viewports.lock().unwrap_or_else(|e| e.into_inner());
        map.entry(key.clone())
            .or_insert_with(|| Arc::new(ViewportState::new()))
            .clone()
    }

    pub(crate) fn epoch_of(&self, doc_id: DocId, rev: Rev) -> u64 {
        self.epochs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&(doc_id, rev))
            .copied()
            .unwrap_or(0)
    }

    fn bump_epoch(&self, doc_id: DocId, rev: Rev) {
        let next = self.epoch_counter.fetch_add(1, Ordering::SeqCst) + 1;
        self.epochs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert((doc_id, rev), next);
    }

    pub(crate) fn push_job(&self, job: QueuedJob) {
        self.pending_jobs.fetch_add(1, Ordering::SeqCst);
        self.queue
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .push(job);
        self.cond.notify_one();
    }

    fn remove_queued(&self, seq: u64) -> Option<QueuedJob> {
        let mut heap = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        let vec = std::mem::take(&mut *heap).into_vec();
        let mut found = None;
        let mut kept = Vec::with_capacity(vec.len());
        for job in vec {
            if job.seq == seq && found.is_none() {
                found = Some(job);
            } else {
                kept.push(job);
            }
        }
        if found.is_some() {
            self.pending_jobs.fetch_sub(1, Ordering::SeqCst);
        }
        *heap = kept.into_iter().collect();
        found
    }

    /// 取消某视图 generation < min_generation 的排队任务（立即丢弃，不等待 Worker）；
    /// `>= min_generation` 的新代际任务必须保留，避免延迟到达的取消误杀刚发出的请求。
    fn remove_queued_for_viewport(&self, viewport: &Arc<ViewportState>, min_generation: u64) -> Vec<QueuedJob> {
        let mut heap = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        let vec = std::mem::take(&mut *heap).into_vec();
        let mut removed = Vec::new();
        let mut kept = Vec::with_capacity(vec.len());
        for job in vec {
            if Arc::ptr_eq(&job.viewport, viewport) && job.generation < min_generation {
                removed.push(job);
            } else {
                kept.push(job);
            }
        }
        if !removed.is_empty() {
            self.pending_jobs
                .fetch_sub(removed.len() as u64, Ordering::SeqCst);
        }
        *heap = kept.into_iter().collect();
        removed
    }

    /// 取同一文档同一会话 epoch 的下一个可渲染任务（仅当堆顶属于该文档时才取，保证优先级公平）。
    /// 会话令牌已取消时立即结束会话（释放 `Pdf` + `RenderCache`）；任务是否过期按任务自身令牌判断。
    pub(crate) fn next_session_job(
        &self,
        doc_id: DocId,
        rev: Rev,
        epoch: u64,
        session_token: &CancellationToken,
    ) -> Option<QueuedJob> {
        if session_token.is_cancelled() {
            return None;
        }
        let mut heap = self.queue.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            match heap.peek() {
                Some(job)
                    if job.request.doc_id == doc_id
                        && job.request.rev == rev
                        && job.epoch == epoch =>
                {
                    let job = heap.pop().expect("peek 已确认非空");
                    self.pending_jobs.fetch_sub(1, Ordering::SeqCst);
                    if job.is_stale(self) {
                        job.fail(AppError::render_cancelled());
                        continue;
                    }
                    return Some(job);
                }
                _ => return None,
            }
        }
    }
}

/// 可见页完成后把前后邻页以预取优先级入队（不占用协议信号量）。
fn enqueue_prefetch(inner: &Arc<PoolInner>, visible: &QueuedJob) {
    let max_pending = (inner.limits.render_threads as u64).max(1) * 8;
    if inner.pending_jobs.load(Ordering::SeqCst) >= max_pending {
        return;
    }
    if visible.viewport.generation.load(Ordering::SeqCst) > visible.generation {
        return;
    }
    let total = visible.pages.len() as i64;
    let current = visible.request.page as i64;
    let n = visible.prefetch_adjacent as i64;
    for delta in 1..=n {
        for target in [current - delta, current + delta] {
            if target < 0 || target >= total {
                continue;
            }
            let page = target as u32;
            let req = RenderRequest {
                doc_id: visible.request.doc_id,
                rev: visible.request.rev,
                page,
                scale: visible.request.scale,
                rotation: visible.request.rotation,
                clip_rect: None,
                format: visible.request.format,
                generation: visible.generation,
            };
            let Some(page_size) = visible.pages.get(page as usize) else {
                continue;
            };
            let (w, h, eff) = render_target(page_size, &req, &visible.budget);
            let key = BitmapKey {
                doc_id: req.doc_id,
                rev: req.rev,
                page,
                scale_milli: ((eff.max(0.0) as f64) * 1000.0).round() as u32,
                rotation: req.rotation,
                tile: None,
                format: req.format,
                engine: inner.engine.id(),
            };
            if inner
                .cache
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .contains(&key)
            {
                continue;
            }
            if inner.pending_jobs.load(Ordering::SeqCst) >= max_pending {
                return;
            }
            let est = estimate_bitmap_bytes(w, h);
            let prev = inner.inflight_bytes.fetch_add(est, Ordering::SeqCst);
            if prev + est > inner.limits.max_inflight_render_bytes {
                inner.inflight_bytes.fetch_sub(est, Ordering::SeqCst);
                continue;
            }
            let job = QueuedJob {
                priority: Priority::AdjacentPrefetch,
                seq: inner.next_seq.fetch_add(1, Ordering::SeqCst),
                viewport: visible.viewport.clone(),
                token: visible.token.clone(),
                generation: visible.generation,
                request: req,
                key,
                budget: visible.budget,
                bytes: visible.bytes.clone(),
                pages: visible.pages.clone(),
                prefetch_adjacent: 0,
                respond: None,
                cancel_flag: Arc::new(AtomicBool::new(false)),
                guard: Some(InflightGuard {
                    inner: inner.clone(),
                    bytes: est,
                }),
                epoch: visible.epoch,
            };
            inner.push_job(job);
        }
    }
}

/// 有界渲染池（句柄可克隆共享；Drop 时通知 Worker 退出）。
pub struct RenderPool {
    inner: Arc<PoolInner>,
    threads: u32,
}

impl RenderPool {
    pub fn new(engine: Arc<dyn PdfEngine>, limits: QuireLimits) -> Arc<Self> {
        let threads = limits.render_threads.clamp(1, 32) as u32;
        let inner = Arc::new(PoolInner {
            engine,
            queue: Mutex::new(BinaryHeap::new()),
            cond: Condvar::new(),
            inflight_bytes: AtomicU64::new(0),
            pending_jobs: AtomicU64::new(0),
            cache: Mutex::new(BitmapLru::new(limits.max_render_cache_bytes)),
            viewports: Mutex::new(HashMap::new()),
            epochs: Mutex::new(HashMap::new()),
            epoch_counter: AtomicU64::new(0),
            session_rebuilds: AtomicU64::new(0),
            shutdown: AtomicBool::new(false),
            semaphore: Arc::new(Semaphore::new((threads as usize) * 4)),
            next_seq: AtomicU64::new(1),
            limits,
        });
        for i in 0..threads {
            let worker_inner = inner.clone();
            let _ = std::thread::Builder::new()
                .name(format!("quire-render-{i}"))
                .spawn(move || worker_loop(worker_inner));
        }
        Arc::new(Self { inner, threads })
    }

    pub fn limits(&self) -> &QuireLimits {
        &self.inner.limits
    }

    pub fn engine(&self) -> Arc<dyn PdfEngine> {
        self.inner.engine.clone()
    }

    /// 当前 generation（不存在视图时为 0）。
    pub fn current_generation(&self, tab_id: &str, doc_id: DocId) -> u64 {
        let map = self.inner.viewports.lock().unwrap_or_else(|e| e.into_inner());
        map.get(&ViewportKey::new(tab_id, doc_id))
            .map(|v| v.generation.load(Ordering::SeqCst))
            .unwrap_or(0)
    }

    /// 提升最小有效 generation 到 `max(current, generation)`，只取消 `generation` 严格更小的任务。
    /// 不取消共享 token：帧边界与出队处的 `viewport.generation > job.generation` 已能精确淘汰旧代际；
    /// 若一刀切取消共享 token 并清空全部队列，会把前端刚发出的 `gen == N` 新请求一并杀掉（409 后永久转圈）。
    pub fn cancel_generation(&self, tab_id: &str, doc_id: DocId, generation: u64) {
        let vp = self.inner.viewport(&ViewportKey::new(tab_id, doc_id));
        let cur = vp.generation.load(Ordering::SeqCst);
        if generation > cur {
            vp.generation.store(generation, Ordering::SeqCst);
        }
        let min_valid = vp.generation.load(Ordering::SeqCst);
        for job in self.inner.remove_queued_for_viewport(&vp, min_valid) {
            job.fail(AppError::render_cancelled());
        }
        self.inner.cond.notify_all();
    }

    /// 文档快照释放：使该 (docId, rev) 的位图缓存与排队/在途会话失效。
    pub fn remove_document(&self, doc_id: DocId, rev: Rev) {
        self.inner.bump_epoch(doc_id, rev);
        self.inner
            .cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove_document(doc_id, rev);
    }

    pub fn stats(&self) -> RenderPoolStats {
        let cache_bytes = self
            .inner
            .cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .bytes();
        RenderPoolStats {
            bitmap_cache_bytes: cache_bytes,
            inflight_render_bytes: self.inner.inflight_bytes.load(Ordering::SeqCst),
            queued_jobs: self.inner.pending_jobs.load(Ordering::SeqCst),
            render_threads: self.threads,
            hayro_session_rebuilds: self.inner.session_rebuilds.load(Ordering::SeqCst),
        }
    }

    /// 提交渲染任务：命中缓存直接返回；否则按优先级排队，受在途字节预算与信号量约束。
    /// 取消、generation 过期返回 `RENDER_CANCELLED`；超时返回 `RENDER_TIMEOUT`。
    pub async fn render(
        &self,
        ctx: RenderJobContext,
        req: RenderRequest,
        priority: Priority,
    ) -> Result<RenderedBitmap, AppError> {
        validate_scale(req.scale)?;
        let page_size = ctx
            .pages
            .get(req.page as usize)
            .copied()
            .ok_or_else(|| AppError::invalid_argument(format!("页码超出范围：{}", req.page)))?;
        if clamped_clip(&page_size, req.rotation, req.clip_rect).is_none() {
            return Err(AppError::invalid_argument("clipRect 超出页面范围"));
        }
        let budget = RenderBudget::from_limits(&self.inner.limits);
        let (out_w, out_h, eff) = render_target(&page_size, &req, &budget);
        let viewport = self
            .inner
            .viewport(&ViewportKey::new(ctx.tab_id.clone(), req.doc_id));
        if viewport.generation.load(Ordering::SeqCst) > ctx.generation {
            return Err(AppError::render_cancelled());
        }
        let token = viewport.token();
        let key = BitmapKey {
            doc_id: req.doc_id,
            rev: req.rev,
            page: req.page,
            scale_milli: ((eff.max(0.0) as f64) * 1000.0).round() as u32,
            rotation: req.rotation,
            tile: ctx.tile_key,
            format: req.format,
            engine: self.inner.engine.id(),
        };
        if let Some(hit) = self
            .inner
            .cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&key)
        {
            return Ok(hit);
        }

        let est = estimate_bitmap_bytes(out_w, out_h);
        let prev = self.inner.inflight_bytes.fetch_add(est, Ordering::SeqCst);
        if prev + est > self.inner.limits.max_inflight_render_bytes {
            self.inner
                .inflight_bytes
                .fetch_sub(est, Ordering::SeqCst);
            return Err(AppError::budget_exceeded(
                prev + est,
                self.inner.limits.max_inflight_render_bytes,
            ));
        }
        let guard = InflightGuard {
            inner: self.inner.clone(),
            bytes: est,
        };

        // 协议请求受信号量约束（在途 + 排队 ≤ threads × 4）；预取不占信号量。
        let permit = if priority == Priority::AdjacentPrefetch {
            None
        } else {
            match self.inner.semaphore.clone().acquire_owned().await {
                Ok(p) => Some(p),
                Err(_) => {
                    drop(guard);
                    return Err(AppError::render_cancelled());
                }
            }
        };
        if viewport.generation.load(Ordering::SeqCst) > ctx.generation || token.is_cancelled() {
            drop(guard);
            drop(permit);
            return Err(AppError::render_cancelled());
        }

        let seq = self.inner.next_seq.fetch_add(1, Ordering::SeqCst);
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let (tx, rx) = oneshot::channel();
        let job = QueuedJob {
            priority,
            seq,
            viewport,
            token,
            generation: ctx.generation,
            request: req.clone(),
            key,
            budget,
            bytes: ctx.bytes,
            pages: ctx.pages,
            prefetch_adjacent: self.inner.limits.prefetch_adjacent_pages,
            respond: Some(tx),
            cancel_flag: cancel_flag.clone(),
            guard: Some(guard),
            epoch: self.inner.epoch_of(req.doc_id, req.rev),
        };
        self.inner.push_job(job);
        let _permit = permit;

        let timeout_ms = self.inner.limits.render_timeout_ms.max(1);
        match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err(AppError::render_cancelled()),
            Err(_) => {
                cancel_flag.store(true, Ordering::SeqCst);
                if let Some(job) = self.inner.remove_queued(seq) {
                    job.fail(AppError::render_timeout(timeout_ms));
                }
                Err(AppError::render_timeout(timeout_ms))
            }
        }
    }

    /// 当前位图缓存字节数。
    pub fn cache_bytes(&self) -> u64 {
        self.inner
            .cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .bytes()
    }

    pub fn shutdown(&self) {
        self.inner.shutdown.store(true, Ordering::SeqCst);
        self.inner.cond.notify_all();
    }
}

impl Drop for RenderPool {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn worker_loop(inner: Arc<PoolInner>) {
    loop {
        let job = {
            let mut heap = inner.queue.lock().unwrap_or_else(|e| e.into_inner());
            loop {
                if inner.shutdown.load(Ordering::SeqCst) {
                    return;
                }
                if let Some(job) = heap.pop() {
                    inner.pending_jobs.fetch_sub(1, Ordering::SeqCst);
                    break job;
                }
                heap = inner.cond.wait(heap).unwrap_or_else(|e| e.into_inner());
            }
        };
        if job.is_stale(&inner) {
            job.fail(AppError::render_cancelled());
            continue;
        }
        crate::pure_rust::run_session(&inner, job);
    }
}

/// 供 `pure_rust::run_session` 使用：可见页成功后触发邻页预取。
pub(crate) fn prefetch_after_visible(inner: &Arc<PoolInner>, job: &QueuedJob) {
    enqueue_prefetch(inner, job);
}

/// 供 T4/测试估算单页位图字节（按当前预算的有效缩放下 raw RGBA 大小）。
pub fn estimate_request_bytes(
    page: &PageSize,
    req: &RenderRequest,
    limits: &QuireLimits,
) -> u64 {
    let budget = RenderBudget::from_limits(limits);
    let (w, h, _) = render_target(page, req, &budget);
    estimate_bitmap_bytes(w, h)
}
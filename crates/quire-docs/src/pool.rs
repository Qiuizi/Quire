//! M1 引用计数快照池：同路径复用、blake3 版本判定、按字节 LRU 淘汰。
//!
//! 内部状态全部用安全同步原语表达：池级 `Mutex<Inner>` 保护表结构，快照的
//! `refs` 用 `AtomicUsize`、`last_access` 用 `Mutex<Instant>`，不使用任何 unsafe。

use std::any::Any;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use quire_core::{AppError, DocId, DocumentKind, QuireLimits, Rev};

/// 快照复用判定键。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SnapshotKey {
    pub canonical_path: PathBuf,
    pub size: u64,
    pub mtime_ns: i128,
    pub blake3: [u8; 32],
}

/// 一份不可变文档快照。
pub struct Snapshot {
    pub doc_id: DocId,
    pub rev: Rev,
    pub key: SnapshotKey,
    pub kind: DocumentKind,
    pub name: String,
    pub bytes: Arc<[u8]>,
    /// 打开它的标签页数量。
    pub refs: AtomicUsize,
    /// 最近一次打开/访问时间（LRU）。
    pub last_access: Mutex<Instant>,
    /// 惰性缓存的 PDF 句柄（类型擦除，避免 quire-docs 反向依赖具体引擎）。
    pub pdf: Mutex<Option<Arc<dyn Any + Send + Sync>>>,
}

impl Snapshot {
    pub fn size_bytes(&self) -> u64 {
        self.bytes.len() as u64
    }

    pub fn ref_count(&self) -> usize {
        self.refs.load(Ordering::SeqCst)
    }

    pub fn touch(&self) {
        *self.last_access.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
    }

    pub fn last_access_at(&self) -> Instant {
        *self.last_access.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 读取惰性缓存的 PDF 句柄（若已缓存）。
    pub fn pdf_handle<T: Any + Send + Sync>(&self) -> Option<Arc<T>> {
        let guard = self.pdf.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .as_ref()
            .and_then(|any| any.clone().downcast::<T>().ok())
    }

    /// 写入惰性缓存的 PDF 句柄。
    pub fn set_pdf_handle<T: Any + Send + Sync>(&self, handle: Arc<T>) {
        let mut guard = self.pdf.lock().unwrap_or_else(|e| e.into_inner());
        *guard = Some(handle);
    }
}

impl std::fmt::Debug for Snapshot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Snapshot")
            .field("doc_id", &self.doc_id)
            .field("rev", &self.rev)
            .field("kind", &self.kind)
            .field("bytes_len", &self.bytes.len())
            .field("refs", &self.ref_count())
            .finish()
    }
}

/// 打开快照的结果。
#[derive(Debug, Clone)]
pub struct OpenedSnapshot {
    pub doc_id: DocId,
    pub rev: Rev,
    pub kind: DocumentKind,
    pub name: String,
    pub size_bytes: u64,
    /// 在途保护：持有一份字节 Arc，即使快照之后被淘汰也能读到原字节。
    pub bytes: Arc<[u8]>,
    /// 是否复用了已有快照（refs 从 1 增加到 2...）。
    pub reused: bool,
}

impl OpenedSnapshot {
    pub fn handle(&self) -> SnapshotHandle {
        SnapshotHandle {
            doc_id: self.doc_id,
            rev: self.rev,
            bytes: self.bytes.clone(),
        }
    }
}

/// 渲染 / 读取任务持有的在途句柄（Arc 克隆，保证字节晚于任务释放）。
#[derive(Debug, Clone)]
pub struct SnapshotHandle {
    pub doc_id: DocId,
    pub rev: Rev,
    pub bytes: Arc<[u8]>,
}

/// 快照池统计（并入 T4 的 MemoryStats）。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotStats {
    pub snapshot_bytes: u64,
    pub snapshot_pinned_bytes: u64,
    pub snapshot_count: usize,
    pub pinned_count: usize,
}

struct Inner {
    next_doc_id: u64,
    snapshots: HashMap<(DocId, Rev), Arc<Snapshot>>,
    /// 每个规范路径当前指向的 (docId, rev)。
    current_by_path: HashMap<PathBuf, (DocId, Rev)>,
    max_rev_by_doc: HashMap<DocId, Rev>,
    total_bytes: u64,
}

/// 线程安全的引用计数快照池。
pub struct DocSnapshotStore {
    inner: Mutex<Inner>,
    limits: QuireLimits,
    reads: AtomicU64,
}

impl DocSnapshotStore {
    pub fn new(limits: QuireLimits) -> Self {
        Self {
            inner: Mutex::new(Inner {
                next_doc_id: 1,
                snapshots: HashMap::new(),
                current_by_path: HashMap::new(),
                max_rev_by_doc: HashMap::new(),
                total_bytes: 0,
            }),
            limits,
            reads: AtomicU64::new(0),
        }
    }

    pub fn limits(&self) -> &QuireLimits {
        &self.limits
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 实际读取文件内容的次数（用于验证超限文件在读取前就被拒绝）。
    pub fn read_count(&self) -> u64 {
        self.reads.load(Ordering::SeqCst)
    }

    /// 打开一份文件：先查大小，再读取一次并计算 blake3；同路径同内容复用，内容变化递增 rev。
    /// 打开成功使 `refs += 1`。
    pub fn open(&self, path: &Path) -> Result<OpenedSnapshot, AppError> {
        let meta = std::fs::metadata(path).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => AppError::io(format!(
                "找不到这个文件，可能已被移动或删除：{}",
                path.display()
            )),
            _ => AppError::io(format!("读取文件信息失败：{e}")),
        })?;
        if !meta.is_file() {
            return Err(AppError::io(format!("这不是一个文件：{}", path.display())));
        }
        let declared_size = meta.len();
        if declared_size > self.limits.max_file_bytes {
            return Err(AppError::file_too_large(
                declared_size,
                self.limits.max_file_bytes,
            ));
        }
        let canonical_path = std::fs::canonicalize(path)
            .map_err(|e| AppError::io(format!("无法解析文件路径：{e}")))?;
        let mtime_ns = system_time_ns(meta.modified().ok());

        // 文件 IO 与哈希在锁外完成。
        self.reads.fetch_add(1, Ordering::SeqCst);
        let bytes: Vec<u8> =
            std::fs::read(path).map_err(|e| AppError::io(format!("读取文件失败：{e}")))?;
        let size = bytes.len() as u64;
        if size > self.limits.max_file_bytes {
            return Err(AppError::file_too_large(size, self.limits.max_file_bytes));
        }
        let bytes: Arc<[u8]> = Arc::from(bytes.into_boxed_slice());
        let key = SnapshotKey {
            canonical_path: canonical_path.clone(),
            size,
            mtime_ns,
            blake3: *blake3::hash(&bytes).as_bytes(),
        };

        let kind = DocumentKind::from_path(&canonical_path);
        let name = canonical_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();

        let mut inner = self.lock();

        // 1) 复用：同路径当前版本，大小 / mtime / blake3 全部相同。
        if let Some(&(doc_id, rev)) = inner.current_by_path.get(&canonical_path) {
            if let Some(existing) = inner.snapshots.get(&(doc_id, rev)).cloned() {
                if existing.key == key {
                    let next_refs = existing.refs.fetch_add(1, Ordering::SeqCst) + 1;
                    existing.touch();
                    let _ = next_refs;
                    let out = OpenedSnapshot {
                        doc_id,
                        rev,
                        kind: existing.kind,
                        name: existing.name.clone(),
                        size_bytes: existing.size_bytes(),
                        bytes: existing.bytes.clone(),
                        reused: true,
                    };
                    inner.evict_to_budget(&self.limits);
                    return Ok(out);
                }
            }
        }

        // 2) 新快照：同路径内容变化 -> 同一 docId 递增 rev；新路径 -> 新 docId。
        let (doc_id, rev) = match inner.current_by_path.get(&canonical_path).copied() {
            Some((doc_id, old_rev)) => {
                let last = inner
                    .max_rev_by_doc
                    .get(&doc_id)
                    .copied()
                    .unwrap_or(old_rev)
                    .max(old_rev);
                (doc_id, Rev(last.0.saturating_add(1)))
            }
            None => {
                let id = DocId(inner.next_doc_id);
                inner.next_doc_id = inner.next_doc_id.wrapping_add(1).max(1);
                (id, Rev(1))
            }
        };

        let snapshot = Arc::new(Snapshot {
            doc_id,
            rev,
            key,
            kind,
            name: name.clone(),
            bytes: bytes.clone(),
            refs: AtomicUsize::new(1),
            last_access: Mutex::new(Instant::now()),
            pdf: Mutex::new(None),
        });

        inner.total_bytes += size;
        inner.snapshots.insert((doc_id, rev), snapshot);
        inner.current_by_path.insert(canonical_path, (doc_id, rev));
        inner.max_rev_by_doc.insert(doc_id, rev);

        // 3) 预算检查：先淘汰 refs == 0 的 LRU；仍超预算则回滚新快照并报 BUDGET_EXCEEDED。
        inner.evict_to_budget(&self.limits);
        if inner.total_bytes > self.limits.max_snapshot_pool_bytes {
            // 回滚新快照前先统计「包括本次请求在内」的钉住字节，便于前端说明原因。
            let pinned = inner.pinned_bytes();
            inner.remove_snapshot(doc_id, rev);
            return Err(AppError::budget_exceeded(
                pinned,
                self.limits.max_snapshot_pool_bytes,
            ));
        }

        Ok(OpenedSnapshot {
            doc_id,
            rev,
            kind,
            name,
            size_bytes: size,
            bytes,
            reused: false,
        })
    }

    /// 取在途句柄（不增加 refs，只克隆字节 Arc 并刷新 LRU 时间）。
    pub fn acquire(&self, doc_id: DocId, rev: Rev) -> Result<SnapshotHandle, AppError> {
        let inner = self.lock();
        let Some(snapshot) = inner.snapshots.get(&(doc_id, rev)).cloned() else {
            return Err(AppError::snapshot_gone(doc_id.0, rev.0));
        };
        snapshot.touch();
        Ok(SnapshotHandle {
            doc_id,
            rev,
            bytes: snapshot.bytes.clone(),
        })
    }

    /// 释放一个标签引用：refs -= 1，最低到 0；不存在的快照返回 SNAPSHOT_GONE。
    pub fn release(&self, doc_id: DocId, rev: Rev) -> Result<(), AppError> {
        let inner = self.lock();
        let Some(snapshot) = inner.snapshots.get(&(doc_id, rev)).cloned() else {
            return Err(AppError::snapshot_gone(doc_id.0, rev.0));
        };
        // 原子地「若 > 0 则减 1」，避免下溢。
        let _ = snapshot
            .refs
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |r| r.checked_sub(1));
        snapshot.touch();
        Ok(())
    }

    pub fn refs(&self, doc_id: DocId, rev: Rev) -> Option<usize> {
        let inner = self.lock();
        inner
            .snapshots
            .get(&(doc_id, rev))
            .map(|s| s.ref_count())
    }

    pub fn kind(&self, doc_id: DocId, rev: Rev) -> Option<DocumentKind> {
        let inner = self.lock();
        inner.snapshots.get(&(doc_id, rev)).map(|s| s.kind)
    }

    pub fn name(&self, doc_id: DocId, rev: Rev) -> Option<String> {
        let inner = self.lock();
        inner.snapshots.get(&(doc_id, rev)).map(|s| s.name.clone())
    }

    pub fn snapshot(&self, doc_id: DocId, rev: Rev) -> Option<Arc<Snapshot>> {
        self.lock().snapshots.get(&(doc_id, rev)).cloned()
    }

    pub fn stats(&self) -> SnapshotStats {
        let inner = self.lock();
        let pinned: Vec<_> = inner
            .snapshots
            .values()
            .filter(|s| s.ref_count() > 0)
            .collect();
        SnapshotStats {
            snapshot_bytes: inner.total_bytes,
            snapshot_pinned_bytes: pinned.iter().map(|s| s.size_bytes()).sum(),
            snapshot_count: inner.snapshots.len(),
            pinned_count: pinned.len(),
        }
    }

    pub fn len(&self) -> usize {
        self.lock().snapshots.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl Default for DocSnapshotStore {
    fn default() -> Self {
        Self::new(QuireLimits::default())
    }
}

fn system_time_ns(time: Option<SystemTime>) -> i128 {
    match time {
        Some(t) => match t.duration_since(UNIX_EPOCH) {
            Ok(d) => d.as_nanos() as i128,
            Err(e) => -(e.duration().as_nanos() as i128),
        },
        None => 0,
    }
}

impl Inner {
    fn remove_snapshot(&mut self, doc_id: DocId, rev: Rev) {
        if let Some(snap) = self.snapshots.remove(&(doc_id, rev)) {
            self.total_bytes = self.total_bytes.saturating_sub(snap.size_bytes());
            let stale_paths: Vec<PathBuf> = self
                .current_by_path
                .iter()
                .filter(|(_, v)| **v == (doc_id, rev))
                .map(|(k, _)| k.clone())
                .collect();
            for p in stale_paths {
                self.current_by_path.remove(&p);
            }
        }
    }

    fn pinned_bytes(&self) -> u64 {
        self.snapshots
            .values()
            .filter(|s| s.ref_count() > 0)
            .map(|s| s.size_bytes())
            .sum()
    }

    /// 淘汰 refs == 0 的快照（按 last_access 最旧优先），直到总量不超过预算。
    /// 返回是否发生淘汰。
    fn evict_to_budget(&mut self, limits: &QuireLimits) -> bool {
        let mut evicted_any = false;
        while self.total_bytes > limits.max_snapshot_pool_bytes {
            let victim = self
                .snapshots
                .values()
                .filter(|s| s.ref_count() == 0)
                .min_by_key(|s| s.last_access_at())
                .map(|s| (s.doc_id, s.rev));
            let Some((doc_id, rev)) = victim else {
                break;
            };
            self.remove_snapshot(doc_id, rev);
            evicted_any = true;
        }
        evicted_any
    }
}
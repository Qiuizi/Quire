//! 文档快照存储（Q03）。
//!
//! **每次显式打开**（点击最近记录、文件选择器、启动参数、二启转发、拖放）都会重新读盘并建立
//! 一份不可变快照：字节、大小、页数、页面尺寸、解析好的 PDF 文档全部属于同一个版本。
//! 后续的渲染、读取文本、取字节只认快照 id，不再按路径去猜「是不是同一份文件」。
//!
//! 这样即使同一路径在两次打开之间被替换成新版（甚至大小相同、页数相同、mtime 相同），
//! 新打开的也是新快照；旧标签页继续读旧快照，晚到的旧请求也不会写到新版本上。

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use quire_core::{DocumentInfo, DocumentKind};
use quire_pdf::PdfDoc;
use serde::{Deserialize, Serialize};

pub mod pool;
pub use pool::{
    DocSnapshotStore, OpenedSnapshot, SnapshotHandle, SnapshotKey, SnapshotStats,
};

/// 同时保留的快照上限（超过后淘汰最早打开且未被释放的快照）。
pub const DEFAULT_CAPACITY: usize = 12;

/// 页面显示尺寸（pt，已按旋转调整）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PageSize {
    pub width: f32,
    pub height: f32,
}

/// `open_document` 返回给前端的结构：DocumentInfo + 快照 id + 页面尺寸。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedDocument {
    #[serde(flatten)]
    pub info: DocumentInfo,
    pub doc_id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page_sizes: Option<Vec<PageSize>>,
}

/// 打开文档时的错误（消息可直接展示给用户）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OpenError {
    NotFound(String),
    NotAFile(String),
    Io(String),
    Pdf(String),
}

impl fmt::Display for OpenError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            OpenError::NotFound(p) => write!(f, "找不到这个文件，可能已被移动或删除：{p}"),
            OpenError::NotAFile(p) => write!(f, "这不是一个文件：{p}"),
            OpenError::Io(msg) => write!(f, "读取失败：{msg}"),
            OpenError::Pdf(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for OpenError {}

/// 一份不可变的文档快照。
pub struct Snapshot {
  pub id: u64,
  pub info: DocumentInfo,
  /// 打开那一刻读到的完整字节；同一快照的所有读取都只用它。
  pub bytes: Arc<Vec<u8>>,
  /// PDF 专用：已解析好的文档（共享上面的 `bytes`，不复制）。
  pub pdf: Option<PdfDoc>,
  /// PDF 专用：每页尺寸（pt）。
  pub page_sizes: Option<Vec<PageSize>>,
}

impl fmt::Debug for Snapshot {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Snapshot")
            .field("id", &self.id)
            .field("info", &self.info)
            .field("bytes_len", &self.bytes.len())
            .field("has_pdf", &self.pdf.is_some())
            .finish()
    }
}

impl Snapshot {
    pub fn kind(&self) -> DocumentKind {
        self.info.kind
    }

    pub fn opened(&self) -> OpenedDocument {
        OpenedDocument {
            info: self.info.clone(),
            doc_id: self.id,
            page_sizes: self.page_sizes.clone(),
        }
    }

    /// 把快照里的字节按 UTF-8 有损解码成文本（仅用于不适合走编码识别的调用方；文本阅读走 quire-md）。
    pub fn text_lossy(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }
}

struct Inner {
    next_id: u64,
    order: VecDeque<u64>,
    map: HashMap<u64, Arc<Snapshot>>,
    capacity: usize,
}

/// 线程安全的快照仓库。
pub struct DocumentStore {
    inner: Mutex<Inner>,
    fallback_counter: AtomicU64,
}

impl Default for DocumentStore {
    fn default() -> Self {
        Self::new()
    }
}

impl DocumentStore {
    pub fn new() -> Self {
        Self::with_capacity(DEFAULT_CAPACITY)
    }

    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            inner: Mutex::new(Inner {
                next_id: 1,
                order: VecDeque::new(),
                map: HashMap::new(),
                capacity: capacity.max(1),
            }),
            fallback_counter: AtomicU64::new(1),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// 显式打开一份文件：重新读盘，建立全新快照。
    pub fn open_path(&self, path: impl AsRef<Path>) -> Result<Arc<Snapshot>, OpenError> {
        let path = path.as_ref();
        let meta = match std::fs::metadata(path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                return Err(OpenError::NotFound(path.display().to_string()));
            }
            Err(e) => return Err(OpenError::Io(e.to_string())),
        };
        if !meta.is_file() {
            return Err(OpenError::NotAFile(path.display().to_string()));
        }
        let bytes = std::fs::read(path).map_err(|e| OpenError::Io(e.to_string()))?;
        self.open_bytes(path, bytes)
    }

    /// 用已经读入的字节建立快照（测试与浏览器模式也可复用）。
    ///
    /// 大小取 `bytes.len()` 而不是另读一次 metadata，保证大小、页数、位图来自同一份字节。
    pub fn open_bytes(&self, path: &Path, bytes: Vec<u8>) -> Result<Arc<Snapshot>, OpenError> {
        let kind = DocumentKind::from_path(path);
        let bytes: Arc<Vec<u8>> = Arc::new(bytes);
        let size = bytes.len() as u64;

        let (pdf, page_sizes, pages) = if kind == DocumentKind::Pdf {
            let doc = PdfDoc::open(bytes.clone()).map_err(|e| OpenError::Pdf(e.to_string()))?;
            let sizes: Vec<PageSize> = doc
                .page_sizes()
                .into_iter()
                .map(|(width, height)| PageSize { width, height })
                .collect();
            let count = doc.page_count();
            (Some(doc), Some(sizes), Some(count))
        } else {
            (None, None, None)
        };

        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default();

        let fingerprint = Some(fnv1a_hex(&bytes));

        let info = DocumentInfo {
            path: path.display().to_string(),
            name,
            kind,
            size,
            pages,
            fingerprint,
        };

        let mut inner = self.lock();
        let id = next_id(&mut inner, &self.fallback_counter);
        let snapshot = Arc::new(Snapshot {
            id,
            info,
            bytes,
            pdf,
            page_sizes,
        });
        inner.map.insert(id, snapshot.clone());
        inner.order.push_back(id);

        // 淘汰最早打开的快照，直到不超过容量。
        while inner.map.len() > inner.capacity {
            let Some(oldest) = inner.order.pop_front() else {
                break;
            };
            inner.map.remove(&oldest);
        }
        Ok(snapshot)
    }

    /// 按快照 id 取回文档。
    pub fn get(&self, id: u64) -> Option<Arc<Snapshot>> {
        self.lock().map.get(&id).cloned()
    }

    /// 关闭标签页时释放快照；返回是否确实存在并已移除。
    pub fn release(&self, id: u64) -> bool {
        let mut inner = self.lock();
        let removed = inner.map.remove(&id).is_some();
        if removed {
            inner.order.retain(|x| *x != id);
        }
        removed
    }

    pub fn len(&self) -> usize {
        self.lock().map.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// 当前保留的快照 id（从旧到新）。
    pub fn ids(&self) -> Vec<u64> {
        self.lock().order.iter().copied().collect()
    }
}

/// FNV-1a 64 位哈希，输出 16 位小写 hex；纯本地、不依赖外部库。
fn fnv1a_hex(bytes: &[u8]) -> String {
    const BASIS: u64 = 14695981039346656037;
    const PRIME: u64 = 1099511628211;
    let mut hash = BASIS;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(PRIME);
    }
    format!("{hash:016x}")
}

fn next_id(inner: &mut Inner, fallback: &AtomicU64) -> u64 {    let id = inner.next_id;
    inner.next_id = inner.next_id.wrapping_add(1);
    // 正常路径用 inner.next_id（从 1 开始严格递增）；fallback 仅作为溢出兜底哨兵。
    if id == 0 { fallback.fetch_add(1, Ordering::Relaxed) } else { id }
}

/// 快照失效（被淘汰或从未存在）时的统一错误文案。
pub fn missing_snapshot(id: u64) -> String {
    format!("文档快照已失效（#{id}），请重新打开这个文件")
}
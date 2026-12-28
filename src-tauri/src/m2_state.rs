//! M2 后端共享状态：app_data_dir 下的真相库 / 索引库 / 后台索引队列 / 搜索取消注册表。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use quire_core::AppError;
use quire_store::index_db::IndexDb;
use quire_store::index_queue::IndexQueue;
use quire_store::LibraryDb;

use crate::state::AppCtx;

/// 正在进行的 library_search 取消标志（requestId → AtomicBool）。
#[derive(Default)]
pub struct CancelRegistry {
    flags: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl CancelRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn register(&self, request_id: &str) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        self.flags
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(request_id.to_string(), flag.clone());
        flag
    }

    /// 置位对应请求的取消标志；找不到返回 false。
    pub fn cancel(&self, request_id: &str) -> bool {
        let guard = self.flags.lock().unwrap_or_else(|e| e.into_inner());
        match guard.get(request_id) {
            Some(flag) => {
                flag.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        }
    }

    pub fn remove(&self, request_id: &str) {
        self.flags
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(request_id);
    }
}

/// M2 后端上下文（由 Tauri 管理；单元测试可直接构造）。
pub struct M2Backend {
    pub app_data_dir: PathBuf,
    pub library: Arc<LibraryDb>,
    pub index: Arc<IndexDb>,
    pub queue: Arc<IndexQueue>,
    pub cancels: Arc<CancelRegistry>,
}

impl M2Backend {
    /// 只打开数据库（不启动后台索引线程；单测用）。
    pub fn open(app_data_dir: impl AsRef<Path>) -> Result<Self, AppError> {
        let app_data_dir = app_data_dir.as_ref().to_path_buf();
        std::fs::create_dir_all(&app_data_dir)
            .map_err(|e| AppError::io(format!("无法创建应用数据目录：{e}")))?;
        let db_path = app_data_dir.join("quire-library.sqlite");
        let library = LibraryDb::open(&db_path)?;
        let index = IndexDb::open(app_data_dir.join("quire-index.sqlite"))?;
        Ok(Self {
            app_data_dir,
            library: Arc::new(library),
            index: Arc::new(index),
            queue: IndexQueue::new(),
            cancels: Arc::new(CancelRegistry::new()),
        })
    }

    /// 打开数据库并启动并发 1 的索引队列，同时把所有待索引文档排入队列。
    pub fn open_with_ctx(app_data_dir: impl AsRef<Path>, ctx: AppCtx) -> Result<Self, AppError> {
        let backend = Self::open(app_data_dir)?;
        let worker =
            crate::m2_index::make_worker(ctx, backend.library.clone(), backend.index.clone());
        backend.queue.start(worker);
        crate::m2_index::enqueue_all_pending(&backend.queue, &backend.library, &backend.index, None);
        Ok(backend)
    }

    pub fn drafts_dir(&self) -> PathBuf {
        self.app_data_dir.join("drafts")
    }

    pub fn backups_dir(&self) -> PathBuf {
        self.app_data_dir.join("backups")
    }
}

/// Tauri 管理的 M2 状态：启动时初始化失败也不让应用崩溃，命令返回 DB_ERROR。
pub struct M2State(pub Result<Arc<M2Backend>, String>);

impl M2State {
    pub fn backend(&self) -> Result<Arc<M2Backend>, AppError> {
        match &self.0 {
            Ok(b) => Ok(b.clone()),
            Err(msg) => Err(AppError::db_error(format!("本地数据库不可用：{msg}"))),
        }
    }
}
//! M2 后端共享状态：app_data_dir 下的真相库 / 草稿 / 备份 / 索引库。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use quire_core::AppError;
use quire_store::LibraryDb;

/// M2 后端上下文（由 Tauri 管理；单元测试可直接构造）。
pub struct M2Backend {
    pub app_data_dir: PathBuf,
    pub library: Arc<LibraryDb>,
}

impl M2Backend {
    pub fn open(app_data_dir: impl AsRef<Path>) -> Result<Self, AppError> {
        let app_data_dir = app_data_dir.as_ref().to_path_buf();
        std::fs::create_dir_all(&app_data_dir)
            .map_err(|e| AppError::io(format!("无法创建应用数据目录：{e}")))?;
        let db_path = app_data_dir.join("quire-library.sqlite");
        let library = LibraryDb::open(&db_path)?;
        Ok(Self {
            app_data_dir,
            library: Arc::new(library),
        })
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
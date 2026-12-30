//! Quire M2 本地存储底座：SQLite 真相库（批注 / 书签 / 进度 / 文档身份）、
//! 跨格式锚点与重新锚定、原子写文件、Markdown 摘录导出；以及 T2 的 FTS5 全文索引。

pub mod anchor;
pub mod annotations;
pub mod atomic_file;
pub mod bookmarks;
pub mod cjk_terms;
pub mod code_doc;
pub mod csv_doc;
pub mod db;
pub mod edit_text;
pub mod export_markdown;
pub mod identity;
pub mod index_db;
pub mod index_queue;
pub mod m3_lease;
pub mod m3_library;
pub mod progress;
pub mod query_router;
pub mod reanchor;
pub mod search;
pub mod text_source;

pub use anchor::Anchor;
pub use annotations::{Annotation, AnnotationInput};
pub use bookmarks::{Bookmark, BookmarkInput};
pub use db::LibraryDb;
pub use progress::ReadingProgress;

/// ISO-8601 UTC 时间戳（毫秒精度），如 `2026-12-28T05:40:00.123Z`。
pub fn now_iso_utc() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// 把文件系统时间转成与 `now_iso_utc` 同格式的 ISO-8601 UTC 字符串。
pub fn iso_utc_from_system_time(time: std::time::SystemTime) -> String {
    let dt: chrono::DateTime<chrono::Utc> = time.into();
    dt.format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// 本地时间 `YYYY-MM-DD HH:MM`（用于摘录导出的「导出时间」）。
pub fn local_export_time() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M").to_string()
}

/// 文件内容指纹：blake3 十六进制小写。
pub fn fingerprint_hex(bytes: &[u8]) -> String {
    blake3::hash(bytes).to_hex().to_string()
}

/// 新建一个简单的 ID（32 位小写 hex）。
pub fn new_id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}
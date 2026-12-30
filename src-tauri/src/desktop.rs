//! M3-T6：桌面系统集成纯逻辑——命令行文件路径解析、冷启动/二次实例待打开队列、打印能力。

use std::collections::VecDeque;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFileRequest {
    pub request_id: String,
    pub path: String,
    pub source: String,
    pub received_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenFilesPayload {
    pub requests: Vec<OpenFileRequest>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingOpenTakeResult {
    pub requests: Vec<OpenFileRequest>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintCapabilities {
    pub webview_print: bool,
    pub native_pdf_export: bool,
    pub platform: String,
}

fn normalize_lexical(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    if out.as_os_str().is_empty() {
        PathBuf::from(".")
    } else {
        out
    }
}

/// 从 argv 提取真实存在的待打开文件：跳过 argv[0] 与 `-` 开头选项，相对路径按 `cwd` 解析并规范化去重。
pub fn extract_open_file_paths(argv: &[String], cwd: &Path) -> Vec<PathBuf> {
    let base = if cwd.is_absolute() {
        cwd.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|d| d.join(cwd))
            .unwrap_or_else(|_| cwd.to_path_buf())
    };
    let mut out: Vec<PathBuf> = Vec::new();
    let mut seen: Vec<PathBuf> = Vec::new();
    for arg in argv.iter().skip(1) {
        if arg.starts_with('-') {
            continue;
        }
        if arg.trim().is_empty() {
            continue;
        }
        let raw = Path::new(arg);
        let joined = if raw.is_absolute() {
            raw.to_path_buf()
        } else {
            base.join(raw)
        };
        let normalized = normalize_lexical(&joined);
        let Ok(meta) = std::fs::metadata(&normalized) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let key = std::fs::canonicalize(&normalized).unwrap_or_else(|_| normalized.clone());
        if seen.iter().any(|s| *s == key) {
            continue;
        }
        seen.push(key);
        out.push(normalized);
    }
    out
}

struct QueueInner {
    requests: VecDeque<OpenFileRequest>,
    frontend_ready: bool,
    recent_emitted: VecDeque<String>,
    last_request_id: Option<String>,
}

/// 进程内待打开队列：冷启动先入队；二次实例在前端就绪前合并入队，就绪后经事件投递并保留最近 requestId 防重复。
pub struct PendingOpenQueue {
    inner: Mutex<QueueInner>,
}

impl Default for PendingOpenQueue {
    fn default() -> Self {
        Self {
            inner: Mutex::new(QueueInner {
                requests: VecDeque::new(),
                frontend_ready: false,
                recent_emitted: VecDeque::new(),
                last_request_id: None,
            }),
        }
    }
}

impl PendingOpenQueue {
    pub fn new() -> Self {
        Self::default()
    }

    fn make_request(path: &Path, source: &str) -> OpenFileRequest {
        OpenFileRequest {
            request_id: quire_store::new_id(),
            path: path.to_string_lossy().to_string(),
            source: source.to_string(),
            received_at: quire_store::now_iso_utc(),
        }
    }

    /// 冷启动：每个有效文件生成 source = "coldStart" 的请求入队（按 path 去重）。
    pub fn enqueue_cold_start(&self, paths: &[PathBuf]) -> Vec<OpenFileRequest> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut added = Vec::new();
        for p in paths {
            let path_string = p.to_string_lossy().to_string();
            if guard.requests.iter().any(|r| r.path == path_string) {
                continue;
            }
            let req = Self::make_request(p, "coldStart");
            guard.requests.push_back(req.clone());
            added.push(req);
        }
        added
    }

    /// 二次实例：
    /// - 前端尚未调用过 `take()` → 请求入队并返回 None（不丢）；
    /// - 前端已就绪 → 返回应通过 `quire://open-files` 事件发送的请求批次（requestId 唯一，过滤最近已发重复项）。
    pub fn enqueue_second_instance(&self, paths: &[PathBuf]) -> Option<Vec<OpenFileRequest>> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let mut requests = Vec::new();
        for p in paths {
            let req = Self::make_request(p, "secondInstance");
            if guard.recent_emitted.iter().any(|id| *id == req.request_id) {
                continue;
            }
            requests.push(req);
        }
        if requests.is_empty() {
            return None;
        }
        if !guard.frontend_ready {
            guard.requests.extend(requests);
            return None;
        }
        for req in &requests {
            guard.last_request_id = Some(req.request_id.clone());
            guard.recent_emitted.push_back(req.request_id.clone());
            while guard.recent_emitted.len() > 64 {
                guard.recent_emitted.pop_front();
            }
        }
        Some(requests)
    }

    /// 前端挂载好监听后调用：标记前端就绪，并原子取走、清空当前队列。
    pub fn take(&self) -> Vec<OpenFileRequest> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.frontend_ready = true;
        guard.requests.drain(..).collect()
    }

    pub fn is_frontend_ready(&self) -> bool {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .frontend_ready
    }

    pub fn last_request_id(&self) -> Option<String> {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .last_request_id
            .clone()
    }

    pub fn recent_emitted_ids(&self) -> Vec<String> {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .recent_emitted
            .iter()
            .cloned()
            .collect()
    }

    pub fn pending_len(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .requests
            .len()
    }
}

/// 打印能力：Windows WebView2 支持 `window.print()` 系统打印对话框；不自研 PDF 光栅化打印驱动。
pub fn print_capabilities() -> PrintCapabilities {
    let platform = std::env::consts::OS.to_string();
    PrintCapabilities {
        webview_print: cfg!(target_os = "windows"),
        native_pdf_export: cfg!(target_os = "windows"),
        platform,
    }
}
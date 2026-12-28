//! 全文索引后台队列：全局并发 1（单工作线程串行），支持当前阅读文档插队优先。

use std::collections::VecDeque;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IndexJob {
    pub doc_key: String,
    pub path: String,
    pub kind: String,
    /// 当前阅读文档：插到队首优先处理。
    pub priority: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JobStatus {
    Indexed,
    Skipped,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobOutcome {
    pub doc_key: String,
    pub status: JobStatus,
    pub message: Option<String>,
}

impl JobOutcome {
    pub fn indexed(doc_key: &str) -> Self {
        Self {
            doc_key: doc_key.to_string(),
            status: JobStatus::Indexed,
            message: None,
        }
    }
    pub fn skipped(doc_key: &str, message: impl Into<String>) -> Self {
        Self {
            doc_key: doc_key.to_string(),
            status: JobStatus::Skipped,
            message: Some(message.into()),
        }
    }
    pub fn failed(doc_key: &str, message: impl Into<String>) -> Self {
        Self {
            doc_key: doc_key.to_string(),
            status: JobStatus::Failed,
            message: Some(message.into()),
        }
    }
}

pub type WorkerFn = Arc<dyn Fn(IndexJob) -> JobOutcome + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct QueueStats {
    pub pending: u64,
    pub running: bool,
    pub processed: u64,
    pub failed: u64,
    pub peak_concurrency: u64,
    pub last_error: Option<String>,
}

struct Inner {
    jobs: VecDeque<IndexJob>,
    active: usize,
    peak: usize,
    processed: u64,
    failed: u64,
    shutdown: bool,
    last_error: Option<String>,
}

/// 并发 1 的后台索引队列。`start` 只应调用一次。
pub struct IndexQueue {
    inner: Mutex<Inner>,
}

impl IndexQueue {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner {
                jobs: VecDeque::new(),
                active: 0,
                peak: 0,
                processed: 0,
                failed: 0,
                shutdown: false,
                last_error: None,
            }),
        })
    }

    /// 启动单个后台工作线程，串行执行任务（并发峰值为 1）。
    pub fn start(self: &Arc<Self>, worker: WorkerFn) {
        let weak: Weak<IndexQueue> = Arc::downgrade(self);
        let _ = std::thread::Builder::new()
            .name("quire-index-queue".into())
            .spawn(move || loop {
                let Some(q) = weak.upgrade() else {
                    break;
                };
                let job = {
                    let mut g = q.inner.lock().unwrap_or_else(|e| e.into_inner());
                    if g.shutdown {
                        return;
                    }
                    match g.jobs.pop_front() {
                        Some(job) => {
                            g.active = 1;
                            if g.active > g.peak {
                                g.peak = g.active;
                            }
                            Some(job)
                        }
                        None => None,
                    }
                };
                match job {
                    Some(job) => {
                        let outcome = worker(job);
                        let mut g = q.inner.lock().unwrap_or_else(|e| e.into_inner());
                        g.active = 0;
                        g.processed += 1;
                        if outcome.status == JobStatus::Failed {
                            g.failed += 1;
                            g.last_error = outcome.message;
                        }
                    }
                    None => {
                        drop(q);
                        std::thread::sleep(Duration::from_millis(10));
                    }
                }
            });
    }

    /// 入队；同一 `doc_key` 已在队列时不重复加入（priority 任务会把已有任务提到队首）。
    /// 返回是否新增了队列项。
    pub fn enqueue(&self, job: IndexJob) -> bool {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(pos) = g.jobs.iter().position(|j| j.doc_key == job.doc_key) {
            if job.priority {
                let mut existing = g.jobs.remove(pos).unwrap();
                existing.priority = true;
                existing.path = job.path;
                existing.kind = job.kind;
                g.jobs.push_front(existing);
            }
            return false;
        }
        if job.priority {
            g.jobs.push_front(job);
        } else {
            g.jobs.push_back(job);
        }
        true
    }

    pub fn pending_len(&self) -> usize {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).jobs.len()
    }

    pub fn is_busy(&self) -> bool {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.active > 0 || !g.jobs.is_empty()
    }

    pub fn stats(&self) -> QueueStats {
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        QueueStats {
            pending: g.jobs.len() as u64,
            running: g.active > 0,
            processed: g.processed,
            failed: g.failed,
            peak_concurrency: g.peak as u64,
            last_error: g.last_error.clone(),
        }
    }

    /// 清空尚未开始的任务（重建索引前调用）。
    pub fn clear_pending(&self) -> Vec<IndexJob> {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.jobs.drain(..).collect()
    }

    /// 等待队列空闲（测试 / 测试前同步用）。
    pub fn wait_idle(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        loop {
            {
                let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
                if g.active == 0 && g.jobs.is_empty() {
                    return true;
                }
            }
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    /// 显式关闭工作线程（Drop 时也会设置）。
    pub fn shutdown(&self) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.shutdown = true;
    }
}

impl Drop for IndexQueue {
    fn drop(&mut self) {
        if let Ok(mut g) = self.inner.lock() {
            g.shutdown = true;
        }
    }
}
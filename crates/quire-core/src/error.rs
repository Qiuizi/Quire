//! 类型化错误（M1 契约）：命令 reject 与 `quire-asset` 协议错误响应体共用同一份 JSON。
//!
//! 序列化形状：`{ code, message, retryable, details? }`。

use serde::{Serialize, Serializer};

/// 10 个稳定的错误码。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    FileTooLarge,
    UnsupportedFormat,
    ParseFailed,
    RenderTimeout,
    BudgetExceeded,
    SnapshotGone,
    RenderCancelled,
    IoError,
    EncodingError,
    InvalidArgument,
}

/// 前端 / 协议共用的错误载荷。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppErrorPayload {
    pub code: ErrorCode,
    pub message: String,
    pub retryable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<serde_json::Value>,
}

/// Quire 统一错误类型：每个变体对应一个 [`ErrorCode`]。
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("文件过大，无法打开（超过 {limit_bytes} 字节上限）")]
    FileTooLarge { size_bytes: u64, limit_bytes: u64 },

    #[error("{message}")]
    UnsupportedFormat { message: String, reason: Option<String> },

    #[error("{message}")]
    ParseFailed { message: String, reason: Option<String> },

    #[error("此页渲染超时（超过 {timeout_ms} ms）")]
    RenderTimeout { timeout_ms: u64 },

    #[error("内存不足，请关闭部分标签后再试")]
    BudgetExceeded { pinned_bytes: u64, limit_bytes: u64 },

    #[error("文档快照已失效，请重新打开这个文件")]
    SnapshotGone { doc_id: u64, rev: u32 },

    #[error("渲染请求已取消")]
    RenderCancelled,

    #[error("{message}")]
    IoError { message: String },

    #[error("{message}")]
    EncodingError { message: String },

    #[error("{message}")]
    InvalidArgument { message: String },
}

impl AppError {
    pub fn file_too_large(size_bytes: u64, limit_bytes: u64) -> Self {
        Self::FileTooLarge {
            size_bytes,
            limit_bytes,
        }
    }

    pub fn unsupported_format(message: impl Into<String>) -> Self {
        Self::UnsupportedFormat {
            message: message.into(),
            reason: None,
        }
    }

    /// 需要密码的加密 PDF（M1 不支持）。
    pub fn encrypted_pdf() -> Self {
        Self::UnsupportedFormat {
            message: "此 PDF 需要密码，当前版本暂不支持".into(),
            reason: Some("encrypted".into()),
        }
    }

    pub fn parse_failed(message: impl Into<String>) -> Self {
        Self::ParseFailed {
            message: message.into(),
            reason: None,
        }
    }

    /// 引擎内部 panic 被 `catch_unwind` 捕获。
    pub fn parse_panic() -> Self {
        Self::ParseFailed {
            message: "解析引擎内部异常，已安全中止".into(),
            reason: Some("panic".into()),
        }
    }

    pub fn render_timeout(timeout_ms: u64) -> Self {
        Self::RenderTimeout { timeout_ms }
    }

    pub fn budget_exceeded(pinned_bytes: u64, limit_bytes: u64) -> Self {
        Self::BudgetExceeded {
            pinned_bytes,
            limit_bytes,
        }
    }

    pub fn snapshot_gone(doc_id: u64, rev: u32) -> Self {
        Self::SnapshotGone { doc_id, rev }
    }

    pub fn render_cancelled() -> Self {
        Self::RenderCancelled
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self::IoError {
            message: message.into(),
        }
    }

    pub fn encoding(message: impl Into<String>) -> Self {
        Self::EncodingError {
            message: message.into(),
        }
    }

    pub fn invalid_argument(message: impl Into<String>) -> Self {
        Self::InvalidArgument {
            message: message.into(),
        }
    }

    pub fn code(&self) -> ErrorCode {
        match self {
            Self::FileTooLarge { .. } => ErrorCode::FileTooLarge,
            Self::UnsupportedFormat { .. } => ErrorCode::UnsupportedFormat,
            Self::ParseFailed { .. } => ErrorCode::ParseFailed,
            Self::RenderTimeout { .. } => ErrorCode::RenderTimeout,
            Self::BudgetExceeded { .. } => ErrorCode::BudgetExceeded,
            Self::SnapshotGone { .. } => ErrorCode::SnapshotGone,
            Self::RenderCancelled => ErrorCode::RenderCancelled,
            Self::IoError { .. } => ErrorCode::IoError,
            Self::EncodingError { .. } => ErrorCode::EncodingError,
            Self::InvalidArgument { .. } => ErrorCode::InvalidArgument,
        }
    }

    /// 仅 RENDER_TIMEOUT / BUDGET_EXCEEDED / SNAPSHOT_GONE / IO_ERROR 可重试。
    pub fn retryable(&self) -> bool {
        matches!(
            self,
            Self::RenderTimeout { .. }
                | Self::BudgetExceeded { .. }
                | Self::SnapshotGone { .. }
                | Self::IoError { .. }
        )
    }

    fn details(&self) -> Option<serde_json::Value> {
        match self {
            Self::FileTooLarge {
                size_bytes,
                limit_bytes,
            } => Some(serde_json::json!({
                "sizeBytes": size_bytes,
                "limitBytes": limit_bytes,
            })),
            Self::UnsupportedFormat { reason: Some(r), .. } | Self::ParseFailed { reason: Some(r), .. } => {
                Some(serde_json::json!({ "reason": r }))
            }
            Self::BudgetExceeded {
                pinned_bytes,
                limit_bytes,
            } => Some(serde_json::json!({
                "pinnedBytes": pinned_bytes,
                "limitBytes": limit_bytes,
            })),
            Self::SnapshotGone { doc_id, rev } => Some(serde_json::json!({
                "docId": doc_id,
                "rev": rev,
            })),
            Self::RenderTimeout { timeout_ms } => Some(serde_json::json!({
                "timeoutMs": timeout_ms,
            })),
            _ => None,
        }
    }

    pub fn to_payload(&self) -> AppErrorPayload {
        AppErrorPayload {
            code: self.code(),
            message: self.to_string(),
            retryable: self.retryable(),
            details: self.details(),
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_payload().serialize(serializer)
    }
}
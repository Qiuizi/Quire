//! 类型化错误（M1 契约 + M2 扩展）：命令 reject 与 `quire-asset` 协议错误响应体共用同一份 JSON。
//!
//! 序列化形状：`{ code, message, retryable, details? }`。

use serde::{Serialize, Serializer};

/// 稳定的错误码（M1 10 个 + M2 10 个）。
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
    // ---- M2 ----
    Conflict,
    SaveFailed,
    ReadOnly,
    DiskFull,
    TargetExists,
    NotFound,
    DbError,
    IndexNotReady,
    XlsxValidationFailed,
    XlsxFeatureRisk,
    // ---- M3 ----
    PdfSigned,
    PdfAnnotationValidationFailed,
    DocxReadOnlyNode,
    DocxValidationFailed,
    DocxFeatureRisk,
    CsvValidationFailed,
    TagExists,
    EditLeaseConflict,
    EpubResourceDenied,
    // ---- v0.4.0 ----
    ImageTooLarge,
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
    EncodingError {
        message: String,
        reason: Option<String>,
    },

    #[error("{message}")]
    InvalidArgument {
        message: String,
        reason: Option<String>,
    },

    // ---- M2 新增 ----
    #[error("文件已被外部修改，请先确认如何处理")]
    Conflict { disk_fingerprint: String },

    #[error("{message}")]
    SaveFailed { message: String },

    #[error("{message}")]
    ReadOnly { message: String, reason: Option<String> },

    #[error("{message}")]
    DiskFull { message: String },

    #[error("目标文件已存在：{target_path}")]
    TargetExists { target_path: String },

    #[error("{message}")]
    NotFound { message: String },

    #[error("{message}")]
    DbError { message: String },

    #[error("{message}")]
    IndexNotReady { message: String },

    #[error("{message}")]
    XlsxValidationFailed { message: String },

    #[error("{message}")]
    XlsxFeatureRisk { message: String, warnings: Vec<String> },

    // ---- M3 新增 ----
    #[error("{message}")]
    PdfSigned { message: String },

    #[error("{message}")]
    PdfAnnotationValidationFailed { message: String },

    #[error("{message}")]
    DocxReadOnlyNode { message: String, reasons: Vec<String> },

    #[error("{message}")]
    DocxValidationFailed { message: String },

    #[error("{message}")]
    DocxFeatureRisk { message: String, warnings: Vec<String> },

    #[error("{message}")]
    CsvValidationFailed { message: String },

    #[error("{message}")]
    TagExists { message: String },

    #[error("{message}")]
    EditLeaseConflict {
        message: String,
        current_holder_id: String,
    },

    #[error("{message}")]
    EpubResourceDenied { message: String },

    #[error("图片像素过大（{width}×{height}，超过 2.5 亿像素上限）")]
    ImageTooLarge { width: u32, height: u32 },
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

    pub fn unsupported_format_reason(message: impl Into<String>, reason: impl Into<String>) -> Self {
        Self::UnsupportedFormat {
            message: message.into(),
            reason: Some(reason.into()),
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

    pub fn parse_failed_reason(message: impl Into<String>, reason: impl Into<String>) -> Self {
        Self::ParseFailed {
            message: message.into(),
            reason: Some(reason.into()),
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
            reason: None,
        }
    }

    pub fn encoding_reason(message: impl Into<String>, reason: impl Into<String>) -> Self {
        Self::EncodingError {
            message: message.into(),
            reason: Some(reason.into()),
        }
    }

    pub fn invalid_argument(message: impl Into<String>) -> Self {
        Self::InvalidArgument {
            message: message.into(),
            reason: None,
        }
    }

    pub fn invalid_argument_reason(message: impl Into<String>, reason: impl Into<String>) -> Self {
        Self::InvalidArgument {
            message: message.into(),
            reason: Some(reason.into()),
        }
    }

    pub fn conflict(disk_fingerprint: impl Into<String>) -> Self {
        Self::Conflict {
            disk_fingerprint: disk_fingerprint.into(),
        }
    }

    pub fn save_failed(message: impl Into<String>) -> Self {
        Self::SaveFailed {
            message: message.into(),
        }
    }

    pub fn read_only(message: impl Into<String>) -> Self {
        Self::ReadOnly {
            message: message.into(),
            reason: None,
        }
    }

    pub fn read_only_reason(message: impl Into<String>, reason: impl Into<String>) -> Self {
        Self::ReadOnly {
            message: message.into(),
            reason: Some(reason.into()),
        }
    }

    pub fn disk_full(message: impl Into<String>) -> Self {
        Self::DiskFull {
            message: message.into(),
        }
    }

    pub fn target_exists(target_path: impl Into<String>) -> Self {
        Self::TargetExists {
            target_path: target_path.into(),
        }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::NotFound {
            message: message.into(),
        }
    }

    pub fn db_error(message: impl Into<String>) -> Self {
        Self::DbError {
            message: message.into(),
        }
    }

    pub fn index_not_ready(message: impl Into<String>) -> Self {
        Self::IndexNotReady {
            message: message.into(),
        }
    }

    pub fn xlsx_validation_failed(message: impl Into<String>) -> Self {
        Self::XlsxValidationFailed {
            message: message.into(),
        }
    }

    pub fn xlsx_feature_risk(message: impl Into<String>, warnings: Vec<String>) -> Self {
        Self::XlsxFeatureRisk {
            message: message.into(),
            warnings,
        }
    }

    pub fn pdf_signed(message: impl Into<String>) -> Self {
        Self::PdfSigned {
            message: message.into(),
        }
    }

    pub fn pdf_annotation_validation_failed(message: impl Into<String>) -> Self {
        Self::PdfAnnotationValidationFailed {
            message: message.into(),
        }
    }

    pub fn docx_read_only_node(message: impl Into<String>, reasons: Vec<String>) -> Self {
        Self::DocxReadOnlyNode {
            message: message.into(),
            reasons,
        }
    }

    pub fn docx_validation_failed(message: impl Into<String>) -> Self {
        Self::DocxValidationFailed {
            message: message.into(),
        }
    }

    pub fn docx_feature_risk(message: impl Into<String>, warnings: Vec<String>) -> Self {
        Self::DocxFeatureRisk {
            message: message.into(),
            warnings,
        }
    }

    pub fn csv_validation_failed(message: impl Into<String>) -> Self {
        Self::CsvValidationFailed {
            message: message.into(),
        }
    }

    pub fn tag_exists(message: impl Into<String>) -> Self {
        Self::TagExists {
            message: message.into(),
        }
    }

    pub fn edit_lease_conflict(current_holder_id: impl Into<String>) -> Self {
        Self::EditLeaseConflict {
            message: "该文档正在另一视图中编辑，请等待对方释放或主动接管".into(),
            current_holder_id: current_holder_id.into(),
        }
    }

    pub fn epub_resource_denied(message: impl Into<String>) -> Self {
        Self::EpubResourceDenied {
            message: message.into(),
        }
    }

    pub fn image_too_large(width: u32, height: u32) -> Self {
        Self::ImageTooLarge { width, height }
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
            Self::Conflict { .. } => ErrorCode::Conflict,
            Self::SaveFailed { .. } => ErrorCode::SaveFailed,
            Self::ReadOnly { .. } => ErrorCode::ReadOnly,
            Self::DiskFull { .. } => ErrorCode::DiskFull,
            Self::TargetExists { .. } => ErrorCode::TargetExists,
            Self::NotFound { .. } => ErrorCode::NotFound,
            Self::DbError { .. } => ErrorCode::DbError,
            Self::IndexNotReady { .. } => ErrorCode::IndexNotReady,
            Self::XlsxValidationFailed { .. } => ErrorCode::XlsxValidationFailed,
            Self::XlsxFeatureRisk { .. } => ErrorCode::XlsxFeatureRisk,
            Self::PdfSigned { .. } => ErrorCode::PdfSigned,
            Self::PdfAnnotationValidationFailed { .. } => ErrorCode::PdfAnnotationValidationFailed,
            Self::DocxReadOnlyNode { .. } => ErrorCode::DocxReadOnlyNode,
            Self::DocxValidationFailed { .. } => ErrorCode::DocxValidationFailed,
            Self::DocxFeatureRisk { .. } => ErrorCode::DocxFeatureRisk,
            Self::CsvValidationFailed { .. } => ErrorCode::CsvValidationFailed,
            Self::TagExists { .. } => ErrorCode::TagExists,
            Self::EditLeaseConflict { .. } => ErrorCode::EditLeaseConflict,
            Self::EpubResourceDenied { .. } => ErrorCode::EpubResourceDenied,
            Self::ImageTooLarge { .. } => ErrorCode::ImageTooLarge,
        }
    }

    /// 可重试：RENDER_TIMEOUT / BUDGET_EXCEEDED / SNAPSHOT_GONE / IO_ERROR /
    /// SAVE_FAILED / DB_ERROR / INDEX_NOT_READY。
    pub fn retryable(&self) -> bool {
        matches!(
            self,
            Self::RenderTimeout { .. }
                | Self::BudgetExceeded { .. }
                | Self::SnapshotGone { .. }
                | Self::IoError { .. }
                | Self::SaveFailed { .. }
                | Self::DbError { .. }
                | Self::IndexNotReady { .. }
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
            Self::UnsupportedFormat { reason: Some(r), .. }
            | Self::ParseFailed { reason: Some(r), .. }
            | Self::EncodingError { reason: Some(r), .. }
            | Self::InvalidArgument { reason: Some(r), .. }
            | Self::ReadOnly { reason: Some(r), .. } => Some(serde_json::json!({ "reason": r })),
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
            Self::Conflict { disk_fingerprint } => Some(serde_json::json!({
                "diskFingerprint": disk_fingerprint,
            })),
            Self::TargetExists { target_path } => Some(serde_json::json!({
                "targetPath": target_path,
            })),
            Self::XlsxFeatureRisk { warnings, .. } => Some(serde_json::json!({
                "warnings": warnings,
            })),
            Self::DocxReadOnlyNode { reasons, .. } => Some(serde_json::json!({
                "reasons": reasons,
            })),
            Self::DocxFeatureRisk { warnings, .. } => Some(serde_json::json!({
                "warnings": warnings,
            })),
            Self::EditLeaseConflict {
                current_holder_id, ..
            } => Some(serde_json::json!({
                "currentHolderId": current_holder_id,
            })),
            Self::ImageTooLarge { width, height } => Some(serde_json::json!({
                "width": width,
                "height": height,
                "maxPixels": 250_000_000u64,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn m2_error_codes_serialize_to_screaming_snake_case() {
        let cases = [
            (ErrorCode::Conflict, "CONFLICT"),
            (ErrorCode::SaveFailed, "SAVE_FAILED"),
            (ErrorCode::ReadOnly, "READ_ONLY"),
            (ErrorCode::DiskFull, "DISK_FULL"),
            (ErrorCode::TargetExists, "TARGET_EXISTS"),
            (ErrorCode::NotFound, "NOT_FOUND"),
            (ErrorCode::DbError, "DB_ERROR"),
            (ErrorCode::IndexNotReady, "INDEX_NOT_READY"),
            (ErrorCode::XlsxValidationFailed, "XLSX_VALIDATION_FAILED"),
            (ErrorCode::XlsxFeatureRisk, "XLSX_FEATURE_RISK"),
        ];
        for (code, expected) in cases {
            assert_eq!(serde_json::to_string(&code).unwrap(), format!("\"{expected}\""));
        }
    }

    #[test]
    fn m2_error_payload_snapshots() {
        let conflict = AppError::conflict("abc123").to_payload();
        let v = serde_json::to_value(&conflict).unwrap();
        assert_eq!(v["code"], "CONFLICT");
        assert_eq!(v["retryable"], false);
        assert_eq!(v["details"]["diskFingerprint"], "abc123");

        let save = AppError::save_failed("替换失败").to_payload();
        let v = serde_json::to_value(&save).unwrap();
        assert_eq!(v["code"], "SAVE_FAILED");
        assert_eq!(v["retryable"], true);

        let exists = AppError::target_exists("D:/out.md").to_payload();
        let v = serde_json::to_value(&exists).unwrap();
        assert_eq!(v["code"], "TARGET_EXISTS");
        assert_eq!(v["details"]["targetPath"], "D:/out.md");

        let risk = AppError::xlsx_feature_risk("含宏", vec!["macros".into()]).to_payload();
        let v = serde_json::to_value(&risk).unwrap();
        assert_eq!(v["code"], "XLSX_FEATURE_RISK");
        assert_eq!(v["details"]["warnings"][0], "macros");

        let invalid = AppError::invalid_argument_reason("全部删除", "would_delete_all").to_payload();
        let v = serde_json::to_value(&invalid).unwrap();
        assert_eq!(v["code"], "INVALID_ARGUMENT");
        assert_eq!(v["details"]["reason"], "would_delete_all");

        let enc = AppError::encoding_reason("无法表示", "unmappable").to_payload();
        let v = serde_json::to_value(&enc).unwrap();
        assert_eq!(v["details"]["reason"], "unmappable");
    }
}
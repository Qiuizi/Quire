//! M3-T1 单文档编辑租约内存状态机。
//!
//! 租约只约束「覆盖原件 / 继续编辑」的活跃持有者；没有活跃租约时向后兼容 M2
//! 不显式申请租约的保存调用。所有写盘命令在落盘前必须调用 `check_active`。

use std::collections::HashMap;
use std::sync::Mutex;

use quire_core::AppError;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditLease {
    pub lease_id: String,
    pub holder_id: String,
    pub acquired_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaseAcquireResult {
    pub granted: bool,
    pub lease_id: Option<String>,
    pub current_holder_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaseChangedEvent {
    pub doc_key: String,
    pub holder_id: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct LeaseChange {
    pub result: LeaseAcquireResult,
    pub event: Option<LeaseChangedEvent>,
}

#[derive(Default)]
pub struct EditLeaseManager {
    inner: Mutex<HashMap<String, EditLease>>,
}

impl EditLeaseManager {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, EditLease>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn acquire(
        &self,
        doc_key: &str,
        holder_id: &str,
        takeover: bool,
    ) -> Result<LeaseChange, AppError> {
        if doc_key.trim().is_empty() || holder_id.trim().is_empty() {
            return Err(AppError::invalid_argument("docKey 与 holderId 不能为空"));
        }
        let mut guard = self.lock();
        if let Some(existing) = guard.get(doc_key).cloned() {
            if existing.holder_id == holder_id {
                return Ok(LeaseChange {
                    result: LeaseAcquireResult {
                        granted: true,
                        lease_id: Some(existing.lease_id),
                        current_holder_id: Some(existing.holder_id),
                    },
                    event: None,
                });
            }
            if !takeover {
                return Ok(LeaseChange {
                    result: LeaseAcquireResult {
                        granted: false,
                        lease_id: None,
                        current_holder_id: Some(existing.holder_id),
                    },
                    event: None,
                });
            }
            let lease = EditLease {
                lease_id: crate::new_id(),
                holder_id: holder_id.to_string(),
                acquired_at: crate::now_iso_utc(),
            };
            guard.insert(doc_key.to_string(), lease.clone());
            return Ok(LeaseChange {
                result: LeaseAcquireResult {
                    granted: true,
                    lease_id: Some(lease.lease_id),
                    current_holder_id: Some(lease.holder_id.clone()),
                },
                event: Some(LeaseChangedEvent {
                    doc_key: doc_key.to_string(),
                    holder_id: lease.holder_id,
                    reason: "takenOver".into(),
                }),
            });
        }
        let lease = EditLease {
            lease_id: crate::new_id(),
            holder_id: holder_id.to_string(),
            acquired_at: crate::now_iso_utc(),
        };
        guard.insert(doc_key.to_string(), lease.clone());
        Ok(LeaseChange {
            result: LeaseAcquireResult {
                granted: true,
                lease_id: Some(lease.lease_id.clone()),
                current_holder_id: Some(lease.holder_id.clone()),
            },
            event: Some(LeaseChangedEvent {
                doc_key: doc_key.to_string(),
                holder_id: lease.holder_id,
                reason: "acquired".into(),
            }),
        })
    }

    pub fn release(
        &self,
        doc_key: &str,
        lease_id: &str,
    ) -> Result<LeaseChangedEvent, AppError> {
        let mut guard = self.lock();
        let matched = guard
            .get(doc_key)
            .filter(|lease| lease.lease_id == lease_id)
            .cloned();
        match matched {
            Some(lease) => {
                guard.remove(doc_key);
                Ok(LeaseChangedEvent {
                    doc_key: doc_key.to_string(),
                    holder_id: lease.holder_id,
                    reason: "released".into(),
                })
            }
            None => Err(AppError::not_found("编辑租约不存在或已失效")),
        }
    }

    /// 存在活跃租约时要求 lease_id 匹配；没有活跃租约时放行（兼容 M2 单视图）。
    pub fn check_active(&self, doc_key: &str, lease_id: Option<&str>) -> Result<(), AppError> {
        let guard = self.lock();
        if let Some(active) = guard.get(doc_key) {
            if lease_id != Some(active.lease_id.as_str()) {
                return Err(AppError::edit_lease_conflict(active.holder_id.clone()));
            }
        }
        Ok(())
    }

    /// 覆盖写回前从会话拿到 doc_key 的便利方法。
    pub fn check_doc(&self, doc_key: &str, lease_id: Option<&str>) -> Result<(), AppError> {
        self.check_active(doc_key, lease_id)
    }

    pub fn current(&self, doc_key: &str) -> Option<EditLease> {
        self.lock().get(doc_key).cloned()
    }

    pub fn clear_all(&self) {
        self.lock().clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lease_lifecycle_and_takeover() {
        let m = EditLeaseManager::new();
        let a = m.acquire("doc", "holder-a", false).unwrap();
        assert!(a.result.granted);
        let lease_a = a.result.lease_id.clone().unwrap();
        assert_eq!(a.event.unwrap().reason, "acquired");

        // 同一 holder 幂等，返回同一 leaseId
        let again = m.acquire("doc", "holder-a", false).unwrap();
        assert_eq!(again.result.lease_id.as_deref(), Some(lease_a.as_str()));
        assert!(again.event.is_none());

        // 另一 holder 冲突
        let conflict = m.acquire("doc", "holder-b", false).unwrap();
        assert!(!conflict.result.granted);
        assert_eq!(conflict.result.current_holder_id.as_deref(), Some("holder-a"));

        // 未携带 / 携带错误 leaseId 写盘被拒
        assert_eq!(
            m.check_active("doc", None).unwrap_err().code(),
            quire_core::ErrorCode::EditLeaseConflict
        );
        assert!(m.check_active("doc", Some("wrong")).is_err());
        assert!(m.check_active("doc", Some(&lease_a)).is_ok());

        // 接管
        let takeover = m.acquire("doc", "holder-b", true).unwrap();
        assert!(takeover.result.granted);
        let lease_b = takeover.result.lease_id.unwrap();
        assert_eq!(takeover.event.unwrap().reason, "takenOver");
        assert!(m.check_active("doc", Some(&lease_a)).is_err());
        assert!(m.check_active("doc", Some(&lease_b)).is_ok());

        // 旧 lease 不能释放新租约
        assert!(m.release("doc", &lease_a).is_err());
        let rel = m.release("doc", &lease_b).unwrap();
        assert_eq!(rel.reason, "released");
        assert!(m.current("doc").is_none());
        // 无活跃租约时兼容 M2
        assert!(m.check_active("doc", None).is_ok());
    }
}
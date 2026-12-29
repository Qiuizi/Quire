//! v0.4.0 B3：草稿残留清理手动命令。

use quire_core::AppError;
use quire_store::edit_text::DraftResidueReport;
use tauri::State;

use crate::m2_state::M2State;

pub async fn draft_residue_cleanup_impl(
    m2: std::sync::Arc<crate::m2_state::M2Backend>,
) -> Result<DraftResidueReport, AppError> {
    tokio::task::spawn_blocking(move || {
        quire_store::edit_text::draft_residue_cleanup(&m2.app_data_dir, &m2.library)
    })
    .await
    .map_err(|e| AppError::io(format!("清理草稿残留任务异常：{e}")))?
}

#[tauri::command]
pub async fn draft_residue_cleanup(m2: State<'_, M2State>) -> Result<DraftResidueReport, AppError> {
    draft_residue_cleanup_impl(m2.backend()?).await
}
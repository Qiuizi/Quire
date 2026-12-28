//! M3-T6 命令：`pending_open_take` / `print_capabilities`。

use tauri::State;

use crate::desktop::{self, PendingOpenQueue, PendingOpenTakeResult, PrintCapabilities};

#[tauri::command]
pub async fn pending_open_take(
    queue: State<'_, PendingOpenQueue>,
) -> Result<PendingOpenTakeResult, quire_core::AppError> {
    Ok(PendingOpenTakeResult {
        requests: queue.take(),
    })
}

#[tauri::command]
pub async fn print_capabilities() -> Result<PrintCapabilities, quire_core::AppError> {
    Ok(desktop::print_capabilities())
}
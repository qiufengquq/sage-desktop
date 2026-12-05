//! 学习引擎命令：学习模型 / 学习方法 / AI 人设的读取、切换与导入。
//!
//! 读取走 `with_conn`，写入走 `with_tx`；两者都在阻塞线程池执行，
//! 不占用 IPC 线程。

use serde_json::Value;
use tauri::AppHandle;

use crate::commands::{blocking, db};
use crate::error::{AppError, AppResult};
use crate::models::engine::{EngineKit, EngineSnapshot};
use crate::services::engine_service;

#[tauri::command]
pub async fn engine_snapshot(app: AppHandle) -> AppResult<EngineSnapshot> {
    let db = db(&app);
    blocking(move || db.with_conn(engine_service::snapshot)).await
}

/// 切换当前启用的学习模型 / 学习方法 / 人设
#[tauri::command]
pub async fn engine_activate(
    app: AppHandle,
    kind: String,
    id: String,
) -> AppResult<EngineSnapshot> {
    let db = db(&app);
    blocking(move || db.with_tx(|tx| engine_service::activate(tx, &kind, &id))).await
}

/// 导入统一格式的配置包（内置项不可覆盖）
#[tauri::command]
pub async fn engine_import(app: AppHandle, kit: Value) -> AppResult<EngineSnapshot> {
    let parsed: EngineKit = serde_json::from_value(kit)
        .map_err(|err| AppError::invalid(format!("导入内容格式不正确：{err}")))?;
    let db = db(&app);
    blocking(move || db.with_tx(|tx| engine_service::import(tx, parsed))).await
}

/// 删除用户导入项；内置项会被拒绝
#[tauri::command]
pub async fn engine_remove(app: AppHandle, kind: String, id: String) -> AppResult<EngineSnapshot> {
    let db = db(&app);
    blocking(move || db.with_tx(|tx| engine_service::remove(tx, &kind, &id))).await
}

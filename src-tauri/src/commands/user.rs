//! 用户资料、设置与本地数据概览。
//!
//! 全部改为真实 SQLite 读写；命令体保持"取句柄 → 阻塞线程 → 调仓储"三步。

use chrono::Local;
use serde_json::Value;
use tauri::AppHandle;

use crate::commands::{blocking, db};
use crate::error::{AppError, AppResult};
use crate::models::user::{AppSettings, LocalDataSummary, SyncStatus, UserProfile};
use crate::repositories::user_repository;
use crate::services::{local_data_service, plan_service};

#[tauri::command]
pub async fn settings_get(app: AppHandle) -> AppResult<AppSettings> {
    let db = db(&app);
    blocking(move || db.with_conn(|conn| user_repository::settings_get(conn))).await
}

#[tauri::command]
pub async fn settings_update(app: AppHandle, patch: Value) -> AppResult<AppSettings> {
    let db = db(&app);
    blocking(move || db.with_tx(|tx| user_repository::settings_update(tx, &patch))).await
}

#[tauri::command]
pub async fn user_profile_get(app: AppHandle) -> AppResult<UserProfile> {
    let db = db(&app);
    blocking(move || db.with_conn(|conn| user_repository::profile_get(conn))).await
}

/// 资料更新。每日预算 / 每周天数 / 当前等级 / 目标等级变化时同步重排学习计划，
/// 与前端 mock 分支的语义保持一致。
#[tauri::command]
pub async fn user_profile_update(app: AppHandle, patch: Value) -> AppResult<UserProfile> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| {
            let before = user_repository::profile_get(tx)?;
            let next = user_repository::profile_update(tx, &patch)?;
            let plan_inputs_changed = before.daily_minutes != next.daily_minutes
                || before.weekly_days != next.weekly_days
                || before.level != next.level
                || before.target_level != next.target_level;
            if plan_inputs_changed {
                plan_service::regenerate(tx, Local::now(), "regenerate")?;
            }
            Ok(next)
        })
    })
    .await
}

#[tauri::command]
pub async fn sync_status_get(app: AppHandle) -> AppResult<SyncStatus> {
    let db = db(&app);
    blocking(move || db.with_conn(|conn| user_repository::sync_status(conn, db.size_kb()))).await
}

/// 云同步不在第二阶段范围：明确报"未提供"，不伪造已同步状态
#[tauri::command]
pub async fn sync_trigger() -> AppResult<SyncStatus> {
    Err(AppError::new(
        "unavailable",
        "云同步尚未提供，学习数据仅保存在本机。",
    ))
}

#[tauri::command]
pub async fn local_data_summary(app: AppHandle) -> AppResult<LocalDataSummary> {
    let db = db(&app);
    blocking(move || {
        db.with_conn(|conn| user_repository::local_data_summary(conn, db.size_kb()))
    })
    .await
}

/// 清理学习记录：删除事实数据与计划、重置学习态，保留知识库内容与个人资料。
#[tauri::command]
pub async fn local_data_clear(app: AppHandle) -> AppResult<Value> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| {
            local_data_service::clear(tx)?;
            Ok(serde_json::json!({ "cleared": true }))
        })
    })
    .await
}

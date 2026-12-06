//! 英语规范库命令：统计与查询。
//!
//! 全部只读，走 `with_conn` + 阻塞线程池，不占用 IPC 线程。

use tauri::AppHandle;

use crate::commands::{blocking, db};
use crate::error::AppResult;
use crate::models::reference::{ReferenceOverview, ReferenceQueryResult};
use crate::services::reference_service;

#[tauri::command]
pub async fn reference_overview(app: AppHandle) -> AppResult<ReferenceOverview> {
    let db = db(&app);
    blocking(move || db.with_conn(reference_service::overview)).await
}

/// 按等级 / 类型 / 关键词查询规范库；参数为空表示不限制。
#[tauri::command]
pub async fn reference_query(
    app: AppHandle,
    level: Option<String>,
    kind: Option<String>,
    keyword: Option<String>,
    limit: Option<i64>,
) -> AppResult<ReferenceQueryResult> {
    let db = db(&app);
    blocking(move || {
        db.with_conn(|conn| {
            reference_service::query(
                conn,
                level.as_deref(),
                kind.as_deref(),
                keyword.as_deref(),
                limit,
            )
        })
    })
    .await
}

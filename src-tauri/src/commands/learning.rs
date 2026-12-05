use chrono::Local;
use serde_json::Value;
use tauri::AppHandle;

use crate::commands::{blocking, db};
use crate::error::{AppError, AppResult};
use crate::models::ai_practice::PracticeDraft;
use crate::models::assessment::{AssessmentModule, AssessmentOutcome};
use crate::models::exercise::{
    AnswerCheck, ExerciseAnswer, ExerciseResult, TrainingOption, TrainingSession,
};
use crate::models::review::{ReviewQueuePayload, ReviewSubmitResult};
use crate::services::{
    analytics_service, answer_service, assessment_service, dashboard_service, plan_service,
    practice_service, review_service, training_service,
};

/// 学习总览：全部由 SQLite 中的训练 / 测评 / 复习事实聚合。
///
/// 必须是 `async` + `blocking`：同步 command 在 IPC 线程执行，
/// 与阻塞池中的写事务抢同一把数据库锁时会冻结界面。
#[tauri::command]
pub async fn dashboard_snapshot(app: AppHandle) -> AppResult<Value> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| {
            let data = dashboard_service::build(tx, Local::now())?;
            serde_json::to_value(data)
                .map_err(|err| AppError::internal(format!("总览序列化失败：{err}")))
        })
    })
    .await
}

/* --------------------------------- 数据分析 -------------------------------- */

/// 学习数据：每日/每周/趋势/遗忘曲线/时段分布，全部由 SQLite 聚合。
#[tauri::command]
pub async fn analytics_query(app: AppHandle, range: Option<u16>) -> AppResult<Value> {
    let db = db(&app);
    blocking(move || {
        db.with_conn(|conn| {
            let data = analytics_service::build(conn, i64::from(range.unwrap_or(7)), Local::now())?;
            serde_json::to_value(data)
                .map_err(|err| AppError::internal(format!("学习数据序列化失败：{err}")))
        })
    })
    .await
}

/* --------------------------------- AI 规划 -------------------------------- */

#[tauri::command]
pub async fn plan_get(app: AppHandle) -> AppResult<Value> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| {
            let plan = plan_service::get_plan(tx, Local::now())?;
            serde_json::to_value(plan)
                .map_err(|err| AppError::internal(format!("计划序列化失败：{err}")))
        })
    })
    .await
}

#[tauri::command]
pub async fn plan_regenerate(app: AppHandle) -> AppResult<Value> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| {
            let plan = plan_service::regenerate(tx, Local::now(), "regenerate")?;
            serde_json::to_value(plan)
                .map_err(|err| AppError::internal(format!("计划序列化失败：{err}")))
        })
    })
    .await
}

#[tauri::command]
pub async fn plan_apply_difficulty(app: AppHandle, level: f64) -> AppResult<Value> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| {
            let plan = plan_service::apply_difficulty(tx, level, Local::now())?;
            serde_json::to_value(plan)
                .map_err(|err| AppError::internal(format!("计划序列化失败：{err}")))
        })
    })
    .await
}

#[tauri::command]
pub async fn plan_toggle_item(app: AppHandle, item_id: String) -> AppResult<Value> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| {
            let items = plan_service::toggle_item(tx, &item_id, Local::now())?;
            serde_json::to_value(items)
                .map_err(|err| AppError::internal(format!("计划项序列化失败：{err}")))
        })
    })
    .await
}

/* ---------------------------------- 测评 ---------------------------------- */

#[tauri::command]
pub async fn assessment_modules(app: AppHandle) -> AppResult<Vec<AssessmentModule>> {
    let db = db(&app);
    blocking(move || db.with_conn(assessment_service::modules)).await
}

/// 提交测评：判分以库内题目为准，`submissionId` **必填**（幂等键）
#[tauri::command]
pub async fn assessment_submit(
    app: AppHandle,
    module_id: String,
    answers: Vec<ExerciseAnswer>,
    submission_id: String,
) -> AppResult<AssessmentOutcome> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| assessment_service::submit(tx, &module_id, &answers, &submission_id))
    })
    .await
}

/// 测评中的逐题即时反馈：只判定该模块内的题目，答案由服务端回传
#[tauri::command]
pub async fn assessment_check(
    app: AppHandle,
    module_id: String,
    exercise_id: String,
    value: Value,
) -> AppResult<AnswerCheck> {
    let db = db(&app);
    blocking(move || {
        db.with_conn(|conn| {
            answer_service::check_assessment(conn, &module_id, &exercise_id, &value)
        })
    })
    .await
}

/* ---------------------------------- 训练 ---------------------------------- */

#[tauri::command]
pub async fn training_options(
    app: AppHandle,
    track: Option<String>,
) -> AppResult<Vec<TrainingOption>> {
    let db = db(&app);
    blocking(move || db.with_conn(|conn| training_service::options(conn, track.as_deref()))).await
}

/// 开始训练：按题型取题并把题目快照落库，提交时据此判分
#[tauri::command]
pub async fn training_start(
    app: AppHandle,
    kind: String,
    track: String,
    count: Option<i64>,
    title: Option<String>,
    difficulty: Option<f64>,
) -> AppResult<TrainingSession> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| {
            training_service::start(
                tx,
                training_service::StartInput {
                    kind,
                    track,
                    count,
                    title,
                    difficulty,
                },
            )
        })
    })
    .await
}

/// 提交训练：只接受 `sessionId + answers`，题目与答案以服务端快照为准
#[tauri::command]
pub async fn training_submit(
    app: AppHandle,
    session_id: String,
    answers: Vec<ExerciseAnswer>,
) -> AppResult<ExerciseResult> {
    let db = db(&app);
    blocking(move || db.with_tx(|tx| training_service::submit(tx, &session_id, &answers))).await
}

/// 训练中的逐题即时反馈：题目必须来自该会话快照
#[tauri::command]
pub async fn training_check(
    app: AppHandle,
    session_id: String,
    exercise_id: String,
    value: Value,
) -> AppResult<AnswerCheck> {
    let db = db(&app);
    blocking(move || {
        db.with_conn(|conn| answer_service::check_training(conn, &session_id, &exercise_id, &value))
    })
    .await
}

/* ---------------------------------- 复习 ---------------------------------- */

/// 领取到期复习队列：内容 + 调度预览都按当前状态现算
#[tauri::command]
pub async fn review_queue(app: AppHandle, limit: Option<i64>) -> AppResult<ReviewQueuePayload> {
    let db = db(&app);
    blocking(move || db.with_conn(|conn| review_service::queue(conn, limit.unwrap_or(20)))).await
}

/// 提交一次自评：排期、复习日志、掌握度账本与 XP 在同一个事务里完成
#[tauri::command]
pub async fn review_submit(
    app: AppHandle,
    entity_id: String,
    rating: String,
    submission_id: Option<String>,
) -> AppResult<ReviewSubmitResult> {
    let db = db(&app);
    blocking(move || {
        db.with_tx(|tx| review_service::submit(tx, &entity_id, &rating, submission_id.as_deref()))
    })
    .await
}

/* -------------------------------- AI 练习草案 ------------------------------- */

/// AI 练习草案：只编排知识库里已有条目与既有题型入口，不新建题库。
#[tauri::command]
pub async fn practice_draft(app: AppHandle) -> AppResult<PracticeDraft> {
    let db = db(&app);
    blocking(move || db.with_conn(|conn| practice_service::draft(conn, Local::now()))).await
}

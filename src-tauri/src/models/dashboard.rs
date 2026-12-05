//! 首页读模型。字段与 `src/types/dashboard.ts` / `src/types/learning.ts` 对应。
//!
//! 全部由 SQLite 中的原始事实（训练会话、测评、复习日志、学习态）聚合而成，
//! 不存在任何静态快照或演示数据。

use serde::Serialize;

use crate::models::exercise::TrainingOption;
use crate::models::plan::{PlanAdvice, PlanItemAction};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyStat {
    pub date: String,
    pub minutes: i64,
    pub items: i64,
    pub correct: i64,
    pub xp: i64,
    pub vocabulary_reviewed: i64,
    pub grammar_reviewed: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteryBreakdown {
    pub mastered: i64,
    pub reviewing: i64,
    pub learning: i64,
    pub new: i64,
    pub lapsed: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreakDay {
    pub date: String,
    pub active: bool,
    pub minutes: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreakInfo {
    pub current: i64,
    pub longest: i64,
    pub recent: Vec<StreakDay>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TodayStats {
    pub minutes: i64,
    pub goal_minutes: i64,
    pub items: i64,
    pub accuracy: i64,
    pub xp: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardTotals {
    pub minutes: i64,
    pub words: i64,
    pub mastered_words: i64,
    pub grammar_points: i64,
    pub mastered_grammar: i64,
    pub days: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteryPair {
    pub vocabulary: MasteryBreakdown,
    pub grammar: MasteryBreakdown,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardSnapshot {
    pub today: TodayStats,
    pub streak: StreakInfo,
    pub totals: DashboardTotals,
    pub mastery: MasteryPair,
    pub vocabulary_accuracy: i64,
    pub grammar_accuracy: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LearningRecord {
    pub id: String,
    pub activity: String,
    pub title: String,
    pub minutes: i64,
    pub items: i64,
    pub correct: i64,
    pub xp: i64,
    pub occurred_at: String,
    pub entity_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewRecord {
    pub id: String,
    pub entity_id: String,
    pub entity_label: String,
    pub kind: String,
    pub due_at: String,
    pub overdue_days: i64,
    pub strength: f64,
    pub state: String,
    pub last_reviewed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardTask {
    pub id: String,
    pub title: String,
    pub activity: String,
    pub minutes: i64,
    pub xp: i64,
    pub reason: String,
    pub status: String,
    pub action: PlanItemAction,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyStat {
    pub label: String,
    pub week_start: String,
    pub minutes: i64,
    pub items: i64,
    pub accuracy: i64,
    pub active_days: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesPoint {
    pub date: String,
    pub value: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteryTrend {
    pub kind: String,
    pub label: String,
    pub current: i64,
    pub delta: i64,
    pub series: Vec<SeriesPoint>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForgettingCurvePoint {
    pub hours: i64,
    pub expected: i64,
    pub actual: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeBucket {
    pub label: String,
    pub minutes: i64,
    pub accuracy: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsTotals {
    pub minutes: i64,
    pub items: i64,
    pub accuracy: i64,
    pub active_days: i64,
    pub avg_minutes: i64,
    pub best_day: Option<BestDay>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BestDay {
    pub date: String,
    pub minutes: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsData {
    pub range: i64,
    pub daily: Vec<DailyStat>,
    pub weekly: Vec<WeeklyStat>,
    pub trends: Vec<MasteryTrend>,
    pub forgetting_curve: Vec<ForgettingCurvePoint>,
    pub time_distribution: Vec<TimeBucket>,
    pub review_queue: Vec<ReviewRecord>,
    pub mastered: Vec<ReviewRecord>,
    pub totals: AnalyticsTotals,
    pub streak: StreakInfo,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DashboardData {
    pub snapshot: DashboardSnapshot,
    pub tasks: Vec<DashboardTask>,
    pub review_tasks: Vec<ReviewRecord>,
    pub recent_records: Vec<LearningRecord>,
    pub recommendation: Option<PlanAdvice>,
    pub quick_start: Vec<TrainingOption>,
    pub plan_completion: i64,
    pub now_progress: f64,
}

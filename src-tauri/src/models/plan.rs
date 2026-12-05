//! 学习计划读模型。字段与 `src/types/plan.ts` 一一对应（camelCase）。
//!
//! 计划本身全部落库：`study_plans` / `plan_days` / `plan_items` /
//! `plan_weekly_goals` / `plan_advice`。这里的结构只负责把数据库行按前端契约组装，
//! 不做任何静态演示数据。

use serde::{Deserialize, Serialize};

use crate::algorithms::ability::AbilityProfile;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum PlanItemAction {
    Review {
        #[serde(skip_serializing_if = "Option::is_none")]
        entity_id: Option<String>,
    },
    Training {
        kind: String,
        track: String,
    },
    Knowledge {
        entity_id: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanItem {
    pub id: String,
    pub title: String,
    pub activity: String,
    pub minutes: i64,
    pub action: PlanItemAction,
    pub done: bool,
    pub status: String,
    pub xp: i64,
    pub reason: String,
}

impl PlanItem {
    /// 重新生成时保留已完成状态：按 action 身份匹配（与前端 `carryOverDone` 一致）
    pub fn action_key(&self) -> String {
        match &self.action {
            PlanItemAction::Training { kind, .. } => format!("training:{kind}"),
            PlanItemAction::Review { .. } => "review:".to_string(),
            PlanItemAction::Knowledge { .. } => "knowledge:".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanDay {
    pub id: String,
    pub date: String,
    pub focus: String,
    pub minutes: i64,
    pub items: Vec<PlanItem>,
    pub completed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WeeklyGoal {
    pub id: String,
    pub label: String,
    pub target: f64,
    pub current: f64,
    pub unit: String,
    pub rationale: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdviceAction {
    pub label: String,
    pub training_kind: String,
    pub track: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanAdvice {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub evidence: Vec<String>,
    pub action: AdviceAction,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DifficultyAdjustment {
    pub current: f64,
    pub suggested: f64,
    pub reason: String,
    pub requires_confirmation: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanCompletion {
    pub done: i64,
    pub total: i64,
    pub rate: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyPlan {
    pub id: String,
    pub profile: AbilityProfile,
    pub today: PlanDay,
    pub week: Vec<PlanDay>,
    pub weekly_goals: Vec<WeeklyGoal>,
    pub advice: Vec<PlanAdvice>,
    pub difficulty: DifficultyAdjustment,
    pub completion: PlanCompletion,
    pub generated_at: String,
    pub model: String,
}

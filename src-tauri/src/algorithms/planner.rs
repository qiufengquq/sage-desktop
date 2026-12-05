//! 学习计划生成（对照组：`src/lib/algorithms/planner.ts`）。
//!
//! 纯确定性规则，不接 AI；输入全部来自业务数据，输出即前端契约所需的核心字段。
//! 数据库读取、落库与"知识库为空不生成任务"的产品约束留在 `services/plan_service.rs`。
//!
//! 规则（可逐条核对）：
//!   1. 有到期复习就先复习，时长随到期数量线性增长，上限 15 分钟；
//!   2. 预算的 35% 投给当前最弱的能力轴，形成"专项"；
//!   3. 剩余预算用于新素材（拼写 / 听写）；
//!   4. 预算 ≥ 60 分钟时追加一段口语情景练习；
//!   5. 难度按最近 10 次训练正确率调整，目标区间 75–82%。

use std::collections::HashSet;

use crate::algorithms::ability::AbilityProfile;
use crate::algorithms::util::{clamp, round1};
use crate::models::plan::{DifficultyAdjustment, PlanItem, PlanItemAction, WeeklyGoal};

pub struct PlannerInput<'a> {
    pub level: &'a str,
    pub daily_minutes: i64,
    pub weekly_days: i64,
    pub ability: &'a AbilityProfile,
    pub due_count: i64,
    pub recent_accuracy: Option<i64>,
    pub weekly_minutes: i64,
    pub weekly_active_days: i64,
    pub weekly_new_mastered: i64,
    pub weekly_grammar_correct: i64,
    pub difficulty_override: Option<f64>,
    /// 重新生成时保留今天已完成的任务（按 action 身份匹配）
    pub previous_done: &'a HashSet<String>,
}

#[derive(Debug, Clone)]
pub struct WeakestAxis {
    pub key: String,
    pub label: String,
    pub score: i64,
    pub benchmark: i64,
    pub confidence: String,
}

#[derive(Debug, Clone)]
pub struct PlanCore {
    pub budget: i64,
    pub weakest: WeakestAxis,
    pub items: Vec<PlanItem>,
    pub weekly_goals: Vec<WeeklyGoal>,
    pub difficulty: DifficultyAdjustment,
    pub focus: String,
    pub minutes: i64,
    pub done: i64,
    pub total: i64,
    pub rate: i64,
}

pub fn training_for_axis(axis: &str) -> (&'static str, &'static str) {
    match axis {
        "grammar" => ("error-correction", "grammar"),
        "speaking" => ("shadowing", "speaking"),
        "listening" => ("dictation", "vocabulary"),
        "reading" => ("cloze", "vocabulary"),
        "writing" => ("rewrite", "grammar"),
        _ => ("multiple-choice", "vocabulary"),
    }
}

fn activity_for_axis(axis: &str) -> &'static str {
    match axis {
        "grammar" | "writing" => "grammar",
        "speaking" | "listening" => "speaking",
        _ => "vocabulary",
    }
}

fn weakest_of(profile: &AbilityProfile) -> WeakestAxis {
    let axis = profile
        .axes
        .iter()
        .min_by(|left, right| left.score.cmp(&right.score).then(left.key.cmp(&right.key)))
        .cloned();
    match axis {
        Some(axis) => WeakestAxis {
            key: axis.key,
            label: axis.label,
            score: axis.score,
            benchmark: axis.benchmark,
            confidence: axis.confidence,
        },
        None => WeakestAxis {
            key: "vocabulary".to_string(),
            label: "词汇量".to_string(),
            score: 0,
            benchmark: 0,
            confidence: "estimated".to_string(),
        },
    }
}

fn build_difficulty(input: &PlannerInput<'_>, profile: &AbilityProfile) -> DifficultyAdjustment {
    let baseline = clamp(1.0 + profile.overall as f64 / 25.0, 1.5, 4.5);
    let mut suggested = baseline;
    let reason = match input.recent_accuracy {
        None => "还没有最近训练数据，先按能力画像给出起始难度，完成后会自动调整。".to_string(),
        Some(accuracy) if accuracy > 85 => {
            suggested = baseline + 0.3;
            format!("最近训练正确率 {accuracy}%，高于目标区间 75–82%，可以提高一档。")
        }
        Some(accuracy) if accuracy < 70 => {
            suggested = baseline - 0.3;
            format!("最近训练正确率 {accuracy}%，低于目标区间 75–82%，先降低难度稳住正确率。")
        }
        Some(accuracy) => {
            format!("最近训练正确率 {accuracy}%，处于目标区间 75–82%，保持当前难度。")
        }
    };

    let suggested = round1(clamp(suggested, 1.0, 5.0));
    let current = round1(input.difficulty_override.unwrap_or(suggested));
    DifficultyAdjustment {
        current,
        suggested,
        reason,
        requires_confirmation: input.difficulty_override.is_none(),
    }
}

fn build_weekly_goals(input: &PlannerInput<'_>) -> Vec<WeeklyGoal> {
    vec![
        WeeklyGoal {
            id: "wg_minutes".to_string(),
            label: "本周学习时长".to_string(),
            target: (input.daily_minutes * input.weekly_days) as f64,
            current: input.weekly_minutes as f64,
            unit: "分钟".to_string(),
            rationale: format!(
                "每日 {} 分钟 × 每周 {} 天。",
                input.daily_minutes, input.weekly_days
            ),
        },
        WeeklyGoal {
            id: "wg_days".to_string(),
            label: "本周学习天数".to_string(),
            target: input.weekly_days as f64,
            current: input.weekly_active_days as f64,
            unit: "天".to_string(),
            rationale: format!("按你设置的每周 {} 天目标。", input.weekly_days),
        },
        WeeklyGoal {
            id: "wg_words".to_string(),
            label: "新掌握词汇".to_string(),
            target: f64::max(8.0, (input.daily_minutes as f64 / 5.0).round()),
            current: input.weekly_new_mastered as f64,
            unit: "词".to_string(),
            rationale: format!("以每日 {} 分钟推算的新增速度。", input.daily_minutes),
        },
        WeeklyGoal {
            id: "wg_items".to_string(),
            label: "语法题正确数".to_string(),
            target: 40.0,
            current: input.weekly_grammar_correct as f64,
            unit: "题".to_string(),
            rationale: "把语法准确度推高一档所需的最小练习量。".to_string(),
        },
    ]
}

pub fn build_plan_core(input: &PlannerInput<'_>) -> PlanCore {
    let profile = input.ability;
    let budget = input.daily_minutes.clamp(10, 120);
    let weakest = weakest_of(profile);
    let (kind, track) = training_for_axis(&weakest.key);
    let mut items: Vec<PlanItem> = Vec::new();

    let mut used = 0i64;
    if input.due_count > 0 {
        let minutes = ((input.due_count as f64 * 0.6).round() as i64).clamp(5, 15);
        used += minutes;
        items.push(PlanItem {
            id: "review".to_string(),
            title: format!("复习到期知识 {} 项", input.due_count),
            activity: "review".to_string(),
            minutes,
            action: PlanItemAction::Review { entity_id: None },
            done: false,
            status: "pending".to_string(),
            xp: minutes * 2 + 6,
            reason: format!(
                "复习队列里有 {} 项已到复习时间，逾期越久重学成本越高。",
                input.due_count
            ),
        });
    }

    let focus_minutes = ((budget as f64 * 0.35).round() as i64).clamp(6, 20);
    used += focus_minutes;
    items.push(PlanItem {
        id: "focus".to_string(),
        title: format!("弱点专项 · {}", weakest.label),
        activity: activity_for_axis(&weakest.key).to_string(),
        minutes: focus_minutes,
        action: PlanItemAction::Training {
            kind: kind.to_string(),
            track: track.to_string(),
        },
        done: false,
        status: "pending".to_string(),
        xp: focus_minutes * 3,
        reason: format!(
            "{}当前 {} 分，是六项能力中最低的一项（{}）。",
            weakest.label,
            weakest.score,
            if weakest.confidence == "measured" {
                "测评结果"
            } else {
                "训练表现估算"
            }
        ),
    });

    let remaining = budget - used;
    if remaining >= 5 {
        let minutes = remaining.min(20);
        items.push(PlanItem {
            id: "new".to_string(),
            title: "新素材 · 拼写与听写".to_string(),
            activity: "vocabulary".to_string(),
            minutes,
            action: PlanItemAction::Training {
                kind: if input.level >= "B2" {
                    "dictation".to_string()
                } else {
                    "spelling".to_string()
                },
                track: "vocabulary".to_string(),
            },
            done: false,
            status: "pending".to_string(),
            xp: minutes * 3,
            reason: format!(
                "按每日 {} 分钟的目标，剩余 {} 分钟用于巩固新词。",
                input.daily_minutes, minutes
            ),
        });
    } else if budget >= 60 {
        items.push(PlanItem {
            id: "speaking".to_string(),
            title: "口语 · 情景对话".to_string(),
            activity: "speaking".to_string(),
            minutes: 8,
            action: PlanItemAction::Training {
                kind: "roleplay".to_string(),
                track: "speaking".to_string(),
            },
            done: false,
            status: "pending".to_string(),
            xp: 24,
            reason: "本次预算较高，追加一段低频高价值的输出练习。".to_string(),
        });
    }

    for item in &mut items {
        if input.previous_done.contains(&item.action_key()) {
            item.done = true;
            item.status = "done".to_string();
        }
    }

    let minutes: i64 = items.iter().map(|item| item.minutes).sum();
    let done = items.iter().filter(|item| item.done).count() as i64;
    let total = items.len() as i64;
    let focus = if input.due_count > 0 {
        format!("{} + 到期复习 {} 项", weakest.label, input.due_count)
    } else {
        weakest.label.clone()
    };

    PlanCore {
        budget,
        weakest,
        items,
        weekly_goals: build_weekly_goals(input),
        difficulty: build_difficulty(input, profile),
        focus,
        minutes,
        done,
        total,
        rate: if total == 0 {
            0
        } else {
            ((done as f64 / total as f64) * 100.0).round() as i64
        },
    }
}

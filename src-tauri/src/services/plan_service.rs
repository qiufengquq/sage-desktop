//! 学习计划：从数据库生成、持久化、读取与勾选。
//!
//! 规则与 `src/lib/algorithms/planner.ts` 保持一致（确定性、可逐条追溯）：
//!   1. 有到期复习先复习；
//!   2. 35% 预算投给最弱能力轴；
//!   3. 剩余预算给新素材（预算 ≥ 60 分钟追加口语）；
//!   4. 难度按最近 10 次训练正确率调整，目标区间 75–82%。
//!
//! 唯一新增的约束：知识库为空时不再生成任何任务，直接返回空计划 ——
//! 没有内容就没有可执行的任务，避免展示与实际数据无关的条目。

use std::collections::HashSet;

use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, SecondsFormat, TimeZone, Utc};
use rusqlite::{params, Connection};

use crate::algorithms::ability::{self, AbilityProfile, AssessmentSummary};
use crate::database::now_iso;
use crate::error::{AppError, AppResult};
use crate::models::plan::*;
use crate::models::state::EntityState;
use crate::repositories::{assessment_repository, state_repository, user_repository};

const MODEL: &str = "sage-planner-v1 (rule-based)";

fn clamp_f(value: f64, low: f64, high: f64) -> f64 {
    value.max(low).min(high)
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn iso_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

fn parse_utc(value: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.with_timezone(&Utc))
}

fn local_bound(date: NaiveDate) -> String {
    date.and_hms_opt(0, 0, 0)
        .and_then(|naive| Local.from_local_datetime(&naive).single())
        .map(|time| time.with_timezone(&Utc).to_rfc3339_opts(SecondsFormat::Millis, true))
        .unwrap_or_else(|| format!("{}T00:00:00.000Z", iso_date(date)))
}

fn start_of_week(date: NaiveDate) -> NaiveDate {
    date - Duration::days(i64::from(date.weekday().num_days_from_monday()))
}

struct PlanInputs {
    profile: crate::models::user::UserProfile,
    states: Vec<EntityState>,
    due_count: i64,
    recent_accuracy: Option<i64>,
    weekly_minutes: i64,
    weekly_active_days: i64,
    weekly_new_mastered: i64,
    weekly_grammar_correct: i64,
    difficulty_override: Option<f64>,
    assessments: Vec<AssessmentSummary>,
    kind_totals: Vec<(String, i64, i64)>,
}

fn collect_inputs(conn: &Connection, now: DateTime<Local>) -> AppResult<PlanInputs> {
    let profile = user_repository::profile_get(conn)?;
    let states = state_repository::load_all(conn)?;
    let assessments = assessment_repository::assessment_summaries(conn)?;
    let now_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let due_count = state_repository::count_due(conn, &now_at)?;

    let mut kind_stmt = conn.prepare(
        "SELECT kind, COALESCE(SUM(correct), 0), COALESCE(SUM(total), 0)
           FROM training_kind_scores
          GROUP BY kind",
    )?;
    let kind_totals = kind_stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<Result<Vec<(String, i64, i64)>, _>>()?;

    let mut recent_stmt = conn.prepare(
        "SELECT accuracy FROM training_sessions ORDER BY finished_at DESC, id DESC LIMIT 10",
    )?;
    let accuracies = recent_stmt
        .query_map([], |row| row.get::<_, i64>(0))?
        .collect::<Result<Vec<i64>, _>>()?;
    let recent_accuracy = if accuracies.is_empty() {
        None
    } else {
        Some((accuracies.iter().sum::<i64>() as f64 / accuracies.len() as f64).round() as i64)
    };

    let week_start = start_of_week(now.date_naive());
    let week_bound = local_bound(week_start);

    let mut weekly_minutes = 0i64;
    let mut active_dates: HashSet<NaiveDate> = HashSet::new();

    let mut session_stmt = conn.prepare(
        "SELECT minutes, finished_at FROM training_sessions WHERE finished_at >= ?1",
    )?;
    let sessions = session_stmt
        .query_map([&week_bound], |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<(i64, String)>, _>>()?;
    for (minutes, finished_at) in &sessions {
        weekly_minutes += minutes;
        if let Some(at) = parse_utc(finished_at) {
            active_dates.insert(at.with_timezone(&Local).date_naive());
        }
    }

    let mut review_stmt = conn.prepare("SELECT at FROM review_logs WHERE at >= ?1")?;
    let review_ats = review_stmt
        .query_map([&week_bound], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<String>, _>>()?;
    // 与前端一致：一次复习按 0.5 分钟计入学习时长
    weekly_minutes += ((review_ats.len() as f64) * 0.5).round() as i64;
    for at in &review_ats {
        if let Some(time) = parse_utc(at) {
            active_dates.insert(time.with_timezone(&Local).date_naive());
        }
    }

    let weekly_new_mastered = states
        .iter()
        .filter(|state| {
            state.state == "mastered"
                && state
                    .last_reviewed_at
                    .as_deref()
                    .and_then(parse_utc)
                    .map(|at| at.with_timezone(&Local).date_naive() >= week_start)
                    .unwrap_or(false)
        })
        .count() as i64;

    let weekly_grammar_correct: i64 = conn.query_row(
        "SELECT COALESCE(SUM(k.correct), 0)
           FROM training_kind_scores k
           JOIN training_sessions s ON s.id = k.session_id
          WHERE s.track = 'grammar' AND s.finished_at >= ?1",
        [&week_bound],
        |row| row.get(0),
    )?;

    let difficulty_override: Option<f64> = conn
        .query_row(
            "SELECT difficulty_override FROM study_plans WHERE status = 'active' LIMIT 1",
            [],
            |row| row.get::<_, Option<f64>>(0),
        )
        .unwrap_or(None);

    Ok(PlanInputs {
        profile,
        states,
        due_count,
        recent_accuracy,
        weekly_minutes,
        weekly_active_days: active_dates.len() as i64,
        weekly_new_mastered,
        weekly_grammar_correct,
        difficulty_override,
        assessments,
        kind_totals,
    })
}

fn ability_of(inputs: &PlanInputs, now_iso: &str) -> AbilityProfile {
    ability::build_ability_profile(ability::AbilityInput {
        target_level: &inputs.profile.target_level,
        assessments: &inputs.assessments,
        kind_totals: &inputs.kind_totals,
        states: &inputs.states,
        now_iso,
    })
}

/* --------------------------------- 生成规则 -------------------------------- */

fn training_for_axis(axis: &str) -> (&'static str, &'static str) {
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

fn weakest_of(profile: &AbilityProfile) -> (String, String, i64, i64, String) {
    let axis = profile
        .axes
        .iter()
        .min_by(|left, right| left.score.cmp(&right.score).then(left.key.cmp(&right.key)))
        .cloned();
    match axis {
        Some(axis) => (
            axis.key,
            axis.label,
            axis.score,
            axis.benchmark,
            axis.confidence,
        ),
        None => ("vocabulary".to_string(), "词汇量".to_string(), 0, 0, "estimated".to_string()),
    }
}

fn build_difficulty(
    inputs: &PlanInputs,
    profile: &AbilityProfile,
) -> DifficultyAdjustment {
    let baseline = clamp_f(1.0 + profile.overall as f64 / 25.0, 1.5, 4.5);
    let mut suggested = baseline;
    let reason = match inputs.recent_accuracy {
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

    let suggested = round1(clamp_f(suggested, 1.0, 5.0));
    let current = round1(inputs.difficulty_override.unwrap_or(suggested));
    DifficultyAdjustment {
        current,
        suggested,
        reason,
        requires_confirmation: inputs.difficulty_override.is_none(),
    }
}

fn build_weekly_goals(inputs: &PlanInputs) -> Vec<WeeklyGoal> {
    vec![
        WeeklyGoal {
            id: "wg_minutes".to_string(),
            label: "本周学习时长".to_string(),
            target: (inputs.profile.daily_minutes * inputs.profile.weekly_days) as f64,
            current: inputs.weekly_minutes as f64,
            unit: "分钟".to_string(),
            rationale: format!(
                "每日 {} 分钟 × 每周 {} 天。",
                inputs.profile.daily_minutes, inputs.profile.weekly_days
            ),
        },
        WeeklyGoal {
            id: "wg_days".to_string(),
            label: "本周学习天数".to_string(),
            target: inputs.profile.weekly_days as f64,
            current: inputs.weekly_active_days as f64,
            unit: "天".to_string(),
            rationale: format!("按你设置的每周 {} 天目标。", inputs.profile.weekly_days),
        },
        WeeklyGoal {
            id: "wg_words".to_string(),
            label: "新掌握词汇".to_string(),
            target: f64::max(8.0, (inputs.profile.daily_minutes as f64 / 5.0).round()),
            current: inputs.weekly_new_mastered as f64,
            unit: "词".to_string(),
            rationale: format!("以每日 {} 分钟推算的新增速度。", inputs.profile.daily_minutes),
        },
        WeeklyGoal {
            id: "wg_items".to_string(),
            label: "语法题正确数".to_string(),
            target: 40.0,
            current: inputs.weekly_grammar_correct as f64,
            unit: "题".to_string(),
            rationale: "把语法准确度推高一档所需的最小练习量。".to_string(),
        },
    ]
}

fn build_advice(
    inputs: &PlanInputs,
    weakest: &(String, String, i64, i64, String),
) -> Vec<PlanAdvice> {
    if inputs.states.is_empty() {
        return Vec::new();
    }
    let mut advice = Vec::new();
    let (axis_key, axis_label, axis_score, axis_benchmark, axis_confidence) = weakest.clone();
    let (kind, track) = training_for_axis(&axis_key);

    if inputs.due_count > 0 {
        advice.push(PlanAdvice {
            id: "adv_review".to_string(),
            kind: "vocabulary".to_string(),
            title: "先清到期，再学新内容".to_string(),
            body: format!(
                "复习队列有 {} 项已到期。先复习再学新词，能避免学了新的、忘了旧的。",
                inputs.due_count
            ),
            evidence: vec![
                format!("到期条目 {} 项", inputs.due_count),
                "来源：entity_states.due_at".to_string(),
            ],
            action: AdviceAction {
                label: "开始复习".to_string(),
                training_kind: "multiple-choice".to_string(),
                track: "vocabulary".to_string(),
            },
        });
    }

    advice.push(PlanAdvice {
        id: "adv_weakest".to_string(),
        kind: if axis_key == "speaking" {
            "speaking".to_string()
        } else if axis_key == "grammar" {
            "grammar".to_string()
        } else {
            "vocabulary".to_string()
        },
        title: format!("把最短的一块补上：{axis_label}"),
        body: format!(
            "{axis_label}当前 {axis_score} 分，与参考均值差 {} 分。先做一组针对性训练，比漫无目的地刷题有效。",
            axis_benchmark - axis_score
        ),
        evidence: vec![
            format!(
                "来源：{}",
                if axis_confidence == "measured" { "测评结果" } else { "训练表现估算" }
            ),
            format!("参考均值 {axis_benchmark} 分，当前 {axis_score} 分"),
        ],
        action: AdviceAction {
            label: format!("训练{axis_label}"),
            training_kind: kind.to_string(),
            track: track.to_string(),
        },
    });

    let (title, body) = match inputs.recent_accuracy {
        None => (
            "先用一组训练校准难度",
            "还没有足够的训练记录，完成一组训练后系统会自动给出难度建议。".to_string(),
        ),
        Some(accuracy) if accuracy > 85 => (
            "该提高难度了",
            format!("最近 10 次训练正确率 {accuracy}%，目标区间是 75–82%。"),
        ),
        Some(accuracy) if accuracy < 70 => (
            "先把正确率稳住",
            format!("最近 10 次训练正确率 {accuracy}%，低于目标区间 75–82%。"),
        ),
        Some(accuracy) => (
            "保持节奏，逐步加量",
            format!("最近 10 次训练正确率 {accuracy}%，处于目标区间 75–82%。"),
        ),
    };
    advice.push(PlanAdvice {
        id: "adv_difficulty".to_string(),
        kind: "grammar".to_string(),
        title: title.to_string(),
        body,
        evidence: vec![match inputs.recent_accuracy {
            Some(accuracy) => format!("最近正确率 {accuracy}%"),
            None => "训练记录：0 次".to_string(),
        }],
        action: AdviceAction {
            label: "去训练".to_string(),
            training_kind: if inputs.recent_accuracy.map(|v| v > 85).unwrap_or(false) {
                "rewrite".to_string()
            } else {
                "multiple-choice".to_string()
            },
            track: if inputs.recent_accuracy.map(|v| v > 85).unwrap_or(false) {
                "grammar".to_string()
            } else {
                "vocabulary".to_string()
            },
        },
    });

    advice
}

fn generate(
    inputs: &PlanInputs,
    profile: &AbilityProfile,
    previous_done: &HashSet<String>,
    now: DateTime<Local>,
) -> StudyPlan {
    let today = iso_date(now.date_naive());
    let budget = inputs.profile.daily_minutes.clamp(10, 120);
    let weakest = weakest_of(profile);
    let (axis_key, axis_label, axis_score, _, axis_confidence) = weakest.clone();
    let (kind, track) = training_for_axis(&axis_key);

    let mut items: Vec<PlanItem> = Vec::new();

    if !inputs.states.is_empty() {
        let mut used = 0i64;

        if inputs.due_count > 0 {
            let minutes = ((inputs.due_count as f64 * 0.6).round() as i64).clamp(5, 15);
            used += minutes;
            items.push(PlanItem {
                id: "review".to_string(),
                title: format!("复习到期知识 {} 项", inputs.due_count),
                activity: "review".to_string(),
                minutes,
                action: PlanItemAction::Review { entity_id: None },
                done: false,
                status: "pending".to_string(),
                xp: minutes * 2 + 6,
                reason: format!(
                    "复习队列里有 {} 项已到复习时间，逾期越久重学成本越高。",
                    inputs.due_count
                ),
            });
        }

        let focus_minutes = ((budget as f64 * 0.35).round() as i64).clamp(6, 20);
        used += focus_minutes;
        items.push(PlanItem {
            id: "focus".to_string(),
            title: format!("弱点专项 · {axis_label}"),
            activity: activity_for_axis(&axis_key).to_string(),
            minutes: focus_minutes,
            action: PlanItemAction::Training {
                kind: kind.to_string(),
                track: track.to_string(),
            },
            done: false,
            status: "pending".to_string(),
            xp: focus_minutes * 3,
            reason: format!(
                "{axis_label}当前 {axis_score} 分，是六项能力中最低的一项（{}）。",
                if axis_confidence == "measured" { "测评结果" } else { "训练表现估算" }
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
                    kind: if inputs.profile.level.as_str() >= "B2" {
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
                    inputs.profile.daily_minutes, minutes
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
    }

    // 重新生成时保留今天已完成的任务
    for item in &mut items {
        if previous_done.contains(&item.action_key()) {
            item.done = true;
            item.status = "done".to_string();
        }
    }

    let minutes: i64 = items.iter().map(|item| item.minutes).sum();
    let done = items.iter().filter(|item| item.done).count() as i64;
    let total = items.len() as i64;
    let focus = if inputs.states.is_empty() {
        "知识库为空：先补充内容再生成计划".to_string()
    } else if inputs.due_count > 0 {
        format!("{axis_label} + 到期复习 {} 项", inputs.due_count)
    } else {
        axis_label.clone()
    };

    let today_plan = PlanDay {
        id: format!("pd_{today}"),
        date: today.clone(),
        focus: focus.clone(),
        minutes,
        items,
        completed: done == total && total > 0,
    };

    let week = (0..7)
        .map(|index| {
            let date = iso_date(now.date_naive() + Duration::days(index));
            PlanDay {
                id: format!("pd_{date}"),
                date,
                focus: if index == 0 {
                    focus.clone()
                } else {
                    format!("{axis_label} · 待当天生成")
                },
                minutes: if index == 0 { minutes } else { budget },
                items: if index == 0 {
                    today_plan.items.clone()
                } else {
                    Vec::new()
                },
                completed: false,
            }
        })
        .collect();

    StudyPlan {
        id: format!("plan_{today}"),
        profile: profile.clone(),
        today: today_plan,
        week,
        weekly_goals: build_weekly_goals(inputs),
        advice: build_advice(inputs, &weakest),
        difficulty: build_difficulty(inputs, profile),
        completion: PlanCompletion {
            done,
            total,
            rate: if total == 0 {
                0
            } else {
                ((done as f64 / total as f64) * 100.0).round() as i64
            },
        },
        generated_at: now.to_rfc3339_opts(SecondsFormat::Millis, true),
        model: MODEL.to_string(),
    }
}

/* ---------------------------------- 持久化 --------------------------------- */

fn persist(conn: &Connection, plan: &StudyPlan, reason: &str) -> AppResult<()> {
    let now = now_iso();
    conn.execute(
        "UPDATE study_plans SET status = 'superseded', superseded_at = ?1 WHERE status = 'active'",
        [&now],
    )?;
    let revision: i64 = conn.query_row(
        "SELECT COALESCE(MAX(revision), 0) + 1 FROM study_plans",
        [],
        |row| row.get(0),
    )?;
    // 同一天可能多次生成：主键带上修订号，避免与历史记录冲突
    let plan_id = format!("{}_{}", plan.id, revision);
    let override_value = if plan.difficulty.requires_confirmation {
        None
    } else {
        Some(plan.difficulty.current)
    };

    conn.execute(
        "INSERT INTO study_plans
           (id, revision, status, generated_by, generated_at, model,
            difficulty_current, difficulty_suggested, difficulty_reason,
            difficulty_requires_confirmation, difficulty_override, created_at)
         VALUES (?1, ?2, 'active', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?4)",
        params![
            plan_id,
            revision,
            reason,
            plan.generated_at,
            plan.model,
            plan.difficulty.current,
            plan.difficulty.suggested,
            plan.difficulty.reason,
            if plan.difficulty.requires_confirmation { 1 } else { 0 },
            override_value,
        ],
    )?;

    for day in &plan.week {
        let day_id = format!("{plan_id}_{}", day.id);
        conn.execute(
            "INSERT INTO plan_days(id, plan_id, date, focus) VALUES (?1, ?2, ?3, ?4)",
            params![day_id, plan_id, day.date, day.focus],
        )?;
        for (index, item) in day.items.iter().enumerate() {
            let item_id = format!("{day_id}__{}", item.id);
            let (action_type, action_kind, action_track, action_entity) = match &item.action {
                PlanItemAction::Review { entity_id } => ("review", None, None, entity_id.clone()),
                PlanItemAction::Training { kind, track } => {
                    ("training", Some(kind.clone()), Some(track.clone()), None)
                }
                PlanItemAction::Knowledge { entity_id } => {
                    ("knowledge", None, None, Some(entity_id.clone()))
                }
            };
            conn.execute(
                "INSERT INTO plan_items
                   (id, plan_day_id, sort_order, title, activity, minutes, xp, reason,
                    status, action_type, action_kind, action_track, action_entity_id)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                params![
                    item_id,
                    day_id,
                    index as i64,
                    item.title,
                    item.activity,
                    item.minutes,
                    item.xp,
                    item.reason,
                    item.status,
                    action_type,
                    action_kind,
                    action_track,
                    action_entity,
                ],
            )?;
        }
    }

    for (index, goal) in plan.weekly_goals.iter().enumerate() {
        conn.execute(
            "INSERT INTO plan_weekly_goals(id, plan_id, sort_order, label, target, current, unit, rationale)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                format!("{plan_id}_{}", goal.id),
                plan_id,
                index as i64,
                goal.label,
                goal.target,
                goal.current,
                goal.unit,
                goal.rationale,
            ],
        )?;
    }

    for (index, advice) in plan.advice.iter().enumerate() {
        conn.execute(
            "INSERT INTO plan_advice
               (id, plan_id, sort_order, kind, title, body, evidence_json,
                action_label, action_kind, action_track)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                format!("{plan_id}_{}", advice.id),
                plan_id,
                index as i64,
                advice.kind,
                advice.title,
                advice.body,
                serde_json::to_string(&advice.evidence).unwrap_or_else(|_| "[]".to_string()),
                advice.action.label,
                advice.action.training_kind,
                advice.action.track,
            ],
        )?;
    }

    Ok(())
}

/* ---------------------------------- 读取 ---------------------------------- */

fn load_active(conn: &Connection, now: DateTime<Local>) -> AppResult<Option<StudyPlan>> {
    let row = conn
        .query_row(
            "SELECT id, generated_at, model, difficulty_current, difficulty_suggested,
                    difficulty_reason, difficulty_requires_confirmation, difficulty_override
               FROM study_plans WHERE status = 'active' LIMIT 1",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, f64>(3)?,
                    row.get::<_, f64>(4)?,
                    row.get::<_, String>(5)?,
                    row.get::<_, i64>(6)?,
                    row.get::<_, Option<f64>>(7)?,
                ))
            },
        )
        .ok();

    let Some((
        plan_id,
        generated_at,
        model,
        difficulty_current,
        suggested,
        reason,
        requires_confirmation,
        override_value,
    )) = row
    else {
        return Ok(None);
    };

    let mut day_stmt = conn.prepare(
        "SELECT id, date, focus FROM plan_days WHERE plan_id = ?1 ORDER BY date",
    )?;
    let days = day_stmt
        .query_map([&plan_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<(String, String, String)>, _>>()?;

    let mut week: Vec<PlanDay> = Vec::new();
    for (day_id, date, focus) in days {
        let mut item_stmt = conn.prepare(
            "SELECT id, title, activity, minutes, xp, reason, status,
                    action_type, action_kind, action_track, action_entity_id
               FROM plan_items WHERE plan_day_id = ?1 ORDER BY sort_order",
        )?;
        let items = item_stmt
            .query_map([&day_id], |row| {
                let action_type: String = row.get(7)?;
                let action_kind: Option<String> = row.get(8)?;
                let action_track: Option<String> = row.get(9)?;
                let action_entity: Option<String> = row.get(10)?;
                let action = match action_type.as_str() {
                    "training" => PlanItemAction::Training {
                        kind: action_kind.unwrap_or_default(),
                        track: action_track.unwrap_or_default(),
                    },
                    "knowledge" => PlanItemAction::Knowledge {
                        entity_id: action_entity.unwrap_or_default(),
                    },
                    _ => PlanItemAction::Review {
                        entity_id: action_entity,
                    },
                };
                let status: String = row.get(6)?;
                Ok(PlanItem {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    activity: row.get(2)?,
                    minutes: row.get(3)?,
                    xp: row.get(4)?,
                    reason: row.get(5)?,
                    done: status == "done",
                    status,
                    action,
                })
            })?
            .collect::<Result<Vec<PlanItem>, _>>()?;
        let minutes = items.iter().map(|item| item.minutes).sum();
        let done = items.iter().filter(|item| item.done).count() as i64;
        let total = items.len() as i64;
        week.push(PlanDay {
            id: day_id,
            date,
            focus,
            minutes,
            items,
            completed: total > 0 && done == total,
        });
    }

    let today_date = iso_date(now.date_naive());
    let Some(position) = week.iter().position(|day| day.date == today_date) else {
        return Ok(None);
    };
    let today = week[position].clone();

    let mut goal_stmt = conn.prepare(
        "SELECT label, target, current, unit, rationale
           FROM plan_weekly_goals WHERE plan_id = ?1 ORDER BY sort_order",
    )?;
    let weekly_goals = goal_stmt
        .query_map([&plan_id], |row| {
            Ok(WeeklyGoal {
                id: String::new(),
                label: row.get(0)?,
                target: row.get(1)?,
                current: row.get(2)?,
                unit: row.get(3)?,
                rationale: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<WeeklyGoal>, _>>()?;

    let mut advice_stmt = conn.prepare(
        "SELECT id, kind, title, body, evidence_json, action_label, action_kind, action_track
           FROM plan_advice WHERE plan_id = ?1 ORDER BY sort_order",
    )?;
    let advice = advice_stmt
        .query_map([&plan_id], |row| {
            let evidence_json: String = row.get(4)?;
            Ok(PlanAdvice {
                id: row.get(0)?,
                kind: row.get(1)?,
                title: row.get(2)?,
                body: row.get(3)?,
                evidence: serde_json::from_str(&evidence_json).unwrap_or_default(),
                action: AdviceAction {
                    label: row.get(5)?,
                    training_kind: row.get(6)?,
                    track: row.get(7)?,
                },
            })
        })?
        .collect::<Result<Vec<PlanAdvice>, _>>()?;

    let inputs = collect_inputs(conn, now)?;
    let now_iso = now.to_rfc3339_opts(SecondsFormat::Millis, true);
    let profile = ability_of(&inputs, &now_iso);
    let done = today.items.iter().filter(|item| item.done).count() as i64;
    let total = today.items.len() as i64;
    let current = override_value.unwrap_or(difficulty_current);

    Ok(Some(StudyPlan {
        id: plan_id,
        profile,
        today,
        week,
        weekly_goals,
        advice,
        difficulty: DifficultyAdjustment {
            current: round1(current),
            suggested,
            reason,
            requires_confirmation: requires_confirmation == 1,
        },
        completion: PlanCompletion {
            done,
            total,
            rate: if total == 0 {
                0
            } else {
                ((done as f64 / total as f64) * 100.0).round() as i64
            },
        },
        generated_at,
        model,
    }))
}

/* ---------------------------------- 对外 ---------------------------------- */

pub fn get_plan(conn: &Connection, now: DateTime<Local>) -> AppResult<StudyPlan> {
    match load_active(conn, now)? {
        Some(plan) => Ok(plan),
        None => regenerate(conn, now, "seed"),
    }
}

pub fn regenerate(conn: &Connection, now: DateTime<Local>, reason: &str) -> AppResult<StudyPlan> {
    // 保留今天已完成的任务
    let previous_done: HashSet<String> = {
        let mut stmt = conn.prepare(
            "SELECT i.action_type, i.action_kind
               FROM plan_items i
               JOIN plan_days d ON d.id = i.plan_day_id
               JOIN study_plans p ON p.id = d.plan_id
              WHERE p.status = 'active' AND i.status = 'done' AND d.date = ?1",
        )?;
        let rows = stmt
            .query_map([iso_date(now.date_naive())], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })?
            .collect::<Result<Vec<(String, Option<String>)>, _>>()?;
        rows.into_iter()
            .map(|(action_type, kind)| {
                if action_type == "training" {
                    format!("training:{}", kind.unwrap_or_default())
                } else {
                    format!("{action_type}:")
                }
            })
            .collect()
    };

    let inputs = collect_inputs(conn, now)?;
    let now_iso = now.to_rfc3339_opts(SecondsFormat::Millis, true);
    let profile = ability_of(&inputs, &now_iso);
    let plan = generate(&inputs, &profile, &previous_done, now);
    persist(conn, &plan, reason)?;

    // 重新从库里读，确保返回的 id 与落库一致
    load_active(conn, now)?.ok_or_else(|| AppError::internal("计划写入后读取失败"))
}

pub fn apply_difficulty(
    conn: &Connection,
    level: f64,
    now: DateTime<Local>,
) -> AppResult<StudyPlan> {
    if !(1.0..=5.0).contains(&level) {
        return Err(AppError::invalid("难度必须在 1 到 5 之间"));
    }
    let updated = conn.execute(
        "UPDATE study_plans SET difficulty_override = ?1, difficulty_current = ?1,
                difficulty_requires_confirmation = 0
          WHERE status = 'active'",
        [level],
    )?;
    if updated == 0 {
        regenerate(conn, now, "regenerate")?;
    }
    load_active(conn, now)?.ok_or_else(|| AppError::internal("计划不存在"))
}

pub fn toggle_item(
    conn: &Connection,
    item_id: &str,
    now: DateTime<Local>,
) -> AppResult<Vec<PlanItem>> {
    let (status, day_id): (String, String) = conn
        .query_row(
            "SELECT status, plan_day_id FROM plan_items WHERE id = ?1",
            [item_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| AppError::invalid("计划项不存在"))?;

    let next = if status == "done" { "pending" } else { "done" };
    conn.execute(
        "UPDATE plan_items SET status = ?1 WHERE id = ?2",
        params![next, item_id],
    )?;

    let plan = load_active(conn, now)?;
    let Some(plan) = plan else {
        return Ok(Vec::new());
    };
    if plan.today.id == day_id {
        return Ok(plan.today.items);
    }
    Ok(plan
        .week
        .into_iter()
        .find(|day| day.id == day_id)
        .map(|day| day.items)
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;

    fn seed_content(conn: &Connection) {
        conn.execute(
            "INSERT INTO entities(id, kind, difficulty, level, created_at, updated_at)
             VALUES ('w_plan', 'word', 3, 'B1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [],
        )
        .expect("entity");
        conn.execute(
            "INSERT INTO entity_states(entity_id, kind, mastery, strength, state,
                review_count, lapse_count, ease, repetition, interval_days,
                due_at, last_reviewed_at, updated_at)
             VALUES ('w_plan', 'word', 20, 0.2, 'learning', 1, 0, 2.5, 0, 0,
                '2026-01-01T00:00:00.000Z', '2025-12-30T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
            [],
        )
        .expect("state");
    }

    #[test]
    fn empty_knowledge_base_generates_no_tasks() {
        let db = Database::open_in_memory().expect("open");
        db.with_tx(|tx| {
            user_repository::ensure_seeded(tx)?;
            let now = Local::now();
            let plan = get_plan(tx, now)?;
            assert!(plan.today.items.is_empty(), "没有内容就不应该生成任务");
            assert_eq!(plan.completion.total, 0);
            assert!(plan.advice.is_empty());
            assert!(plan.today.focus.contains("知识库为空"));

            // 第二次读取应复用已落库的计划，而不是反复生成
            let again = get_plan(tx, now)?;
            assert_eq!(again.id, plan.id);
            Ok(())
        })
        .expect("empty plan");
    }

    #[test]
    fn plan_items_follow_due_queue_and_toggle_persists() {
        let db = Database::open_in_memory().expect("open");
        db.with_tx(|tx| {
            user_repository::ensure_seeded(tx)?;
            seed_content(tx);
            let now = Local::now();
            let plan = regenerate(tx, now, "regenerate")?;
            assert!(!plan.today.items.is_empty());
            assert_eq!(plan.today.items[0].activity, "review", "有到期项时先复习");

            let first = plan.today.items[0].clone();
            assert!(!first.done);
            let items = toggle_item(tx, &first.id, now)?;
            let updated = items.iter().find(|item| item.id == first.id).expect("找到计划项");
            assert!(updated.done);
            assert_eq!(updated.status, "done");

            let reloaded = get_plan(tx, now)?;
            assert!(
                reloaded.today.items.iter().any(|item| item.id == first.id && item.done),
                "勾选状态必须落库"
            );
            assert_eq!(reloaded.completion.done, 1);
            Ok(())
        })
        .expect("plan flow");
    }

    #[test]
    fn apply_difficulty_is_persisted_and_bounded() {
        let db = Database::open_in_memory().expect("open");
        db.with_tx(|tx| {
            user_repository::ensure_seeded(tx)?;
            seed_content(tx);
            let now = Local::now();
            regenerate(tx, now, "regenerate")?;

            let plan = apply_difficulty(tx, 4.2, now)?;
            assert_eq!(plan.difficulty.current, 4.2);
            assert!(!plan.difficulty.requires_confirmation);

            assert!(apply_difficulty(tx, 9.0, now).is_err(), "越界难度应被拒绝");
            Ok(())
        })
        .expect("difficulty");
    }
}

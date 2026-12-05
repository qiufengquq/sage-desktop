//! 双端一致性测试。
//!
//! 用例由 `scripts/gen-parity.mjs` 用 TS 实现（对照基准）生成，
//! 这里逐条验证 Rust 实现。只要两侧行为分叉，本测试立即失败。

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, NaiveDate};
use sage_lib::algorithms::{ability, grading, mastery, planner, selection, srs, stats, xp};
use sage_lib::models::exercise::{Exercise, ExercisePrompt};
use sage_lib::models::plan::PlanItemAction;
use sage_lib::models::state::EntityState;
use serde_json::{json, Map, Value as Json};

const FIXTURE: &str = include_str!("../../tests/fixtures/parity/algorithms.json");

fn fixture() -> Json {
    serde_json::from_str(FIXTURE).expect("对照用例文件必须是合法 JSON")
}

fn ms(iso: &str) -> i64 {
    DateTime::parse_from_rfc3339(iso)
        .expect("时间格式")
        .timestamp_millis()
}

fn approx(actual: f64, expected: f64, label: &str) {
    assert!(
        (actual - expected).abs() < 1e-9,
        "{label} 不一致：rust={actual} ts={expected}"
    );
}

fn num(value: &Json, key: &str) -> f64 {
    value
        .get(key)
        .and_then(Json::as_f64)
        .unwrap_or_else(|| panic!("缺少数字字段 {key}"))
}

fn int(value: &Json, key: &str) -> i64 {
    value
        .get(key)
        .and_then(Json::as_i64)
        .unwrap_or_else(|| panic!("缺少整数字段 {key}"))
}

#[test]
fn grading_matches_typescript() {
    let data = fixture();
    let cases = data["grading"].as_array().expect("grading 数组");

    for (index, case) in cases.iter().enumerate() {
        let kind = case["kind"].as_str().expect("kind");
        let payload = &case["payload"];
        let value = &case["value"];
        let expect = &case["expect"];

        let actual = grading::score_answer(kind, payload, value);
        let label = format!("grading[{index}] {kind}");

        assert_eq!(
            actual.correct,
            expect["correct"].as_bool().expect("correct"),
            "{label} 的 correct 不一致"
        );
        approx(
            actual.partial,
            num(expect, "partial"),
            &format!("{label}.partial"),
        );
    }
}

#[test]
fn mastery_matches_typescript() {
    let data = fixture();
    let cases = data["mastery"].as_array().expect("mastery 数组");

    for (index, case) in cases.iter().enumerate() {
        let snapshot = &case["snapshot"];
        let input = mastery::Snapshot {
            mastery: num(snapshot, "mastery"),
            strength: num(snapshot, "strength"),
            state: snapshot["state"].as_str().unwrap_or("new").to_string(),
            review_count: int(snapshot, "reviewCount"),
            lapse_count: int(snapshot, "lapseCount"),
            last_reviewed_at: snapshot["lastReviewedAt"].as_str().map(str::to_string),
        };

        let now = ms(case["now"].as_str().expect("now"));
        let actual = mastery::update_mastery(
            &input,
            num(case, "partialScore"),
            num(case, "difficulty"),
            now,
        );
        let expect = &case["expect"];
        let label = format!("mastery[{index}]");

        approx(
            actual.previous,
            num(expect, "previous"),
            &format!("{label}.previous"),
        );
        approx(actual.next, num(expect, "next"), &format!("{label}.next"));
        approx(
            actual.delta,
            num(expect, "delta"),
            &format!("{label}.delta"),
        );
        approx(
            actual.strength,
            num(expect, "strength"),
            &format!("{label}.strength"),
        );
        assert_eq!(
            actual.state,
            expect["state"].as_str().expect("state"),
            "{label}.state"
        );
        assert_eq!(
            actual.review_count,
            int(expect, "reviewCount"),
            "{label}.reviewCount"
        );
        assert_eq!(
            actual.lapse_count,
            int(expect, "lapseCount"),
            "{label}.lapseCount"
        );
        assert_eq!(
            actual.lapsed,
            expect["lapsed"].as_bool().expect("lapsed"),
            "{label}.lapsed"
        );
    }
}

#[test]
fn scheduler_matches_typescript() {
    let data = fixture();
    let cases = data["srs"].as_array().expect("srs 数组");

    for (index, case) in cases.iter().enumerate() {
        let state = &case["state"];
        let rating = srs::Rating::parse(case["rating"].as_str().expect("rating")).expect("评分");
        let now = ms(case["now"].as_str().expect("now"));

        let actual = srs::schedule_next(
            srs::SchedulerState {
                ease: num(state, "ease"),
                interval_days: int(state, "intervalDays"),
                repetition: int(state, "repetition"),
                lapse_count: int(state, "lapseCount"),
            },
            rating,
            now,
        );

        let expect = &case["expect"];
        let label = format!("srs[{index}] {}", rating.as_str());

        approx(actual.ease, num(expect, "ease"), &format!("{label}.ease"));
        assert_eq!(
            actual.interval_days,
            int(expect, "intervalDays"),
            "{label}.intervalDays"
        );
        assert_eq!(
            actual.repetition,
            int(expect, "repetition"),
            "{label}.repetition"
        );
        assert_eq!(
            actual.lapse_count,
            int(expect, "lapseCount"),
            "{label}.lapseCount"
        );
        assert_eq!(
            actual.due_at,
            expect["dueAt"].as_str().expect("dueAt"),
            "{label}.dueAt"
        );
    }
}

#[test]
fn xp_matches_typescript() {
    let data = fixture();

    for case in data["xp"].as_array().expect("xp 数组") {
        let total = int(case, "total");
        let actual = xp::level_from_xp(total);
        let expect = &case["expect"];
        let label = format!("xp[{total}]");

        assert_eq!(actual.level, int(expect, "level"), "{label}.level");
        assert_eq!(actual.current, int(expect, "current"), "{label}.current");
        assert_eq!(actual.required, int(expect, "required"), "{label}.required");
        approx(
            actual.progress,
            num(expect, "progress"),
            &format!("{label}.progress"),
        );
    }

    for case in data["reviewXp"].as_array().expect("reviewXp 数组") {
        let rating = srs::Rating::parse(case["rating"].as_str().expect("rating")).expect("评分");
        assert_eq!(
            xp::xp_for_review(rating),
            int(case, "expect"),
            "复习经验不一致"
        );
    }
}

#[test]
fn selection_matches_typescript() {
    let data = fixture();
    let cases = data["selection"].as_array().expect("selection 数组");

    for (index, case) in cases.iter().enumerate() {
        let pool: Vec<Exercise> = case["pool"]
            .as_array()
            .expect("pool")
            .iter()
            .map(|item| Exercise {
                id: item["id"].as_str().expect("id").to_string(),
                kind: "spelling".to_string(),
                difficulty: int(item, "difficulty"),
                xp: 5,
                prompt: ExercisePrompt {
                    instruction: String::new(),
                    context: None,
                },
                entity_ids: Vec::new(),
                explanation: String::new(),
                tags: Vec::new(),
                payload: Json::Object(Map::new()),
            })
            .collect();

        let seen_at: HashMap<String, i64> = case["seenAt"]
            .as_object()
            .map(|map| {
                map.iter()
                    .map(|(key, value)| (key.clone(), value.as_i64().unwrap_or(0)))
                    .collect()
            })
            .unwrap_or_default();

        let picked = selection::select_exercises(
            &pool,
            int(case, "count") as usize,
            num(case, "targetDifficulty"),
            &seen_at,
            ms(case["now"].as_str().expect("now")),
        );

        let actual: Vec<&str> = picked.iter().map(|exercise| exercise.id.as_str()).collect();
        let expected: Vec<&str> = case["expectIds"]
            .as_array()
            .expect("expectIds")
            .iter()
            .map(|id| id.as_str().expect("id"))
            .collect();

        assert_eq!(actual, expected, "selection[{index}] 取题顺序不一致");
    }
}

fn entity_state(value: &Json) -> EntityState {
    let mut state = EntityState::new(
        value["entityId"].as_str().expect("entityId"),
        value["kind"].as_str().expect("kind"),
        value["updatedAt"]
            .as_str()
            .unwrap_or("2026-11-14T00:00:00.000Z"),
    );
    state.mastery = num(value, "mastery");
    state.strength = num(value, "strength");
    state.state = value["state"].as_str().unwrap_or("new").to_string();
    state
}

#[test]
fn ability_matches_typescript() {
    let data = fixture();
    let cases = data["ability"].as_array().expect("ability 数组");

    for (index, case) in cases.iter().enumerate() {
        let input = &case["input"];
        let states: Vec<EntityState> = input["states"]
            .as_array()
            .map(|items| items.iter().map(entity_state).collect())
            .unwrap_or_default();
        let assessments: Vec<ability::AssessmentSummary> = input["assessments"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .map(|item| ability::AssessmentSummary {
                        id: item["id"].as_str().expect("id").to_string(),
                        module_id: item["moduleId"].as_str().expect("moduleId").to_string(),
                        score: int(item, "score"),
                        finished_at: item["finishedAt"].as_str().expect("finishedAt").to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let kind_totals: Vec<(String, i64, i64)> = input["training"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .map(|item| {
                        (
                            item["kind"].as_str().expect("kind").to_string(),
                            int(item, "correct"),
                            int(item, "total"),
                        )
                    })
                    .collect()
            })
            .unwrap_or_default();

        let profile = ability::build_ability_profile(ability::AbilityInput {
            target_level: input["targetLevel"].as_str().expect("targetLevel"),
            assessments: &assessments,
            kind_totals: &kind_totals,
            states: &states,
            now_iso: input["now"].as_str().expect("now"),
        });

        assert_eq!(
            serde_json::to_value(&profile).expect("serialize"),
            case["expect"],
            "ability[{index}] 能力画像不一致"
        );
    }
}

#[test]
fn stats_matches_typescript() {
    let data = fixture();
    let cases = data["stats"].as_array().expect("stats 数组");

    for (index, case) in cases.iter().enumerate() {
        let attempts: Vec<stats::AttemptFact> = case["attempts"]
            .as_array()
            .expect("attempts")
            .iter()
            .map(|item| stats::AttemptFact {
                started_at: item["startedAt"].as_str().expect("startedAt").to_string(),
                finished_at: item["finishedAt"].as_str().expect("finishedAt").to_string(),
                track: item["track"].as_str().expect("track").to_string(),
                minutes: int(item, "minutes"),
                items: int(item, "items"),
                correct: int(item, "correct"),
                xp: int(item, "xp"),
            })
            .collect();
        let reviews: Vec<stats::ReviewFact> = case["reviews"]
            .as_array()
            .expect("reviews")
            .iter()
            .map(|item| stats::ReviewFact {
                at: item["at"].as_str().expect("at").to_string(),
                xp: int(item, "xp"),
                entity_kind: item["entityKind"].as_str().unwrap_or("").to_string(),
                rating: item["rating"].as_str().expect("rating").to_string(),
            })
            .collect();
        let states: Vec<EntityState> = case["states"]
            .as_array()
            .expect("states")
            .iter()
            .map(entity_state)
            .collect();
        let events: Vec<stats::MasteryEventFact> = case["events"]
            .as_array()
            .map(|items| {
                items
                    .iter()
                    .map(|item| stats::MasteryEventFact {
                        kind: item["kind"].as_str().expect("kind").to_string(),
                        before: num(item, "before"),
                        after: num(item, "after"),
                        at: item["at"].as_str().expect("at").to_string(),
                    })
                    .collect()
            })
            .unwrap_or_default();

        let today = NaiveDate::parse_from_str(case["today"].as_str().expect("today"), "%Y-%m-%d")
            .expect("today 格式");
        let days = int(case, "days");
        let offset = int(case, "offsetMinutes") as i32;
        let expect = &case["expect"];
        let label = format!("stats[{index}]");

        let daily = stats::build_daily_stats(&attempts, &reviews, days, today, offset);
        assert_eq!(
            serde_json::to_value(&daily).expect("daily"),
            expect["daily"],
            "{label}.daily"
        );
        assert_eq!(
            serde_json::to_value(stats::compute_streak(&daily)).expect("streak"),
            expect["streak"],
            "{label}.streak"
        );
        assert_eq!(
            serde_json::to_value(stats::totals_of(&daily)).expect("totals"),
            expect["totals"],
            "{label}.totals"
        );
        assert_eq!(
            serde_json::to_value(stats::weekly_from(&daily, today)).expect("weekly"),
            expect["weekly"],
            "{label}.weekly"
        );
        assert_eq!(
            serde_json::to_value(stats::time_distribution(&attempts, &reviews, offset))
                .expect("timeBuckets"),
            expect["timeBuckets"],
            "{label}.timeBuckets"
        );
        assert_eq!(
            serde_json::to_value(stats::forgetting_curve(&states)).expect("curve"),
            expect["forgettingCurve"],
            "{label}.forgettingCurve"
        );
        assert_eq!(
            serde_json::to_value(stats::mastery_breakdown(&states)).expect("breakdown"),
            expect["masteryBreakdown"],
            "{label}.masteryBreakdown"
        );

        for kind in ["vocabulary", "grammar", "speaking"] {
            let trend =
                stats::mastery_trend(kind, &states, &attempts, &events, days, today, offset);
            assert_eq!(
                serde_json::to_value(&trend).expect("trend"),
                expect["trends"][kind],
                "{label}.trends.{kind}"
            );
        }
    }
}

#[test]
fn planner_matches_typescript() {
    let data = fixture();
    let cases = data["planner"].as_array().expect("planner 数组");

    for (index, case) in cases.iter().enumerate() {
        let input = &case["input"];
        let ability: ability::AbilityProfile =
            serde_json::from_value(input["ability"].clone()).expect("ability profile");
        let previous_done: HashSet<String> = HashSet::new();

        let core = planner::build_plan_core(&planner::PlannerInput {
            level: input["level"].as_str().expect("level"),
            daily_minutes: int(input, "dailyMinutes"),
            weekly_days: int(input, "weeklyDays"),
            ability: &ability,
            due_count: int(input, "dueCount"),
            recent_accuracy: input["recentAccuracy"].as_i64(),
            weekly_minutes: int(input, "weeklyMinutes"),
            weekly_active_days: int(input, "weeklyActiveDays"),
            weekly_new_mastered: int(input, "weeklyNewMastered"),
            weekly_grammar_correct: int(input, "weeklyGrammarCorrect"),
            difficulty_override: input["difficultyOverride"].as_f64(),
            previous_done: &previous_done,
        });

        let expect = &case["expect"];
        let label = format!("planner[{index}]");

        let items: Vec<Json> = core
            .items
            .iter()
            .map(|item| {
                let action = match &item.action {
                    PlanItemAction::Review { .. } => json!({ "type": "review" }),
                    PlanItemAction::Training { kind, track } => {
                        json!({ "type": "training", "kind": kind, "track": track })
                    }
                    PlanItemAction::Knowledge { entity_id } => {
                        json!({ "type": "knowledge", "entityId": entity_id })
                    }
                };
                json!({
                    "title": item.title,
                    "activity": item.activity,
                    "minutes": item.minutes,
                    "xp": item.xp,
                    "reason": item.reason,
                    "action": action,
                })
            })
            .collect();

        assert_eq!(Json::Array(items), expect["items"], "{label}.items");
        assert_eq!(
            core.focus,
            expect["focus"].as_str().expect("focus"),
            "{label}.focus"
        );
        assert_eq!(
            core.minutes,
            int(expect, "todayMinutes"),
            "{label}.todayMinutes"
        );

        let difficulty = &expect["difficulty"];
        approx(
            core.difficulty.current,
            num(difficulty, "current"),
            &format!("{label}.difficulty.current"),
        );
        approx(
            core.difficulty.suggested,
            num(difficulty, "suggested"),
            &format!("{label}.difficulty.suggested"),
        );
        assert_eq!(
            core.difficulty.reason,
            difficulty["reason"].as_str().expect("reason"),
            "{label}.difficulty.reason"
        );
        assert_eq!(
            core.difficulty.requires_confirmation,
            difficulty["requiresConfirmation"]
                .as_bool()
                .expect("requiresConfirmation"),
            "{label}.difficulty.requiresConfirmation"
        );

        let expected_goals = expect["weeklyGoals"].as_array().expect("weeklyGoals");
        assert_eq!(
            core.weekly_goals.len(),
            expected_goals.len(),
            "{label}.weeklyGoals 长度"
        );
        for (goal, expected) in core.weekly_goals.iter().zip(expected_goals) {
            assert_eq!(
                goal.label,
                expected["label"].as_str().expect("label"),
                "{label}.goal.label"
            );
            assert_eq!(
                goal.unit,
                expected["unit"].as_str().expect("unit"),
                "{label}.goal.unit"
            );
            approx(
                goal.target,
                num(expected, "target"),
                &format!("{label}.goal.target"),
            );
            approx(
                goal.current,
                num(expected, "current"),
                &format!("{label}.goal.current"),
            );
        }

        assert_eq!(
            json!({ "done": core.done, "total": core.total, "rate": core.rate }),
            expect["completion"],
            "{label}.completion"
        );
    }
}

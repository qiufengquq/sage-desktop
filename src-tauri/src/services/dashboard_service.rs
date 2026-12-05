//! 首页数据：全部由 SQLite 中的原始事实聚合。
//!
//! - 每日统计 = 训练会话（training_sessions + training_answers）+ 复习日志（review_logs）
//! - 今日任务 = 学习计划（plan_service，落库的真实计划）
//! - 最近记录 = 训练会话 + 测评记录
//! - 待复习 = entity_states 中已到期的条目（内容来自 knowledge_index 视图）
//! - 快速开始 = exercise_options（题库真实配置）

use std::collections::HashMap;

use chrono::{DateTime, Duration, Local, NaiveDate, SecondsFormat, TimeZone, Timelike, Utc};
use rusqlite::{Connection, OptionalExtension};

use crate::error::AppResult;
use crate::models::dashboard::*;
use crate::models::state::EntityState;
use crate::repositories::{exercise_repository, state_repository, user_repository};
use crate::services::plan_service;

/// 与前端 `stats.ts` 一致：一次复习按 0.5 分钟计入学习时长
const REVIEW_MINUTES_PER_CARD: f64 = 0.5;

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

/// 最近 N 天的每日事实；没有记录的日期补 0，不插值
pub fn daily_stats(conn: &Connection, days: i64, now: DateTime<Local>) -> AppResult<Vec<DailyStat>> {
    let dates: Vec<NaiveDate> = (0..days)
        .map(|offset| now.date_naive() - Duration::days(days - 1 - offset))
        .collect();
    let mut index: HashMap<String, DailyStat> = dates
        .iter()
        .map(|date| {
            let key = iso_date(*date);
            (
                key.clone(),
                DailyStat {
                    date: key,
                    minutes: 0,
                    items: 0,
                    correct: 0,
                    xp: 0,
                    vocabulary_reviewed: 0,
                    grammar_reviewed: 0,
                },
            )
        })
        .collect();

    let since = local_bound(*dates.first().unwrap_or(&now.date_naive()));

    let mut session_stmt = conn.prepare(
        "SELECT s.track, s.minutes, s.xp, s.finished_at,
                COALESCE(a.items, 0), COALESCE(a.correct, 0)
           FROM training_sessions s
           LEFT JOIN (SELECT session_id, COUNT(*) AS items, SUM(correct) AS correct
                        FROM training_answers GROUP BY session_id) a
             ON a.session_id = s.id
          WHERE s.finished_at >= ?1",
    )?;
    let sessions = session_stmt
        .query_map([&since], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    for (track, minutes, xp, finished_at, items, correct) in sessions {
        let Some(at) = parse_utc(&finished_at) else { continue };
        let key = iso_date(at.with_timezone(&Local).date_naive());
        if let Some(bucket) = index.get_mut(&key) {
            bucket.minutes += minutes;
            bucket.xp += xp;
            bucket.items += items;
            bucket.correct += correct;
            if track == "vocabulary" {
                bucket.vocabulary_reviewed += items;
            }
            if track == "grammar" {
                bucket.grammar_reviewed += items;
            }
        }
    }

    // 复习时长是 0.5 分钟/次，先按浮点累加，最后统一取整
    let mut review_minutes: HashMap<String, f64> = HashMap::new();

    let mut review_stmt = conn.prepare(
        "SELECT r.at, r.xp, COALESCE(e.kind, '') AS kind
           FROM review_logs r
           LEFT JOIN entities e ON e.id = r.entity_id
          WHERE r.at >= ?1",
    )?;
    let reviews = review_stmt
        .query_map([&since], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    for (at, xp, kind) in reviews {
        let Some(time) = parse_utc(&at) else { continue };
        let key = iso_date(time.with_timezone(&Local).date_naive());
        if let Some(bucket) = index.get_mut(&key) {
            *review_minutes.entry(key.clone()).or_default() += REVIEW_MINUTES_PER_CARD;
            bucket.xp += xp;
            if kind == "word" || kind == "phrase" {
                bucket.vocabulary_reviewed += 1;
            }
            if kind == "grammar" {
                bucket.grammar_reviewed += 1;
            }
        }
    }

    Ok(dates
        .iter()
        .filter_map(|date| index.remove(&iso_date(*date)))
        .map(|mut bucket| {
            let extra = review_minutes.get(&bucket.date).copied().unwrap_or(0.0);
            bucket.minutes += extra.round() as i64;
            bucket
        })
        .collect())
}

/// 连续学习天数：今天还没开始不算断签（与前端 `computeStreak` 一致）
pub(crate) fn streak_of(daily: &[DailyStat]) -> StreakInfo {
    let active = |day: &DailyStat| day.minutes > 0;
    let mut current = 0i64;
    let mut cursor = daily.len() as i64 - 1;
    if cursor >= 0 && !active(&daily[cursor as usize]) {
        cursor -= 1;
    }
    while cursor >= 0 && active(&daily[cursor as usize]) {
        current += 1;
        cursor -= 1;
    }
    let mut longest = 0i64;
    let mut run = 0i64;
    for day in daily {
        if active(day) {
            run += 1;
            longest = longest.max(run);
        } else {
            run = 0;
        }
    }

    StreakInfo {
        current,
        longest: longest.max(current),
        recent: daily
            .iter()
            .rev()
            .take(14)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .map(|day| StreakDay {
                date: day.date.clone(),
                active: day.minutes > 0,
                minutes: day.minutes,
            })
            .collect(),
    }
}

fn mastery_breakdown(states: &[EntityState]) -> MasteryBreakdown {
    let count = |target: &str| states.iter().filter(|state| state.state == target).count() as i64;
    MasteryBreakdown {
        mastered: count("mastered"),
        reviewing: count("reviewing"),
        learning: count("learning"),
        new: count("new"),
        lapsed: count("lapsed"),
    }
}

fn track_accuracy(conn: &Connection, track: &str) -> AppResult<i64> {
    let (correct, total): (i64, i64) = conn.query_row(
        "SELECT COALESCE(SUM(a.correct), 0), COUNT(a.id)
           FROM training_answers a
           JOIN training_sessions s ON s.id = a.session_id
          WHERE s.track = ?1",
        [track],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    Ok(if total == 0 {
        0
    } else {
        ((correct as f64 / total as f64) * 100.0).round() as i64
    })
}

pub(crate) fn review_record(
    conn: &Connection,
    state: &EntityState,
    today: NaiveDate,
) -> Option<ReviewRecord> {
    let due_at = state.due_at.clone()?;
    let label = conn
        .query_row(
            "SELECT primary_text, kind FROM knowledge_index WHERE id = ?1",
            [&state.entity_id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .ok()
        .flatten()?;
    let kind = if label.1 == "grammar" {
        "grammar"
    } else if label.1 == "sentence" {
        "sentence"
    } else {
        "word"
    };
    let overdue_days = parse_utc(&due_at)
        .map(|due| {
            (today - due.with_timezone(&Local).date_naive())
                .num_days()
                .max(0)
        })
        .unwrap_or(0);
    Some(ReviewRecord {
        id: format!("rv_{}", state.entity_id),
        entity_id: state.entity_id.clone(),
        entity_label: label.0,
        kind: kind.to_string(),
        due_at,
        overdue_days,
        strength: state.strength,
        state: state.state.clone(),
        last_reviewed_at: state.last_reviewed_at.clone(),
    })
}

fn recent_sessions(conn: &Connection, limit: i64) -> AppResult<Vec<LearningRecord>> {
    let mut stmt = conn.prepare(
        "SELECT s.id, s.track, s.title, s.minutes, s.xp, s.finished_at,
                COALESCE(a.items, 0), COALESCE(a.correct, 0)
           FROM training_sessions s
           LEFT JOIN (SELECT session_id, COUNT(*) AS items, SUM(correct) AS correct
                        FROM training_answers GROUP BY session_id) a
             ON a.session_id = s.id
          ORDER BY s.finished_at DESC, s.id DESC
          LIMIT ?1",
    )?;
    let rows = stmt
        .query_map([limit], |row| {
            Ok(LearningRecord {
                id: row.get(0)?,
                activity: match row.get::<_, String>(1)?.as_str() {
                    "speaking" => "speaking".to_string(),
                    "grammar" => "grammar".to_string(),
                    _ => "vocabulary".to_string(),
                },
                title: row.get(2)?,
                minutes: row.get(3)?,
                xp: row.get(4)?,
                occurred_at: row.get(5)?,
                items: row.get(6)?,
                correct: row.get(7)?,
                entity_ids: Vec::new(),
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut with_entities = Vec::with_capacity(rows.len());
    for mut record in rows {
        let mut stmt =
            conn.prepare("SELECT entity_id FROM training_session_entities WHERE session_id = ?1")?;
        record.entity_ids = stmt
            .query_map([&record.id], |row| row.get::<_, String>(0))?
            .collect::<Result<Vec<String>, _>>()?;
        with_entities.push(record);
    }
    Ok(with_entities)
}

fn recent_assessments(conn: &Connection, limit: i64) -> AppResult<Vec<LearningRecord>> {
    let mut stmt = conn.prepare(
        "SELECT a.id, a.module_id, a.minutes, a.finished_at,
                COALESCE(x.items, 0), COALESCE(x.correct, 0)
           FROM assessment_attempts a
           LEFT JOIN (SELECT attempt_id, COUNT(*) AS items, SUM(correct) AS correct
                        FROM assessment_answers GROUP BY attempt_id) x
             ON x.attempt_id = a.id
          ORDER BY a.finished_at DESC, a.id DESC
          LIMIT ?1",
    )?;
    let rows = stmt
        .query_map([limit], |row| {
            let module_id: String = row.get(1)?;
            Ok(LearningRecord {
                id: row.get(0)?,
                activity: "assessment".to_string(),
                title: format!(
                    "{} 测评",
                    match module_id.as_str() {
                        "vocabulary" => "词汇",
                        "grammar" => "语法",
                        "speaking" => "口语",
                        _ => "综合",
                    }
                ),
                minutes: row.get(2)?,
                items: row.get(4)?,
                correct: row.get(5)?,
                xp: 0,
                occurred_at: row.get(3)?,
                entity_ids: Vec::new(),
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn build(conn: &Connection, now: DateTime<Local>) -> AppResult<DashboardData> {
    let plan = plan_service::get_plan(conn, now)?;
    let profile = user_repository::profile_get(conn)?;
    let daily = daily_stats(conn, 30, now)?;
    let states = state_repository::load_all(conn)?;

    let today = daily.last().cloned().unwrap_or(DailyStat {
        date: iso_date(now.date_naive()),
        minutes: 0,
        items: 0,
        correct: 0,
        xp: 0,
        vocabulary_reviewed: 0,
        grammar_reviewed: 0,
    });

    let streak = streak_of(&daily);

    let word_states: Vec<EntityState> = states
        .iter()
        .filter(|state| state.kind == "word" || state.kind == "phrase")
        .cloned()
        .collect();
    let grammar_states: Vec<EntityState> = states
        .iter()
        .filter(|state| state.kind == "grammar")
        .cloned()
        .collect();

    let snapshot = DashboardSnapshot {
        today: TodayStats {
            minutes: today.minutes,
            goal_minutes: profile.daily_minutes,
            items: today.items,
            accuracy: if today.items == 0 {
                0
            } else {
                ((today.correct as f64 / today.items as f64) * 100.0).round() as i64
            },
            xp: today.xp,
        },
        streak,
        totals: DashboardTotals {
            minutes: daily.iter().map(|day| day.minutes).sum(),
            words: word_states.len() as i64,
            mastered_words: word_states
                .iter()
                .filter(|state| state.state == "mastered")
                .count() as i64,
            grammar_points: grammar_states.len() as i64,
            mastered_grammar: grammar_states
                .iter()
                .filter(|state| state.state == "mastered")
                .count() as i64,
            days: daily.iter().filter(|day| day.minutes > 0).count() as i64,
        },
        mastery: MasteryPair {
            vocabulary: mastery_breakdown(&word_states),
            grammar: mastery_breakdown(&grammar_states),
        },
        vocabulary_accuracy: track_accuracy(conn, "vocabulary")?,
        grammar_accuracy: track_accuracy(conn, "grammar")?,
    };

    let tasks = plan
        .today
        .items
        .iter()
        .map(|item| DashboardTask {
            id: item.id.clone(),
            title: item.title.clone(),
            activity: item.activity.clone(),
            minutes: item.minutes,
            xp: item.xp,
            reason: item.reason.clone(),
            status: item.status.clone(),
            action: item.action.clone(),
        })
        .collect();

    let now_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let due = state_repository::due(conn, &now_at, 5)?;
    let review_tasks = due
        .iter()
        .filter_map(|state| review_record(conn, state, now.date_naive()))
        .collect();

    let mut recent_records = recent_sessions(conn, 10)?;
    recent_records.extend(recent_assessments(conn, 10)?);
    recent_records.sort_by(|left, right| right.occurred_at.cmp(&left.occurred_at));
    recent_records.truncate(5);

    let quick_start = exercise_repository::options(conn, None)?
        .into_iter()
        .take(3)
        .collect();

    let minutes_now = i64::from(now.hour()) * 60 + i64::from(now.minute());

    Ok(DashboardData {
        snapshot,
        tasks,
        review_tasks,
        recent_records,
        recommendation: plan.advice.first().cloned(),
        quick_start,
        plan_completion: plan.completion.rate,
        now_progress: (minutes_now as f64 / (24.0 * 60.0)).min(1.0),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use crate::repositories::user_repository;

    #[test]
    fn empty_database_produces_zeroed_snapshot_and_no_tasks() {
        let db = Database::open_in_memory().expect("open");
        db.with_tx(|tx| {
            user_repository::ensure_seeded(tx)?;
            let data = build(tx, Local::now())?;
            assert_eq!(data.snapshot.today.minutes, 0);
            assert_eq!(data.snapshot.totals.words, 0);
            assert!(data.tasks.is_empty(), "空库里不显示任何今日任务");
            assert!(data.recent_records.is_empty());
            assert!(data.review_tasks.is_empty());
            assert!(data.recommendation.is_none());
            assert_eq!(data.plan_completion, 0);
            Ok(())
        })
        .expect("empty dashboard");
    }

    #[test]
    fn daily_stats_aggregate_sessions_and_reviews() {
        let db = Database::open_in_memory().expect("open");
        db.with_tx(|tx| {
            user_repository::ensure_seeded(tx)?;
            tx.execute(
                "INSERT INTO entities(id, kind, difficulty, level, created_at, updated_at)
                 VALUES ('w_dash', 'word', 3, 'B1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')",
                [],
            )?;
            let now = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
            tx.execute(
                "INSERT INTO training_sessions
                   (id, submission_id, session_id, kind, track, title, difficulty, minutes,
                    duration_ms, score, max_score, accuracy, xp, started_at, finished_at, created_at)
                 VALUES ('s1', 'sub1', 's1', 'multiple-choice', 'vocabulary', '词汇训练', 3,
                    12, 600000, 8, 10, 80, 30, ?1, ?1, ?1)",
                [&now],
            )?;
            for id in ["e1", "e2"] {
                tx.execute(
                    "INSERT INTO exercises(id, kind, difficulty, instruction, payload_json)
                     VALUES (?1, 'multiple-choice', 3, '选出正确解释', '{}')",
                    [id],
                )?;
            }
            tx.execute(
                "INSERT INTO training_answers(session_id, exercise_id, value_json, correct, partial_score)
                 VALUES ('s1', 'e1', '\"a\"', 1, 1.0), ('s1', 'e2', '\"b\"', 0, 0.0)",
                [],
            )?;

            let daily = daily_stats(tx, 7, Local::now())?;
            let today = daily.last().expect("今天");
            assert_eq!(today.minutes, 12);
            assert_eq!(today.items, 2);
            assert_eq!(today.correct, 1);
            assert_eq!(today.xp, 30);
            assert_eq!(today.vocabulary_reviewed, 2);
            Ok(())
        })
        .expect("daily stats");
    }
}

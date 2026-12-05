//! 学习数据聚合：与首页共用同一套原始事实（训练会话、复习日志、掌握度事件）。
//!
//! 口径与 `src/lib/algorithms/stats.ts` 一致：
//! - 复习一次按 0.5 分钟计（没有逐卡计时的估算值）；
//! - 掌握趋势中词汇/语法由 `mastery_events` 精确回放，口语用每日口语正确率；
//! - 遗忘曲线是模型估计值，不是逐条实测。

use chrono::{DateTime, Duration, Local, NaiveDate, SecondsFormat, TimeZone, Utc};
use rusqlite::Connection;

use crate::algorithms::stats::{self, AttemptFact, MasteryEventFact, ReviewFact};
use crate::error::AppResult;
use crate::models::dashboard::*;
use crate::models::state::EntityState;
use crate::repositories::state_repository;
use crate::services::dashboard_service;

fn local_bound(date: NaiveDate) -> String {
    date.and_hms_opt(0, 0, 0)
        .and_then(|naive| Local.from_local_datetime(&naive).single())
        .map(|time| {
            time.with_timezone(&Utc)
                .to_rfc3339_opts(SecondsFormat::Millis, true)
        })
        .unwrap_or_else(|| format!("{}T00:00:00.000Z", date.format("%Y-%m-%d")))
}

fn offset_of(now: DateTime<Local>) -> i32 {
    now.offset().local_minus_utc() / 60
}

fn attempts_since(conn: &Connection, since: &str) -> AppResult<Vec<AttemptFact>> {
    let mut stmt = conn.prepare(
        "SELECT s.started_at, s.finished_at, s.track, s.minutes,
                COALESCE(a.items, 0), COALESCE(a.correct, 0)
           FROM training_sessions s
           LEFT JOIN (SELECT session_id, COUNT(*) AS items, SUM(correct) AS correct
                        FROM training_answers GROUP BY session_id) a
             ON a.session_id = s.id
          WHERE s.finished_at >= ?1",
    )?;
    let rows = stmt
        .query_map([since], |row| {
            Ok(AttemptFact {
                started_at: row.get(0)?,
                finished_at: row.get(1)?,
                track: row.get(2)?,
                minutes: row.get(3)?,
                items: row.get(4)?,
                correct: row.get(5)?,
                xp: 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn reviews_since(conn: &Connection, since: &str) -> AppResult<Vec<ReviewFact>> {
    let mut stmt = conn.prepare(
        "SELECT r.at, r.rating, COALESCE(e.kind, '') AS kind
           FROM review_logs r
           LEFT JOIN entities e ON e.id = r.entity_id
          WHERE r.at >= ?1",
    )?;
    let rows = stmt
        .query_map([since], |row| {
            Ok(ReviewFact {
                at: row.get(0)?,
                xp: 0,
                entity_kind: row.get(2)?,
                rating: row.get(1)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn mastery_events_since(conn: &Connection, since: &str) -> AppResult<Vec<MasteryEventFact>> {
    let mut stmt = conn.prepare(
        "SELECT kind, mastery_before, mastery_after, at FROM mastery_events WHERE at >= ?1",
    )?;
    let rows = stmt
        .query_map([since], |row| {
            Ok(MasteryEventFact {
                kind: row.get(0)?,
                before: row.get(1)?,
                after: row.get(2)?,
                at: row.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn trend_of(
    kind: &str,
    states: &[EntityState],
    attempts: &[AttemptFact],
    events: &[MasteryEventFact],
    days: i64,
    now: DateTime<Local>,
) -> MasteryTrend {
    stats::mastery_trend(
        kind,
        states,
        attempts,
        events,
        days,
        now.date_naive(),
        offset_of(now),
    )
}

pub fn build(conn: &Connection, range: i64, now: DateTime<Local>) -> AppResult<AnalyticsData> {
    let days = match range {
        14 => 14,
        30 => 30,
        _ => 7,
    };
    let daily = dashboard_service::daily_stats(conn, days, now)?;
    let states = state_repository::load_all(conn)?;
    let since = local_bound(now.date_naive() - Duration::days(days - 1));
    let attempts = attempts_since(conn, &since)?;
    let reviews = reviews_since(conn, &since)?;
    let events = mastery_events_since(conn, &since)?;

    let trends = vec![
        trend_of("vocabulary", &states, &attempts, &events, days, now),
        trend_of("grammar", &states, &attempts, &events, days, now),
        trend_of("speaking", &states, &attempts, &events, days, now),
    ];

    let now_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let review_queue = state_repository::due(conn, &now_at, 500)?
        .iter()
        .filter_map(|state| dashboard_service::review_record(conn, state, now.date_naive()))
        .collect();

    let mastered = states
        .iter()
        .filter(|state| state.state == "mastered")
        .filter_map(|state| dashboard_service::review_record(conn, state, now.date_naive()))
        .collect();

    Ok(AnalyticsData {
        range: days,
        weekly: stats::weekly_from(&daily, now.date_naive()),
        trends,
        forgetting_curve: stats::forgetting_curve(&states),
        time_distribution: stats::time_distribution(&attempts, &reviews, offset_of(now)),
        review_queue,
        mastered,
        totals: stats::totals_of(&daily),
        streak: dashboard_service::streak_of(&daily),
        daily,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use crate::repositories::user_repository;

    #[test]
    fn empty_analytics_returns_zeroed_series() {
        let db = Database::open_in_memory().expect("open");
        db.with_tx(|tx| {
            user_repository::ensure_seeded(tx)?;
            let data = build(tx, 7, Local::now())?;
            assert_eq!(data.daily.len(), 7);
            assert_eq!(data.range, 7);
            assert_eq!(data.totals.minutes, 0);
            assert!(data.review_queue.is_empty());
            assert!(data.mastered.is_empty());
            assert_eq!(data.trends.len(), 3);
            assert!(data.trends.iter().all(|trend| trend.series.len() == 7));
            assert_eq!(data.forgetting_curve.len(), 7);
            assert_eq!(data.time_distribution.len(), 6);
            assert_eq!(data.weekly.len(), 5);
            Ok(())
        })
        .expect("analytics");
    }

    #[test]
    fn range_is_normalised_to_supported_windows() {
        let db = Database::open_in_memory().expect("open");
        db.with_tx(|tx| {
            user_repository::ensure_seeded(tx)?;
            assert_eq!(build(tx, 14, Local::now())?.daily.len(), 14);
            assert_eq!(build(tx, 30, Local::now())?.daily.len(), 30);
            assert_eq!(
                build(tx, 99, Local::now())?.daily.len(),
                7,
                "非法区间回落到 7 天"
            );
            Ok(())
        })
        .expect("ranges");
    }
}

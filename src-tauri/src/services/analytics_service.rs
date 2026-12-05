//! 学习数据聚合：与首页共用同一套原始事实（训练会话、复习日志、掌握度事件）。
//!
//! 口径与 `src/lib/algorithms/stats.ts` 一致：
//! - 复习一次按 0.5 分钟计（没有逐卡计时的估算值）；
//! - 掌握趋势中词汇/语法由 `mastery_events` 精确回放，口语用每日口语正确率；
//! - 遗忘曲线是模型估计值，不是逐条实测。

use std::collections::HashMap;

use chrono::{Datelike, DateTime, Duration, Local, NaiveDate, SecondsFormat, TimeZone, Timelike, Utc};
use rusqlite::Connection;

use crate::error::AppResult;
use crate::models::dashboard::*;
use crate::models::state::EntityState;
use crate::repositories::state_repository;
use crate::services::dashboard_service;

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

struct AttemptRow {
    started_at: String,
    finished_at: String,
    track: String,
    minutes: i64,
    items: i64,
    correct: i64,
}

fn attempts_since(conn: &Connection, since: &str) -> AppResult<Vec<AttemptRow>> {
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
            Ok(AttemptRow {
                started_at: row.get(0)?,
                finished_at: row.get(1)?,
                track: row.get(2)?,
                minutes: row.get(3)?,
                items: row.get(4)?,
                correct: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

struct ReviewRow {
    at: String,
    rating: String,
}

fn reviews_since(conn: &Connection, since: &str) -> AppResult<Vec<ReviewRow>> {
    let mut stmt = conn.prepare(
        "SELECT r.at, r.rating
           FROM review_logs r
          WHERE r.at >= ?1",
    )?;
    let rows = stmt
        .query_map([since], |row| {
            Ok(ReviewRow {
                at: row.get(0)?,
                rating: row.get(1)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn weekly_from(daily: &[DailyStat], now: DateTime<Local>) -> Vec<WeeklyStat> {
    let mut weeks = Vec::with_capacity(5);
    for index in 0..5 {
        let end = now.date_naive() - Duration::days(7 * index);
        let start = end - Duration::days(6);
        let (start_iso, end_iso) = (iso_date(start), iso_date(end));
        let slice: Vec<&DailyStat> = daily
            .iter()
            .filter(|day| day.date.as_str() >= start_iso.as_str() && day.date.as_str() <= end_iso.as_str())
            .collect();
        let items: i64 = slice.iter().map(|day| day.items).sum();
        let correct: i64 = slice.iter().map(|day| day.correct).sum();
        weeks.push(WeeklyStat {
            label: format!("第 {} 周", start.iso_week().week()),
            week_start: start_iso,
            minutes: slice.iter().map(|day| day.minutes).sum(),
            items,
            accuracy: if items == 0 {
                0
            } else {
                ((correct as f64 / items as f64) * 100.0).round() as i64
            },
            active_days: slice.iter().filter(|day| day.minutes > 0).count() as i64,
        });
    }
    weeks.reverse();
    weeks
}

fn trend_of(
    conn: &Connection,
    kind: &str,
    states: &[EntityState],
    attempts: &[AttemptRow],
    days: i64,
    now: DateTime<Local>,
) -> AppResult<MasteryTrend> {
    let dates: Vec<NaiveDate> = (0..days)
        .map(|offset| now.date_naive() - Duration::days(days - 1 - offset))
        .collect();
    let label = match kind {
        "grammar" => "语法",
        "speaking" => "口语",
        _ => "词汇",
    };

    let series: Vec<i64> = if kind == "speaking" {
        let mut by_day: HashMap<String, (i64, i64)> = HashMap::new();
        for attempt in attempts.iter().filter(|attempt| attempt.track == "speaking") {
            if let Some(at) = parse_utc(&attempt.finished_at) {
                let key = iso_date(at.with_timezone(&Local).date_naive());
                let bucket = by_day.entry(key).or_insert((0, 0));
                bucket.0 += attempt.items;
                bucket.1 += attempt.correct;
            }
        }
        let mut carry = 0i64;
        dates
            .iter()
            .map(|date| {
                if let Some((items, correct)) = by_day.get(&iso_date(*date)) {
                    if *items > 0 {
                        carry = ((*correct as f64 / *items as f64) * 100.0).round() as i64;
                    }
                }
                carry
            })
            .collect()
    } else {
        let kinds: Vec<&str> = if kind == "grammar" {
            vec!["grammar"]
        } else {
            vec!["word", "phrase"]
        };
        let relevant: Vec<&EntityState> = states
            .iter()
            .filter(|state| kinds.contains(&state.kind.as_str()))
            .collect();
        let current = if relevant.is_empty() {
            0
        } else {
            (relevant.iter().map(|state| state.mastery).sum::<f64>() / relevant.len() as f64).round()
                as i64
        };

        let mut delta_by_day: HashMap<String, f64> = HashMap::new();
        let mut stmt = conn.prepare(
            "SELECT kind, mastery_before, mastery_after, at FROM mastery_events WHERE at >= ?1",
        )?;
        let events = stmt
            .query_map([local_bound(*dates.first().unwrap_or(&now.date_naive()))], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, f64>(1)?,
                    row.get::<_, f64>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (event_kind, before, after, at) in events {
            if !kinds.contains(&event_kind.as_str()) {
                continue;
            }
            if let Some(time) = parse_utc(&at) {
                let key = iso_date(time.with_timezone(&Local).date_naive());
                *delta_by_day.entry(key).or_insert(0.0) += after - before;
            }
        }

        let mut series = vec![current; dates.len()];
        for index in (0..dates.len().saturating_sub(1)).rev() {
            let next_key = iso_date(dates[index + 1]);
            let delta = delta_by_day.get(&next_key).copied().unwrap_or(0.0);
            let value = (series[index + 1] as f64 - delta).clamp(0.0, 100.0).round() as i64;
            series[index] = value;
        }
        series
    };

    let current = *series.last().unwrap_or(&0);
    let first = *series.first().unwrap_or(&0);
    Ok(MasteryTrend {
        kind: kind.to_string(),
        label: label.to_string(),
        current,
        delta: current - first,
        series: dates
            .iter()
            .zip(series.iter())
            .map(|(date, value)| SeriesPoint {
                date: iso_date(*date),
                value: *value,
            })
            .collect(),
    })
}

fn forgetting_curve(states: &[EntityState]) -> Vec<ForgettingCurvePoint> {
    let average_strength = if states.is_empty() {
        0.0
    } else {
        states.iter().map(|state| state.strength).sum::<f64>() / states.len() as f64
    };
    let actual_stability = 1.0 + average_strength * 13.0;
    [1i64, 6, 24, 72, 168, 336, 720]
        .into_iter()
        .map(|hours| {
            let hours_f = hours as f64;
            ForgettingCurvePoint {
                hours,
                expected: (100.0 * (-hours_f / 72.0).exp()).round() as i64,
                actual: (100.0 * (-hours_f / (24.0 * actual_stability)).exp()).round() as i64,
            }
        })
        .collect()
}

fn time_distribution(attempts: &[AttemptRow], reviews: &[ReviewRow]) -> Vec<TimeBucket> {
    const BUCKETS: [(i64, i64); 6] = [(6, 9), (9, 12), (12, 15), (15, 18), (18, 21), (21, 24)];
    let mut buckets: Vec<(f64, i64, i64)> = BUCKETS.iter().map(|_| (0.0, 0, 0)).collect();

    let mut push = |at: &str, minutes: f64, items: i64, correct: i64| {
        let Some(time) = parse_utc(at) else { return };
        let hour = time.with_timezone(&Local).hour() as i64;
        if let Some(index) = BUCKETS
            .iter()
            .position(|(from, to)| hour >= *from && hour < *to)
        {
            let bucket = &mut buckets[index];
            bucket.0 += minutes;
            bucket.1 += items;
            bucket.2 += correct;
        }
    };

    for attempt in attempts {
        push(&attempt.started_at, attempt.minutes as f64, attempt.items, attempt.correct);
    }
    for review in reviews {
        push(
            &review.at,
            REVIEW_MINUTES_PER_CARD,
            1,
            if review.rating == "again" { 0 } else { 1 },
        );
    }

    BUCKETS
        .iter()
        .zip(buckets.iter())
        .map(|((from, to), (minutes, items, correct))| TimeBucket {
            label: format!("{from:02}–{to:02}"),
            minutes: minutes.round() as i64,
            accuracy: if *items == 0 {
                0
            } else {
                ((*correct as f64 / *items as f64) * 100.0).round() as i64
            },
        })
        .collect()
}

fn totals_of(daily: &[DailyStat]) -> AnalyticsTotals {
    let items: i64 = daily.iter().map(|day| day.items).sum();
    let correct: i64 = daily.iter().map(|day| day.correct).sum();
    let active_days = daily.iter().filter(|day| day.minutes > 0).count() as i64;
    let best = daily
        .iter()
        .max_by_key(|day| day.minutes)
        .filter(|day| day.minutes > 0);

    AnalyticsTotals {
        minutes: daily.iter().map(|day| day.minutes).sum(),
        items,
        accuracy: if items == 0 {
            0
        } else {
            ((correct as f64 / items as f64) * 100.0).round() as i64
        },
        active_days,
        avg_minutes: if active_days == 0 {
            0
        } else {
            (daily.iter().filter(|day| day.minutes > 0).map(|day| day.minutes).sum::<i64>() as f64
                / active_days as f64)
                .round() as i64
        },
        best_day: best.map(|day| BestDay {
            date: day.date.clone(),
            minutes: day.minutes,
        }),
    }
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

    let trends = vec![
        trend_of(conn, "vocabulary", &states, &attempts, days, now)?,
        trend_of(conn, "grammar", &states, &attempts, days, now)?,
        trend_of(conn, "speaking", &states, &attempts, days, now)?,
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
        weekly: weekly_from(&daily, now),
        trends,
        forgetting_curve: forgetting_curve(&states),
        time_distribution: time_distribution(&attempts, &reviews),
        review_queue,
        mastered,
        totals: totals_of(&daily),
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
            assert_eq!(build(tx, 99, Local::now())?.daily.len(), 7, "非法区间回落到 7 天");
            Ok(())
        })
        .expect("ranges");
    }
}

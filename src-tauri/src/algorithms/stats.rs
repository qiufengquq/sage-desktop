//! 学习统计聚合（对照组：`src/lib/algorithms/stats.ts`）。
//!
//! 全部输入都是"已经查询好的事实行"，这里只做确定性聚合与归日；
//! 数据库查询留在 `services/dashboard_service.rs` / `services/analytics_service.rs`。
//! 时区以 `offset_minutes`（东正西负）显式传入，保证测试不受运行环境时区影响。
//!
//! 口径与 TS 一致：
//! - 一次复习按 0.5 分钟计入学习时长；
//! - 掌握趋势中词汇/语法由掌握度事件精确回放，口语用每日口语正确率；
//! - 遗忘曲线是模型估计值。

use std::collections::HashMap;

use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, Timelike};

use crate::models::dashboard::{
    AnalyticsTotals, BestDay, DailyStat, ForgettingCurvePoint, MasteryBreakdown, MasteryTrend,
    SeriesPoint, StreakDay, StreakInfo, TimeBucket, WeeklyStat,
};
use crate::models::state::EntityState;

pub const REVIEW_MINUTES_PER_CARD: f64 = 0.5;

const HOUR_BUCKETS: [(i64, i64); 6] = [(6, 9), (9, 12), (12, 15), (15, 18), (18, 21), (21, 24)];

/// 一次训练会话的聚合事实（不是逐题记录）
#[derive(Debug, Clone)]
pub struct AttemptFact {
    pub started_at: String,
    pub finished_at: String,
    pub track: String,
    pub minutes: i64,
    pub items: i64,
    pub correct: i64,
    pub xp: i64,
}

/// 一次复习事实；`entity_kind` 来自内容表（word / phrase / grammar）
#[derive(Debug, Clone)]
pub struct ReviewFact {
    pub at: String,
    pub xp: i64,
    pub entity_kind: String,
    pub rating: String,
}

#[derive(Debug, Clone)]
pub struct MasteryEventFact {
    pub kind: String,
    pub before: f64,
    pub after: f64,
    pub at: String,
}

fn iso_date(date: NaiveDate) -> String {
    date.format("%Y-%m-%d").to_string()
}

fn tz(offset_minutes: i32) -> FixedOffset {
    FixedOffset::east_opt(offset_minutes * 60)
        .unwrap_or_else(|| FixedOffset::east_opt(0).expect("UTC"))
}

fn date_in(value: &str, offset_minutes: i32) -> Option<NaiveDate> {
    DateTime::parse_from_rfc3339(value)
        .ok()
        .map(|time| time.with_timezone(&tz(offset_minutes)).date_naive())
}

/// 最近 N 天的每日事实；没有记录的日期补 0，不插值
pub fn build_daily_stats(
    attempts: &[AttemptFact],
    reviews: &[ReviewFact],
    days: i64,
    today: NaiveDate,
    offset_minutes: i32,
) -> Vec<DailyStat> {
    let dates: Vec<NaiveDate> = (0..days)
        .map(|offset| today - Duration::days(days - 1 - offset))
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

    for attempt in attempts {
        let Some(key) = date_in(&attempt.finished_at, offset_minutes).map(iso_date) else {
            continue;
        };
        if let Some(bucket) = index.get_mut(&key) {
            bucket.minutes += attempt.minutes;
            bucket.items += attempt.items;
            bucket.correct += attempt.correct;
            bucket.xp += attempt.xp;
            if attempt.track == "vocabulary" {
                bucket.vocabulary_reviewed += attempt.items;
            }
            if attempt.track == "grammar" {
                bucket.grammar_reviewed += attempt.items;
            }
        }
    }

    // 复习时长按 0.5 分钟/次累加，最后统一取整（与训练分钟数相加后再取整等价）
    let mut review_minutes: HashMap<String, f64> = HashMap::new();
    for review in reviews {
        let Some(key) = date_in(&review.at, offset_minutes).map(iso_date) else {
            continue;
        };
        if let Some(bucket) = index.get_mut(&key) {
            *review_minutes.entry(key.clone()).or_default() += REVIEW_MINUTES_PER_CARD;
            bucket.xp += review.xp;
            if review.entity_kind == "word" || review.entity_kind == "phrase" {
                bucket.vocabulary_reviewed += 1;
            }
            if review.entity_kind == "grammar" {
                bucket.grammar_reviewed += 1;
            }
        }
    }

    dates
        .iter()
        .filter_map(|date| {
            let key = iso_date(*date);
            index.remove(&key).map(|mut bucket| {
                let extra = review_minutes.get(&key).copied().unwrap_or(0.0);
                bucket.minutes += extra.round() as i64;
                bucket
            })
        })
        .collect()
}

/// 连续学习天数：今天还没开始不算断签
pub fn compute_streak(daily: &[DailyStat]) -> StreakInfo {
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
            .rev()
            .map(|day| StreakDay {
                date: day.date.clone(),
                active: day.minutes > 0,
                minutes: day.minutes,
            })
            .collect(),
    }
}

pub fn totals_of(daily: &[DailyStat]) -> AnalyticsTotals {
    let items: i64 = daily.iter().map(|day| day.items).sum();
    let correct: i64 = daily.iter().map(|day| day.correct).sum();
    let active_days = daily.iter().filter(|day| day.minutes > 0).count() as i64;
    // 与 TS `[...daily].sort(desc)[0]` 对齐：并列时取更早的一天
    let best = daily
        .iter()
        .filter(|day| day.minutes > 0)
        .fold(None::<&DailyStat>, |best, day| match best {
            Some(current) if current.minutes >= day.minutes => Some(current),
            _ => Some(day),
        });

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
            (daily
                .iter()
                .filter(|day| day.minutes > 0)
                .map(|day| day.minutes)
                .sum::<i64>() as f64
                / active_days as f64)
                .round() as i64
        },
        best_day: best.map(|day| BestDay {
            date: day.date.clone(),
            minutes: day.minutes,
        }),
    }
}

/// 按自然周（周一起）聚合最近 5 周
pub fn weekly_from(daily: &[DailyStat], today: NaiveDate) -> Vec<WeeklyStat> {
    let mut weeks = Vec::with_capacity(5);
    for index in 0..5 {
        let end = today - Duration::days(7 * index);
        let start = end - Duration::days(6);
        let (start_iso, end_iso) = (iso_date(start), iso_date(end));
        let slice: Vec<&DailyStat> = daily
            .iter()
            .filter(|day| {
                day.date.as_str() >= start_iso.as_str() && day.date.as_str() <= end_iso.as_str()
            })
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

/// 学习时间分布：按开始作答的小时归入 3 小时一段
pub fn time_distribution(
    attempts: &[AttemptFact],
    reviews: &[ReviewFact],
    offset_minutes: i32,
) -> Vec<TimeBucket> {
    let mut buckets: Vec<(f64, i64, i64)> = HOUR_BUCKETS.iter().map(|_| (0.0, 0, 0)).collect();
    let offset = tz(offset_minutes);

    let mut push = |at: &str, minutes: f64, items: i64, correct: i64| {
        let Ok(time) = DateTime::parse_from_rfc3339(at) else {
            return;
        };
        let hour = time.with_timezone(&offset).hour() as i64;
        if let Some(index) = HOUR_BUCKETS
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
        push(
            &attempt.started_at,
            attempt.minutes as f64,
            attempt.items,
            attempt.correct,
        );
    }
    for review in reviews {
        push(
            &review.at,
            REVIEW_MINUTES_PER_CARD,
            1,
            if review.rating == "again" { 0 } else { 1 },
        );
    }

    HOUR_BUCKETS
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

pub fn mastery_trend(
    kind: &str,
    states: &[EntityState],
    attempts: &[AttemptFact],
    events: &[MasteryEventFact],
    days: i64,
    today: NaiveDate,
    offset_minutes: i32,
) -> MasteryTrend {
    let dates: Vec<NaiveDate> = (0..days)
        .map(|offset| today - Duration::days(days - 1 - offset))
        .collect();
    let label = match kind {
        "grammar" => "语法",
        "speaking" => "口语",
        _ => "词汇",
    };

    let series: Vec<i64> = if kind == "speaking" {
        let mut by_day: HashMap<String, (i64, i64)> = HashMap::new();
        for attempt in attempts
            .iter()
            .filter(|attempt| attempt.track == "speaking")
        {
            let Some(key) = date_in(&attempt.finished_at, offset_minutes).map(iso_date) else {
                continue;
            };
            let bucket = by_day.entry(key).or_insert((0, 0));
            bucket.0 += attempt.items;
            bucket.1 += attempt.correct;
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
            (relevant.iter().map(|state| state.mastery).sum::<f64>() / relevant.len() as f64)
                .round() as i64
        };

        let mut delta_by_day: HashMap<String, f64> = HashMap::new();
        for event in events {
            if !kinds.contains(&event.kind.as_str()) {
                continue;
            }
            if let Some(key) = date_in(&event.at, offset_minutes).map(iso_date) {
                *delta_by_day.entry(key).or_insert(0.0) += event.after - event.before;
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
    MasteryTrend {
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
    }
}

pub fn forgetting_curve(states: &[EntityState]) -> Vec<ForgettingCurvePoint> {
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

pub fn mastery_breakdown(states: &[EntityState]) -> MasteryBreakdown {
    let count = |target: &str| states.iter().filter(|state| state.state == target).count() as i64;
    MasteryBreakdown {
        mastered: count("mastered"),
        reviewing: count("reviewing"),
        learning: count("learning"),
        new: count("new"),
        lapsed: count("lapsed"),
    }
}

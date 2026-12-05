//! AI 练习草案：把知识库里**已有**的条目编排成一次可执行的练习计划。
//!
//! 硬约束：
//!   - 每个来源条目都必须能在 `knowledge_index` 里找到，绝不凭空生成知识点；
//!   - 题型与入口只复用 `training_options` 的既有记录，不新增题库；
//!   - 复习段落只列 `entity_states.due_at` 已到期的条目，作答仍走 `review_queue`；
//!   - 词汇段落按约 30% 新词配比挑选，其余从到期/薄弱条目补齐。
//!
//! 草案是只读的：不落库、不改变学习态。用户确认后仍走 `training_start` /
//! `review_queue` 等既有闭环，因此这里不保存任何"新题目"。

use std::cmp::Ordering;
use std::collections::HashSet;

use chrono::{DateTime, Local};
use rusqlite::Connection;

use crate::algorithms::srs;
use crate::error::AppResult;
use crate::models::ai_practice::{PracticeDraft, PracticeSection, PracticeSourceItem};
use crate::repositories::exercise_repository;

/// 每个训练段落展示多少条来源条目
const ITEMS_PER_SECTION: usize = 6;
/// 复习段落最多列出的到期条目
const REVIEW_ITEMS: usize = 8;
/// 学习/词汇段落的新词目标占比
const NEW_WORD_RATIO: f64 = 0.3;

/// 每个 track 优先复用的既有题型：按顺序取第一个有内容的入口。
///
/// 注意这些 kind 全部来自 `training_options` 的既有记录，不存在"新题型"。
const TRACK_PRIORITY: &[(&str, &[&str])] = &[
    (
        "vocabulary",
        &["multiple-choice", "word-match", "spelling", "cloze"],
    ),
    (
        "grammar",
        &[
            "sentence-order",
            "error-correction",
            "multiple-choice",
            "cloze",
            "rewrite",
        ],
    ),
    ("speaking", &["shadowing", "roleplay"]),
];

/* ---------------------------------- 候选 ---------------------------------- */

/// 知识库中一个可被编入练习的实体，附带当前学习态。
#[derive(Debug, Clone)]
struct Candidate {
    entity_id: String,
    kind: String,
    label: String,
    secondary: String,
    mastery: f64,
    state: String,
    review_count: i64,
    due_at: Option<String>,
    /// 查询顺序，作为排序兜底，保证草案稳定可复现
    order: usize,
}

impl Candidate {
    /// 从未学习过（或从未产生过掌握度）视为"新词/新知识点"。
    fn is_new(&self) -> bool {
        self.state == "new" && self.review_count == 0
    }

    fn is_due(&self, now_at: &str) -> bool {
        matches!(&self.due_at, Some(due) if due.as_str() <= now_at)
    }
}

/* ---------------------------------- 入口 ---------------------------------- */

pub fn draft(conn: &Connection, now: DateTime<Local>) -> AppResult<PracticeDraft> {
    let now_at = srs::iso_from_ms(now.timestamp_millis());
    let mut sections: Vec<PracticeSection> = Vec::new();
    let mut word_total: i64 = 0;
    let mut new_word_total: i64 = 0;

    // 1. 复习段落：只列知识库里已经到期的条目，作答仍走 review_queue
    let due = due_candidates(conn, &now_at, REVIEW_ITEMS as i64)?;
    if !due.is_empty() {
        let items = due
            .iter()
            .map(|candidate| source_item(candidate, "到期复习"))
            .collect::<Vec<_>>();
        sections.push(PracticeSection {
            id: "practice_review".to_string(),
            kind: "review".to_string(),
            track: "mixed".to_string(),
            entry: "review".to_string(),
            title: "到期复习".to_string(),
            description: "这些条目已到复习期，直接进入复习队列完成自评。".to_string(),
            minutes: ((items.len() as f64 * 0.5).ceil() as i64).max(1),
            count: items.len() as i64,
            items,
        });
    }

    // 2. 训练段落：题型与入口全部取自 training_options，题目来自题库既有条目
    let options = exercise_repository::options(conn, None)?;
    for (track, kinds) in TRACK_PRIORITY {
        let Some(option) = options
            .iter()
            .find(|option| option.track == *track && kinds.iter().any(|kind| *kind == option.kind))
        else {
            continue;
        };

        let candidates = candidates_for_kind(conn, &option.kind)?;
        if candidates.is_empty() {
            continue;
        }

        let picked = select_items(candidates, ITEMS_PER_SECTION, &now_at, NEW_WORD_RATIO);
        if picked.is_empty() {
            continue;
        }

        for candidate in &picked {
            if candidate.kind == "word" || candidate.kind == "phrase" {
                word_total += 1;
                if candidate.is_new() {
                    new_word_total += 1;
                }
            }
        }

        let items = picked
            .iter()
            .map(|candidate| source_item(candidate, &reason_of(candidate, &now_at)))
            .collect::<Vec<_>>();

        sections.push(PracticeSection {
            id: option.id.clone(),
            kind: option.kind.clone(),
            track: option.track.clone(),
            entry: "training".to_string(),
            title: option.title.clone(),
            description: option.description.clone(),
            minutes: option.minutes,
            count: items.len() as i64,
            items,
        });
    }

    let unique_entities: HashSet<&str> = sections
        .iter()
        .flat_map(|section| section.items.iter())
        .map(|item| item.entity_id.as_str())
        .collect();

    Ok(PracticeDraft {
        generated_at: now_at,
        source_count: unique_entities.len() as i64,
        new_word_share: if word_total == 0 {
            0
        } else {
            ((new_word_total as f64 / word_total as f64) * 100.0).round() as i64
        },
        total_items: sections.iter().map(|section| section.count).sum(),
        sections,
    })
}

/* ---------------------------------- 查询 ---------------------------------- */

/// 某题型在题库里实际引用的知识实体（自动去重）。
///
/// 这一步是"题目必须来自知识库"的硬保证：没有出现在 `exercise_entities`
/// 里的实体不会进入草案。
fn candidates_for_kind(conn: &Connection, kind: &str) -> AppResult<Vec<Candidate>> {
    let mut stmt = conn.prepare(
        "SELECT e.id, e.kind, ki.primary_text, ki.secondary_text,
                COALESCE(s.mastery, 0.0), COALESCE(s.state, 'new'),
                COALESCE(s.review_count, 0), s.due_at
           FROM exercises ex
           JOIN exercise_entities ee ON ee.exercise_id = ex.id
           JOIN entities e ON e.id = ee.entity_id AND e.deprecated_at IS NULL
           JOIN knowledge_index ki ON ki.id = e.id
      LEFT JOIN entity_states s ON s.entity_id = e.id
          WHERE ex.kind = ?1 AND ex.deprecated_at IS NULL
          ORDER BY e.rowid",
    )?;

    let rows = stmt.query_map([kind], |row| {
        Ok(Candidate {
            entity_id: row.get(0)?,
            kind: row.get(1)?,
            label: row.get(2)?,
            secondary: row.get(3)?,
            mastery: row.get(4)?,
            state: row.get(5)?,
            review_count: row.get(6)?,
            due_at: row.get(7)?,
            order: 0,
        })
    })?;

    let mut seen = HashSet::new();
    let mut result = Vec::new();
    for row in rows {
        let mut candidate = row?;
        if !seen.insert(candidate.entity_id.clone()) {
            continue;
        }
        candidate.order = result.len();
        result.push(candidate);
    }
    Ok(result)
}

/// 已到期的知识实体（内容来自 `knowledge_index`）。
fn due_candidates(conn: &Connection, now_at: &str, limit: i64) -> AppResult<Vec<Candidate>> {
    let mut stmt = conn.prepare(
        "SELECT e.id, e.kind, ki.primary_text, ki.secondary_text,
                s.mastery, s.state, s.review_count, s.due_at
           FROM entity_states s
           JOIN entities e ON e.id = s.entity_id AND e.deprecated_at IS NULL
           JOIN knowledge_index ki ON ki.id = e.id
          WHERE s.due_at IS NOT NULL AND s.due_at <= ?1
          ORDER BY s.due_at
          LIMIT ?2",
    )?;

    let rows = stmt.query_map(rusqlite::params![now_at, limit], |row| {
        Ok(Candidate {
            entity_id: row.get(0)?,
            kind: row.get(1)?,
            label: row.get(2)?,
            secondary: row.get(3)?,
            mastery: row.get(4)?,
            state: row.get(5)?,
            review_count: row.get(6)?,
            due_at: row.get(7)?,
            order: 0,
        })
    })?;

    let mut result = Vec::new();
    for row in rows {
        let mut candidate = row?;
        candidate.order = result.len();
        result.push(candidate);
    }
    Ok(result)
}

/* ---------------------------------- 挑选 ---------------------------------- */

/// 按"到期 → 新词 → 掌握度低"排序，再按目标新词比例组卷。
///
/// `new_ratio` 只约束新条目占本次挑选的比例，题库里没有新词时自动退化为
/// 全部从已有条目里挑，不会为了凑比例去造生词。
fn select_items(
    candidates: Vec<Candidate>,
    limit: usize,
    now_at: &str,
    new_ratio: f64,
) -> Vec<Candidate> {
    let (new_items, known_items): (Vec<_>, Vec<_>) =
        candidates.into_iter().partition(Candidate::is_new);
    let new_items = rank(new_items, now_at);
    let known_items = rank(known_items, now_at);

    let limit = limit.min(new_items.len() + known_items.len());
    let target_new = if new_items.is_empty() || limit == 0 {
        0
    } else {
        ((limit as f64 * new_ratio).round() as usize).clamp(1, new_items.len())
    };

    let mut new_iter = new_items.into_iter();
    let mut known_iter = known_items.into_iter();
    let mut picked = Vec::with_capacity(limit);

    for _ in 0..target_new {
        if let Some(item) = new_iter.next() {
            picked.push(item);
        }
    }
    while picked.len() < limit {
        match known_iter.next() {
            Some(item) => picked.push(item),
            None => break,
        }
    }
    // 已有条目不够时用剩余新词补齐
    for item in new_iter {
        if picked.len() == limit {
            break;
        }
        picked.push(item);
    }

    picked
}

fn rank(mut items: Vec<Candidate>, now_at: &str) -> Vec<Candidate> {
    items.sort_by(|left, right| {
        right
            .is_due(now_at)
            .cmp(&left.is_due(now_at))
            .then_with(|| {
                left.mastery
                    .partial_cmp(&right.mastery)
                    .unwrap_or(Ordering::Equal)
            })
            .then_with(|| left.order.cmp(&right.order))
    });
    items
}

fn reason_of(candidate: &Candidate, now_at: &str) -> String {
    if candidate.is_new() {
        return if candidate.kind == "word" || candidate.kind == "phrase" {
            "新词".to_string()
        } else {
            "新知识点".to_string()
        };
    }
    if candidate.is_due(now_at) {
        return "到期复习".to_string();
    }
    match candidate.kind.as_str() {
        "grammar" if candidate.mastery < 60.0 => "语法薄弱".to_string(),
        "sentence" => "句子跟读".to_string(),
        _ if candidate.mastery < 40.0 => "掌握度偏低".to_string(),
        _ => "保持熟练".to_string(),
    }
}

fn source_item(candidate: &Candidate, reason: &str) -> PracticeSourceItem {
    PracticeSourceItem {
        entity_id: candidate.entity_id.clone(),
        label: candidate.label.clone(),
        secondary: candidate.secondary.clone(),
        reason: reason.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;
    use crate::repositories::state_repository;

    fn db_with_content() -> Database {
        let db = Database::open_in_memory_with_content().expect("open");
        db.with_tx(|tx| {
            state_repository::ensure_rows_for_all_entities(tx)?;
            Ok(())
        })
        .expect("seed");
        db
    }

    fn candidate(id: &str, kind: &str, state: &str, review_count: i64, mastery: f64) -> Candidate {
        Candidate {
            entity_id: id.to_string(),
            kind: kind.to_string(),
            label: id.to_string(),
            secondary: String::new(),
            mastery,
            state: state.to_string(),
            review_count,
            due_at: None,
            order: 0,
        }
    }

    #[test]
    fn select_items_keeps_about_thirty_percent_new_words() {
        let now = "2026-12-05T00:00:00.000Z";
        let mut pool = Vec::new();
        for index in 0..10 {
            pool.push(candidate(
                &format!("w_known_{index}"),
                "word",
                "learning",
                3,
                40.0 + index as f64,
            ));
        }
        for index in 0..10 {
            pool.push(candidate(&format!("w_new_{index}"), "word", "new", 0, 0.0));
        }

        let picked = select_items(pool, 6, now, NEW_WORD_RATIO);
        assert_eq!(picked.len(), 6);
        assert_eq!(picked.iter().filter(|item| item.is_new()).count(), 2);
    }

    #[test]
    fn draft_only_uses_entities_from_knowledge_base() {
        let db = db_with_content();
        let draft = db
            .with_conn(|conn| draft(conn, Local::now()))
            .expect("draft");

        assert!(!draft.sections.is_empty(), "内容库存在时草案不应为空");
        assert!(draft.total_items > 0);
        assert!((0..=100).contains(&draft.new_word_share));

        db.with_conn(|conn| {
            for section in &draft.sections {
                assert!(!section.items.is_empty(), "段落必须有来源条目");
                for item in &section.items {
                    let exists: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM entities WHERE id = ?1 AND deprecated_at IS NULL",
                        [item.entity_id.as_str()],
                        |row| row.get(0),
                    )?;
                    assert_eq!(exists, 1, "来源条目必须来自知识库：{}", item.entity_id);
                }
            }
            Ok(())
        })
        .expect("verify");
    }

    #[test]
    fn draft_entries_are_existing_training_options_or_review() {
        let db = db_with_content();
        let draft = db
            .with_conn(|conn| draft(conn, Local::now()))
            .expect("draft");

        db.with_conn(|conn| {
            for section in &draft.sections {
                if section.entry == "review" {
                    assert_eq!(section.kind, "review");
                    continue;
                }
                assert_eq!(section.entry, "training");
                let exists: i64 = conn.query_row(
                    "SELECT COUNT(*) FROM training_options WHERE kind = ?1 AND track = ?2",
                    rusqlite::params![section.kind, section.track],
                    |row| row.get(0),
                )?;
                assert_eq!(
                    exists, 1,
                    "训练段落必须复用既有入口：{} / {}",
                    section.kind, section.track
                );
            }
            Ok(())
        })
        .expect("verify");
    }
}

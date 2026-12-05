//! 本地学习记录清理。
//!
//! 语义与前端 mock 的 `clearLearningRecords` 对齐：
//! 删除训练 / 测评 / 复习 / 掌握度事件 / 学习计划，学习态重置为初值；
//! 知识库内容、个人资料与设置全部保留。

use rusqlite::Connection;

use crate::error::AppResult;
use crate::repositories::state_repository;

/// 清理学习记录（调用方负责事务边界）。
pub fn clear(conn: &Connection) -> AppResult<()> {
    // 训练：先删未提交的快照，再删会话（答案 / 分项 / 实体关系由外键级联）
    conn.execute("DELETE FROM training_session_snapshots", [])?;
    conn.execute("DELETE FROM training_sessions", [])?;

    // 测评：分项结果与答案由外键级联
    conn.execute("DELETE FROM assessment_attempts", [])?;

    // 复习日志与掌握度账本
    conn.execute("DELETE FROM review_logs", [])?;
    conn.execute("DELETE FROM mastery_events", [])?;

    // 学习计划：天 / 任务 / 每周目标 / 建议由外键级联
    conn.execute("DELETE FROM study_plans", [])?;

    // 学习态回到初始值，实体本身保留（知识库不受影响）
    state_repository::reset_all(conn)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::{now_iso, Database};
    use rusqlite::params;

    fn count(conn: &Connection, table: &str) -> AppResult<i64> {
        Ok(
            conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })?,
        )
    }

    #[test]
    fn clear_removes_learning_records_but_keeps_content() {
        let db = Database::open_in_memory_with_content().expect("open");
        db.with_tx(|tx| {
            state_repository::ensure_rows_for_all_entities(tx)?;
            let now = now_iso();
            let entity_id: String = tx.query_row("SELECT id FROM entities LIMIT 1", [], |row| {
                row.get(0)
            })?;
            let module_id: String =
                tx.query_row("SELECT id FROM assessment_modules LIMIT 1", [], |row| row.get(0))?;

            tx.execute(
                "INSERT INTO training_session_snapshots
                   (session_id, kind, track, title, difficulty, estimated_minutes,
                    exercises_json, target_entity_ids_json, started_at, created_at)
                 VALUES ('s1', 'multiple-choice', 'vocabulary', 'test', 3, 10, '[]', '[]', ?1, ?1)",
                params![now],
            )?;
            tx.execute(
                "INSERT INTO training_sessions
                   (id, submission_id, session_id, kind, track, title, difficulty, minutes,
                    duration_ms, score, max_score, accuracy, xp, started_at, finished_at, created_at)
                 VALUES ('t1', 'sub-t1', 's1', 'multiple-choice', 'vocabulary', 'test', 3, 10,
                         60000, 8.0, 10.0, 80, 12, ?1, ?1, ?1)",
                params![now],
            )?;
            tx.execute(
                "INSERT INTO assessment_attempts
                   (id, submission_id, module_id, score, accuracy, level, strengths_json,
                    weaknesses_json, recommendation, minutes, finished_at, created_at)
                 VALUES ('a1', 'sub-a1', ?1, 80, 80, 'B1', '[]', '[]', '', 10, ?2, ?2)",
                params![module_id, now],
            )?;
            tx.execute(
                "INSERT INTO review_logs
                   (id, submission_id, entity_id, rating, prev_due_at, next_due_at,
                    prev_interval_days, next_interval_days, ease, mastery_before,
                    mastery_after, xp, at)
                 VALUES ('r1', NULL, ?1, 'good', NULL, ?2, 0, 1, 2.5, 0, 10, 5, ?2)",
                params![entity_id, now],
            )?;
            tx.execute(
                "INSERT INTO mastery_events
                   (id, entity_id, kind, mastery_before, mastery_after, source, ref_id, at)
                 VALUES ('m1', ?1, 'word', 0, 10, 'review', 'r1', ?2)",
                params![entity_id, now],
            )?;
            tx.execute(
                "INSERT INTO study_plans
                   (id, revision, status, generated_by, generated_at, model,
                    difficulty_current, difficulty_suggested, difficulty_reason,
                    difficulty_requires_confirmation, difficulty_override, created_at)
                 VALUES ('p1', 1, 'active', 'seed', ?1, 'test', 3, 3, '', 0, NULL, ?1)",
                params![now],
            )?;
            tx.execute(
                "UPDATE entity_states SET mastery = 80, state = 'mastered', due_at = ?1
                  WHERE entity_id = ?2",
                params![now, entity_id],
            )?;

            clear(tx)?;

            assert_eq!(count(tx, "training_session_snapshots")?, 0);
            assert_eq!(count(tx, "training_sessions")?, 0);
            assert_eq!(count(tx, "assessment_attempts")?, 0);
            assert_eq!(count(tx, "review_logs")?, 0);
            assert_eq!(count(tx, "mastery_events")?, 0);
            assert_eq!(count(tx, "study_plans")?, 0);

            let (mastery, state): (f64, String) = tx.query_row(
                "SELECT mastery, state FROM entity_states WHERE entity_id = ?1",
                params![entity_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            assert_eq!(mastery, 0.0);
            assert_eq!(state, "new");
            assert!(count(tx, "entities")? > 0, "知识库内容必须保留");
            Ok(())
        })
        .expect("clear");
    }
}

//! 语音词库仓储。
//!
//! 词条来源只有一处：`vocabulary`。这里不做"造词"，只把已有单词同步成
//! 可检索的发音词条，并记录识别纠错样本。

use rusqlite::{params, Connection};

use crate::database::now_iso;
use crate::error::AppResult;

/// 一条待检索的词库记录
pub struct LexiconRow {
    pub entity_id: String,
    pub term: String,
    pub phonetic: String,
    pub meaning: String,
    pub vector_json: String,
    pub state: String,
    pub due_at: Option<String>,
}

/// 把 vocabulary 的最新内容同步进 `speech_lexicon`。
///
/// 词条被修改时清空旧向量，后续由服务层重新计算。
pub fn sync_from_vocabulary(conn: &Connection) -> AppResult<()> {
    let now = now_iso();
    conn.execute(
        "INSERT INTO speech_lexicon(entity_id, term, phonetic, meaning, vector, usage_count, updated_at)
         SELECT v.entity_id,
                v.term,
                v.phonetic,
                COALESCE((SELECT m.definition FROM word_meanings m
                           WHERE m.entity_id = v.entity_id
                           ORDER BY m.sort_order LIMIT 1), ''),
                '[]',
                0,
                ?1
           FROM vocabulary v
           JOIN entities e ON e.id = v.entity_id AND e.deprecated_at IS NULL
         ON CONFLICT(entity_id) DO UPDATE SET
                vector = CASE WHEN speech_lexicon.term = excluded.term
                              THEN speech_lexicon.vector ELSE '[]' END,
                term = excluded.term,
                phonetic = excluded.phonetic,
                meaning = excluded.meaning,
                updated_at = excluded.updated_at",
        [&now],
    )?;
    Ok(())
}

/// 还没有向量（或词条变化后失效）的条目
pub fn pending_vectors(conn: &Connection) -> AppResult<Vec<(String, String)>> {
    let mut stmt = conn.prepare(
        "SELECT entity_id, term FROM speech_lexicon WHERE vector = '[]' ORDER BY entity_id",
    )?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

pub fn set_vector(conn: &Connection, entity_id: &str, vector_json: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE speech_lexicon SET vector = ?2, updated_at = ?3 WHERE entity_id = ?1",
        params![entity_id, vector_json, now_iso()],
    )?;
    Ok(())
}

/// 读取全部可检索词条（含学习态，供上下文加权）
pub fn load_lexicon(conn: &Connection) -> AppResult<Vec<LexiconRow>> {
    let mut stmt = conn.prepare(
        "SELECT l.entity_id, l.term, l.phonetic, l.meaning, l.vector,
                COALESCE(s.state, 'new'), s.due_at
           FROM speech_lexicon l
           JOIN entities e ON e.id = l.entity_id AND e.deprecated_at IS NULL
      LEFT JOIN entity_states s ON s.entity_id = l.entity_id
          ORDER BY l.term",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok(LexiconRow {
            entity_id: row.get(0)?,
            term: row.get(1)?,
            phonetic: row.get(2)?,
            meaning: row.get(3)?,
            vector_json: row.get(4)?,
            state: row.get(5)?,
            due_at: row.get(6)?,
        })
    })?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

/// 命中一次就累计，后续检索可以把常用词排在前面
pub fn bump_usage(conn: &Connection, entity_id: &str) -> AppResult<()> {
    conn.execute(
        "UPDATE speech_lexicon SET usage_count = usage_count + 1, updated_at = ?2
          WHERE entity_id = ?1",
        params![entity_id, now_iso()],
    )?;
    Ok(())
}

/// 记录"听错 -> 纠正"的样本，供后续个性化调整
pub fn record_correction(
    conn: &Connection,
    raw: &str,
    corrected: &str,
    entity_id: Option<&str>,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO speech_corrections(raw, corrected, entity_id, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![raw, corrected, entity_id, now_iso()],
    )?;
    Ok(())
}

pub fn count(conn: &Connection) -> AppResult<i64> {
    Ok(conn.query_row("SELECT COUNT(*) FROM speech_lexicon", [], |row| row.get(0))?)
}

/// 流式识别的热词表：常用词 + 长词优先，最多 `limit` 条。
///
/// 只取纯字母/空格/连字符/撇号的词条，避免把中文释义、标点当成热词送进模型。
pub fn hotwords(conn: &Connection, limit: i64) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT l.term
           FROM speech_lexicon l
           JOIN entities e ON e.id = l.entity_id AND e.deprecated_at IS NULL
          ORDER BY l.usage_count DESC, LENGTH(l.term) DESC, l.term ASC
          LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |row| row.get::<_, String>(0))?;

    let mut result = Vec::new();
    for row in rows {
        let term = row?;
        let usable = term.chars().any(|ch| ch.is_ascii_alphabetic())
            && term
                .chars()
                .all(|ch| ch.is_ascii_alphabetic() || ch == ' ' || ch == '-' || ch == '\'');
        if usable {
            result.push(term);
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;

    #[test]
    fn hotwords_are_plain_english_terms_only() {
        let db = Database::open_in_memory_with_content().expect("open");
        let terms = db
            .with_tx(|tx| {
                sync_from_vocabulary(tx)?;
                hotwords(tx, 200)
            })
            .expect("hotwords");

        assert!(!terms.is_empty(), "种子词库应有可用热词");
        assert!(terms
            .iter()
            .all(|term| term.chars().any(|ch| ch.is_ascii_alphabetic())));
    }
}

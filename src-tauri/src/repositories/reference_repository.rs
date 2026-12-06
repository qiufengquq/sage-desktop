//! 英语规范库仓储：只读查询，按等级排序。
//!
//! 条目由内容包同步，不在运行时写入；因此这里没有事务与写入逻辑。

use rusqlite::{params, Connection};

use crate::error::AppResult;
use crate::models::reference::{ReferenceGrammar, ReferenceWord};

/// 等级排序：按 CEFR 从低到高，不按字母序
const LEVEL_ORDER: &str = "CASE level \
     WHEN 'A1' THEN 1 WHEN 'A2' THEN 2 WHEN 'B1' THEN 3 \
     WHEN 'B2' THEN 4 WHEN 'C1' THEN 5 ELSE 6 END";

fn decode_list<T: serde::de::DeserializeOwned>(raw: &str) -> Vec<T> {
    serde_json::from_str(raw).unwrap_or_default()
}

/// 查询语法条目。`level` 为空表示全部；`keyword` 为空表示不过滤。
pub fn query_grammar(
    conn: &Connection,
    level: Option<&str>,
    keyword: &str,
    limit: i64,
) -> AppResult<Vec<ReferenceGrammar>> {
    let sql = format!(
        "SELECT id, level, category, title, title_en, structure, summary, examples_json, pitfalls_json
           FROM reference_grammar
          WHERE (?1 IS NULL OR level = ?1)
            AND (?2 = '' OR title LIKE ?3 OR title_en LIKE ?3 OR summary LIKE ?3 OR structure LIKE ?3)
          ORDER BY {LEVEL_ORDER}, sort_order
          LIMIT ?4"
    );

    let pattern = format!("%{}%", keyword.trim());
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![level, keyword.trim(), pattern, limit], |row| {
        Ok(ReferenceGrammar {
            id: row.get(0)?,
            level: row.get(1)?,
            category: row.get(2)?,
            title: row.get(3)?,
            title_en: row.get(4)?,
            structure: row.get(5)?,
            summary: row.get(6)?,
            examples: decode_list(&row.get::<_, String>(7)?),
            pitfalls: decode_list(&row.get::<_, String>(8)?),
        })
    })?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

/// 查询词汇条目，规则与语法一致
pub fn query_words(
    conn: &Connection,
    level: Option<&str>,
    keyword: &str,
    limit: i64,
) -> AppResult<Vec<ReferenceWord>> {
    let sql = format!(
        "SELECT id, level, term, phonetic, pos, meaning, example, example_zh, roots_json
           FROM reference_words
          WHERE (?1 IS NULL OR level = ?1)
            AND (?2 = '' OR term LIKE ?3 OR meaning LIKE ?3 OR pos LIKE ?3)
          ORDER BY {LEVEL_ORDER}, sort_order
          LIMIT ?4"
    );

    let pattern = format!("%{}%", keyword.trim());
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![level, keyword.trim(), pattern, limit], |row| {
        Ok(ReferenceWord {
            id: row.get(0)?,
            level: row.get(1)?,
            term: row.get(2)?,
            phonetic: row.get(3)?,
            pos: row.get(4)?,
            meaning: row.get(5)?,
            example: row.get(6)?,
            example_zh: row.get(7)?,
            roots: decode_list(&row.get::<_, String>(8)?),
        })
    })?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

pub fn grammar_level_counts(conn: &Connection) -> AppResult<Vec<(String, i64)>> {
    let mut stmt = conn.prepare("SELECT level, COUNT(*) FROM reference_grammar GROUP BY level")?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

pub fn word_level_counts(conn: &Connection) -> AppResult<Vec<(String, i64)>> {
    let mut stmt = conn.prepare("SELECT level, COUNT(*) FROM reference_words GROUP BY level")?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

pub fn grammar_category_counts(conn: &Connection) -> AppResult<Vec<(String, i64)>> {
    let mut stmt = conn.prepare(
        "SELECT category, COUNT(*) FROM reference_grammar GROUP BY category ORDER BY COUNT(*) DESC",
    )?;
    let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;

    let mut result = Vec::new();
    for row in rows {
        result.push(row?);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;

    #[test]
    fn reference_content_is_level_ordered() {
        let db = Database::open_in_memory_with_content().expect("open");
        db.with_conn(|conn| {
            let all = query_grammar(conn, None, "", 200)?;
            assert_eq!(all.first().map(|item| item.level.as_str()), Some("A1"));
            assert_eq!(all.last().map(|item| item.level.as_str()), Some("C2"));

            let b1 = query_grammar(conn, Some("B1"), "", 200)?;
            assert!(!b1.is_empty());
            assert!(b1.iter().all(|item| item.level == "B1"));

            let words = query_words(conn, Some("C1"), "", 200)?;
            assert!(words.iter().all(|item| item.level == "C1"));
            Ok(())
        })
        .expect("query");
    }

    #[test]
    fn keyword_search_covers_title_and_meaning() {
        let db = Database::open_in_memory_with_content().expect("open");
        db.with_conn(|conn| {
            let grammar = query_grammar(conn, None, "passive", 200)?;
            assert!(grammar.iter().any(|item| item.id.contains("passive")));

            let words = query_words(conn, None, "苹果", 200)?;
            assert_eq!(words.first().map(|item| item.term.as_str()), Some("apple"));
            Ok(())
        })
        .expect("search");
    }
}

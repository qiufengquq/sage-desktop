//! 英语规范库服务：统计与查询。
//!
//! 只读：内容由内容包同步，导入/修改不在本模块的职责内。
//! `kind` 与 `limit` 在这里收敛，避免异常参数直接落到 SQL。

use std::collections::HashMap;

use rusqlite::Connection;

use crate::error::{AppError, AppResult};
use crate::models::reference::{
    ReferenceCategoryStat, ReferenceLevelStat, ReferenceOverview, ReferenceQueryResult,
};
use crate::repositories::reference_repository as repo;

/// 与前端 `REFERENCE_VERSION` 保持一致
pub const REFERENCE_VERSION: &str = "ref-v1";

const LEVELS: [&str; 6] = ["A1", "A2", "B1", "B2", "C1", "C2"];
const DEFAULT_LIMIT: i64 = 50;
const MAX_LIMIT: i64 = 200;

pub fn overview(conn: &Connection) -> AppResult<ReferenceOverview> {
    let grammar_counts: HashMap<String, i64> =
        repo::grammar_level_counts(conn)?.into_iter().collect();
    let word_counts: HashMap<String, i64> = repo::word_level_counts(conn)?.into_iter().collect();

    let levels = LEVELS
        .iter()
        .map(|level| ReferenceLevelStat {
            level: (*level).to_string(),
            grammar_count: *grammar_counts.get(*level).unwrap_or(&0),
            word_count: *word_counts.get(*level).unwrap_or(&0),
        })
        .collect::<Vec<_>>();

    let grammar_total = levels.iter().map(|item| item.grammar_count).sum();
    let word_total = levels.iter().map(|item| item.word_count).sum();

    let categories = repo::grammar_category_counts(conn)?
        .into_iter()
        .map(|(category, count)| ReferenceCategoryStat { category, count })
        .collect();

    Ok(ReferenceOverview {
        version: REFERENCE_VERSION.to_string(),
        levels,
        grammar_total,
        word_total,
        categories,
    })
}

/// 查询规范库。`kind` 只能是 grammar / word，空表示两者都查。
pub fn query(
    conn: &Connection,
    level: Option<&str>,
    kind: Option<&str>,
    keyword: Option<&str>,
    limit: Option<i64>,
) -> AppResult<ReferenceQueryResult> {
    let level = level.map(str::trim).filter(|value| !value.is_empty());
    if let Some(value) = level {
        if !LEVELS.contains(&value) {
            return Err(AppError::invalid(format!("未知等级：{value}")));
        }
    }

    let kind = kind.map(str::trim).filter(|value| !value.is_empty());
    if let Some(value) = kind {
        if value != "grammar" && value != "word" {
            return Err(AppError::invalid(format!("未知类型：{value}")));
        }
    }

    let keyword = keyword.unwrap_or("").trim();
    let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);

    let grammar = if kind == Some("word") {
        Vec::new()
    } else {
        repo::query_grammar(conn, level, keyword, limit)?
    };

    let words = if kind == Some("grammar") {
        Vec::new()
    } else {
        repo::query_words(conn, level, keyword, limit)?
    };

    Ok(ReferenceQueryResult { grammar, words })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::Database;

    fn seeded() -> Database {
        Database::open_in_memory_with_content().expect("open")
    }

    #[test]
    fn overview_covers_all_levels() {
        let db = seeded();
        db.with_conn(|conn| {
            let overview = overview(conn)?;
            assert_eq!(overview.levels.len(), 6);
            assert_eq!(overview.grammar_total, 49);
            assert_eq!(overview.word_total, 48);
            assert_eq!(overview.levels[0].level, "A1");
            assert!(overview.categories.len() >= 6);
            Ok(())
        })
        .expect("overview");
    }

    #[test]
    fn query_rejects_unknown_arguments() {
        let db = seeded();
        let bad_level = db.with_conn(|conn| query(conn, Some("D1"), None, None, None));
        assert!(bad_level.is_err(), "未知等级应报错");

        let bad_kind = db.with_conn(|conn| query(conn, None, Some("sentence"), None, None));
        assert!(bad_kind.is_err(), "未知类型应报错");
    }

    #[test]
    fn limit_is_clamped() {
        let db = seeded();
        db.with_conn(|conn| {
            let result = query(conn, None, Some("grammar"), None, Some(9999))?;
            assert!(result.grammar.len() <= 200);
            assert!(result.words.is_empty(), "kind=grammar 不应返回词汇");
            Ok(())
        })
        .expect("query");
    }
}

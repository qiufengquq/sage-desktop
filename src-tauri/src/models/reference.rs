//! 英语规范库 DTO，与 `src/types/reference.ts` 一一对应（camelCase）。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceGrammar {
    pub id: String,
    pub level: String,
    pub category: String,
    pub title: String,
    pub title_en: String,
    pub structure: String,
    pub summary: String,
    pub examples: Vec<String>,
    pub pitfalls: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceWord {
    pub id: String,
    pub level: String,
    pub term: String,
    pub phonetic: String,
    pub pos: String,
    pub meaning: String,
    pub example: String,
    pub example_zh: String,
    pub roots: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceLevelStat {
    pub level: String,
    pub grammar_count: i64,
    pub word_count: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceCategoryStat {
    pub category: String,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceOverview {
    pub version: String,
    pub levels: Vec<ReferenceLevelStat>,
    pub grammar_total: i64,
    pub word_total: i64,
    pub categories: Vec<ReferenceCategoryStat>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReferenceQueryResult {
    pub grammar: Vec<ReferenceGrammar>,
    pub words: Vec<ReferenceWord>,
}

//! AI 练习草案读模型（对应 `src/types/ai-practice.ts`）。
//!
//! 约束：题目与知识点**只能来自知识库已有内容**，题型复用现有训练入口，
//! 不凭空生成题库里不存在的知识点。生成结果只作为草案展示，实际作答仍走
//! `training_start` / `review_queue` 等既有闭环。

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeSourceItem {
    pub entity_id: String,
    pub label: String,
    pub secondary: String,
    /// 为什么选中它：到期 / 新词 / 掌握度偏低 / 语法薄弱 / 句子跟读
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeSection {
    pub id: String,
    /// 题型标识，与 `ExerciseKind` 保持一致；复习段落固定为 `"review"`
    pub kind: String,
    pub track: String,
    /// 计划去哪个已有入口完成（review / training）
    pub entry: String,
    pub title: String,
    pub description: String,
    pub minutes: i64,
    pub count: i64,
    pub items: Vec<PracticeSourceItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PracticeDraft {
    pub generated_at: String,
    /// 参与生成的知识库条目数
    pub source_count: i64,
    /// 新词占比（0–100），目标约 30%
    pub new_word_share: i64,
    pub total_items: i64,
    pub sections: Vec<PracticeSection>,
}

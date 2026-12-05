//! 学习引擎 DTO：与 `src/types/engine.ts` 一一对应（camelCase）。
//!
//! `built_in` 与 `is_default` 只描述来源与默认标记，前端用来决定
//! "显示系统默认"还是"允许删除"。

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LearningModel {
    pub id: String,
    pub name: String,
    pub description: String,
    pub focus_minutes: i64,
    pub daily_minutes: i64,
    pub new_ratio: f64,
    pub fun_weight: f64,
    /// review | balanced | new
    pub bias: String,
    pub peak_hours: Vec<i64>,
    pub rules: Vec<String>,
    pub built_in: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudyMethod {
    pub id: String,
    pub name: String,
    /// memory | input | output | analysis | habit
    pub category: String,
    pub summary: String,
    pub best_for: String,
    pub steps: Vec<String>,
    pub minutes: i64,
    pub intensity: i64,
    pub fun: i64,
    pub tags: Vec<String>,
    pub built_in: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Persona {
    pub id: String,
    pub name: String,
    pub role: String,
    /// strict | warm | playful | calm | custom
    pub tone: String,
    pub traits: Vec<String>,
    pub speech_style: Vec<String>,
    pub avoid: Vec<String>,
    pub opening: String,
    pub system_prompt: String,
    pub built_in: bool,
}

/// 当前启用的三项；同一时刻各只有一个生效
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSelection {
    pub model_id: String,
    pub method_id: String,
    pub persona_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSnapshot {
    pub models: Vec<LearningModel>,
    pub methods: Vec<StudyMethod>,
    pub personas: Vec<Persona>,
    pub selection: EngineSelection,
}

/// 统一导入包。前端保证顶层带 `kind`，这里用 tagged enum 直接校验。
#[derive(Debug, Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum EngineKit {
    Model { models: Vec<LearningModel> },
    Method { methods: Vec<StudyMethod> },
    Persona { personas: Vec<Persona> },
}

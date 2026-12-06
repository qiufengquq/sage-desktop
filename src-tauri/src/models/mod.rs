//! 与前端 TS 类型一一对应的数据结构。
//!
//! 命名约定：字段用 snake_case，序列化输出统一 `#[serde(rename_all = "camelCase")]`，
//! 保证前端拿到的 JSON 与 `src/types/*.ts` 完全一致（不需要前端做任何转换）。

pub mod ai;
pub mod ai_practice;
pub mod assessment;
pub mod dashboard;
pub mod engine;
pub mod exercise;
pub mod knowledge;
pub mod plan;
pub mod reference;
pub mod review;
pub mod speech;
pub mod state;
pub mod tts;
pub mod user;

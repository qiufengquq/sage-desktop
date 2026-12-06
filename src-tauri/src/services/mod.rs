//! 业务编排层：事务边界与跨仓储组合都在这里，命令层只负责调度。

pub mod analytics_service;
pub mod answer_service;
pub mod assessment_service;
pub mod dashboard_service;
pub mod engine_service;
pub mod knowledge_service;
pub mod local_data_service;
pub mod plan_service;
pub mod practice_service;
pub mod reference_service;
pub mod review_service;
pub mod speech_local;
pub mod speech_service;
pub mod speech_stream;
pub mod state_updater;
pub mod training_service;
pub mod tts_catalog;
pub mod tts_service;

//! 语音输入命令。
//!
//! 三条链路都在本机完成：
//!   1. `speech_recognize`：任何识别文本都可以进来，用本地发音词库 + 上下文纠错；
//!   2. `speech_local_listen`：内置 sherpa-onnx 模型把整段录音转成文字，
//!      `speech_local_status` 查询模型是否就位；
//!   3. `speech_stream_*`：流式模型边说边出字，松开后再用 2 复核终稿。
//!
//! 不调用系统语音组件，也不请求任何服务商接口。

use tauri::AppHandle;

use crate::commands::{blocking, db};
use crate::error::AppResult;
use crate::models::speech::{SpeechLocalStatus, SpeechLocalTranscript, SpeechRecognitionView};
use crate::services::{speech_local, speech_service, speech_stream};

/// 用本地发音词库纠正识别文本。
///
/// `context_entity_ids` 来自当前练习草案 / 正在学习的词，用来提高这些词的权重。
#[tauri::command]
pub async fn speech_recognize(
    app: AppHandle,
    text: String,
    context_entity_ids: Option<Vec<String>>,
    page: Option<String>,
) -> AppResult<SpeechRecognitionView> {
    let db = db(&app);
    let context = context_entity_ids.unwrap_or_default();
    blocking(move || {
        db.with_tx(|tx| speech_service::recognize(tx, &text, &context, page.as_deref()))
    })
    .await
}

/// 查询内置离线语音模型是否就位。
#[tauri::command]
pub async fn speech_local_status(app: AppHandle) -> AppResult<SpeechLocalStatus> {
    Ok(speech_local::status(&app))
}

/// 用内置模型识别一段录音。
///
/// `pcm_base64`：小端 16bit 单声道 PCM；`sample_rate`：采集采样率（默认 16kHz）。
#[tauri::command]
pub async fn speech_local_listen(
    app: AppHandle,
    pcm_base64: String,
    sample_rate: Option<u32>,
) -> AppResult<SpeechLocalTranscript> {
    let rate = sample_rate.unwrap_or(16_000);
    blocking(move || speech_local::listen(&app, &pcm_base64, rate)).await
}

/// 开始一次流式识别：说话过程中就能拿到文字。
#[tauri::command]
pub async fn speech_stream_start(app: AppHandle) -> AppResult<()> {
    blocking(move || speech_stream::start(&app)).await
}

/// 追加一段音频，返回当前累计文本（可能还是空串）。
#[tauri::command]
pub async fn speech_stream_feed(
    pcm_base64: String,
    sample_rate: Option<u32>,
) -> AppResult<String> {
    let rate = sample_rate.unwrap_or(16_000);
    blocking(move || speech_stream::feed(&pcm_base64, rate)).await
}

/// 结束流式识别，返回最后的文本并释放音频流。
#[tauri::command]
pub async fn speech_stream_stop() -> AppResult<String> {
    blocking(speech_stream::stop).await
}

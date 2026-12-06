//! 离线语音合成命令。
//!
//! 模型内置：`tts_status` 只报告音色清单与模型是否就位；
//! 模型缺失时前端回退系统语音，不会调用 `tts_speak`。

use tauri::AppHandle;

use crate::commands::blocking;
use crate::error::AppResult;
use crate::models::tts::{TtsAudio, TtsStatus};
use crate::services::{tts_catalog, tts_service};

#[tauri::command]
pub async fn tts_status(app: AppHandle) -> AppResult<TtsStatus> {
    blocking(move || Ok(tts_catalog::status(&app))).await
}

/// 合成单句语音，返回 WAV base64（前端负责播放、排队与打断）
#[tauri::command]
pub async fn tts_speak(
    app: AppHandle,
    text: String,
    voice_id: Option<String>,
    speed: Option<f32>,
) -> AppResult<TtsAudio> {
    blocking(move || {
        tts_service::synthesize(
            &app,
            &text,
            voice_id.unwrap_or_default().as_str(),
            speed.unwrap_or(0.92),
        )
    })
    .await
}

//! 语音输入命令。
//!
//! 两条链路：
//!   1. `speech_recognize`：任何识别引擎的结果都可以进来，用本地词库 + 上下文纠错；
//!   2. `speech_transcribe`：WebView 录音后交给 OpenAI 兼容的
//!      `/audio/transcriptions`，解决 WebView2 没有 Web Speech API 的问题。
//!
//! 本地词库只从 `vocabulary` 同步，不生成词库外的词（见 `services/speech_service.rs`）。

use tauri::{AppHandle, Manager};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use reqwest::multipart::{Form, Part};
use serde_json::Value;

use crate::ai::secrets;
use crate::commands::{blocking, db};
use crate::error::{AppError, AppResult};
use crate::models::speech::{
    SpeechLocalStatus, SpeechLocalTranscript, SpeechRecognitionView, SpeechTranscriptionView,
};
use crate::repositories::speech_repository;
use crate::services::{speech_local, speech_service};
use crate::state::AppState;

/// 录音体积上限：25MB，避免异常请求
const MAX_AUDIO_BYTES: usize = 25 * 1024 * 1024;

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

/// 查询本机是否具备离线英语识别能力（Windows 语音包）。
#[tauri::command]
pub async fn speech_local_status() -> AppResult<SpeechLocalStatus> {
    blocking(speech_local::status).await
}

/// 用 Windows 自带识别器做一次离线听写。
///
/// `language` 缺省时优先中文、其次英文；英语 + 词库用 grammar 约束候选，
/// 中文等其它语言走自由听写，把整句转成文字。
#[tauri::command]
pub async fn speech_local_listen(
    app: AppHandle,
    seconds: Option<u64>,
    language: Option<String>,
) -> AppResult<SpeechLocalTranscript> {
    let db = db(&app);
    let seconds = seconds.unwrap_or(8);
    blocking(move || {
        let terms = db.with_tx(|tx| {
            speech_repository::sync_from_vocabulary(tx)?;
            let rows = speech_repository::load_lexicon(tx)?;
            Ok(rows
                .into_iter()
                .map(|row| row.term)
                .take(400)
                .collect::<Vec<_>>())
        })?;
        speech_local::listen(&terms, seconds, language.as_deref())
    })
    .await
}

/// 录音转写：把前端录到的音频转发给当前服务商的 `/audio/transcriptions`。
///
/// 只使用服务商已保存的密钥，密钥不进入日志、不返回前端。
#[tauri::command]
pub async fn speech_transcribe(
    app: AppHandle,
    provider_id: Option<String>,
    model: Option<String>,
    mime: String,
    audio_base64: String,
) -> AppResult<SpeechTranscriptionView> {
    let bytes = BASE64
        .decode(audio_base64.as_bytes())
        .map_err(|_| AppError::invalid("音频数据不是合法的 base64"))?;
    if bytes.is_empty() {
        return Err(AppError::invalid("没有录到声音"));
    }
    if bytes.len() > MAX_AUDIO_BYTES {
        return Err(AppError::invalid("录音过长，请控制在 25MB 以内"));
    }

    let ai = app.state::<AppState>().ai.clone();
    let snapshot = ai.snapshot();
    let provider = match provider_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(id) => snapshot
            .providers
            .iter()
            .find(|item| item.id == id)
            .ok_or_else(|| AppError::not_found(format!("AI Provider {id}")))?
            .clone(),
        None => snapshot
            .providers
            .iter()
            .find(|item| item.enabled && item.has_api_key)
            .cloned()
            .ok_or_else(|| {
                AppError::new(
                    "unavailable",
                    "还没有可用的语音转写服务商，请先在设置中配置密钥",
                )
            })?,
    };

    if provider.protocol == "anthropic" {
        return Err(AppError::invalid(
            "Anthropic 协议没有语音转写接口，请换用 OpenAI 兼容服务商",
        ));
    }

    let api_key = secrets::load(ai.data_dir())?
        .get(&provider.id)
        .cloned()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| AppError::new("unauthorized", "该服务商还没有保存 API Key"))?;

    let model = model
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| audio_model(&provider.models))
        .unwrap_or_else(|| "whisper-1".to_string());

    let mime = mime.trim();
    let mime = if mime.is_empty() {
        "audio/webm"
    } else {
        mime
    };
    let filename = format!("speech.{}", audio_extension(mime));

    let client = reqwest::Client::builder()
        .user_agent(format!("sage/{}", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(90))
        .build()
        .map_err(|_| AppError::internal("无法初始化网络请求，请检查系统代理设置后重试"))?;

    // 部分服务商的 base_url 不带版本段（如 https://api.deepseek.com），
    // 先用原地址发一次，只有 404 再补 `/v1` 重试，
    // 避免把"路径没写全"误判成"服务商不支持语音转写"。
    let candidates = transcription_urls(&provider.base_url);
    let mut last_error: Option<AppError> = None;

    for (index, url) in candidates.iter().enumerate() {
        let form = build_form(bytes.clone(), mime, &filename, &model)?;
        let response = client
            .post(url.as_str())
            .bearer_auth(&api_key)
            .multipart(form)
            .send()
            .await
            .map_err(|_| {
                AppError::new(
                    "unavailable",
                    "语音转写请求没有送达，请检查网络连接和服务商 Base URL 是否正确",
                )
            })?;

        let status = response.status();
        if status.is_success() {
            let raw = response
                .text()
                .await
                .map_err(|_| AppError::new("unavailable", "读取语音转写结果失败，请重试"))?;
            let text = extract_text(&raw);
            if text.is_empty() {
                return Err(AppError::new("unavailable", "语音转写没有返回文字"));
            }
            return Ok(SpeechTranscriptionView {
                text,
                provider_id: provider.id.clone(),
                model: model.clone(),
            });
        }

        let body = response.text().await.unwrap_or_default();
        let error = transcription_error(status, url, &body, &model);
        if status.as_u16() == 404 && index + 1 < candidates.len() {
            last_error = Some(error);
            continue;
        }
        return Err(error);
    }

    Err(last_error.unwrap_or_else(|| AppError::new("unavailable", "语音转写请求没有完成")))
}

/// 语音转写的候选地址：`{base}/audio/transcriptions`。
///
/// `base_url` 没有版本段（`/v1`、`/v3`、`/v1beta` …）时，再补一个 `/v1` 前缀，
/// 兼容 DeepSeek 这类"文档地址不带 /v1"的服务商。
fn transcription_urls(base_url: &str) -> Vec<String> {
    let base = base_url.trim().trim_end_matches('/');
    let mut urls = vec![format!("{base}/audio/transcriptions")];
    if !has_version_segment(base) {
        urls.push(format!("{base}/v1/audio/transcriptions"));
    }
    urls
}

fn has_version_segment(base: &str) -> bool {
    let path = base.split("://").nth(1).unwrap_or(base);
    let path = path.split(['?', '#']).next().unwrap_or(path);
    path.split('/').skip(1).any(|segment| {
        segment
            .to_ascii_lowercase()
            .strip_prefix('v')
            .and_then(|rest| rest.chars().next())
            .map_or(false, |first| first.is_ascii_digit())
    })
}

fn build_form(bytes: Vec<u8>, mime: &str, filename: &str, model: &str) -> AppResult<Form> {
    let part = Part::bytes(bytes)
        .file_name(filename.to_string())
        .mime_str(mime)
        .map_err(|_| AppError::invalid("音频格式不受支持"))?;
    Ok(Form::new()
        .part("file", part)
        .text("model", model.to_string())
        .text("response_format", "json"))
}

/// 把上游状态码翻译成可执行的提示。
///
/// 404 有两种可能：地址下没有这个端点（服务商不支持），或模型不存在。
/// 只有把上游响应体带回来才分得清，否则用户看到的永远是同一句话。
fn transcription_error(
    status: reqwest::StatusCode,
    url: &str,
    body: &str,
    model: &str,
) -> AppError {
    let code = match status.as_u16() {
        401 | 403 => "unauthorized",
        404 => "not_found",
        413 => "invalid_argument",
        429 => "rate_limited",
        _ => "unavailable",
    };

    let snippet = body_snippet(body);
    let mentions_model = snippet.to_ascii_lowercase().contains("model");
    let hint = match status.as_u16() {
        404 if mentions_model => format!(
            "该服务商找不到模型 {model}，请换成它的语音转写模型（如 whisper-1 / whisper-large-v3）"
        ),
        404 => "这个地址下没有 /audio/transcriptions 接口：该服务商的 API 里没有语音转写（DeepSeek、Moonshot、Gemini 兼容端点这类对话服务商都没有）。可以换成 OpenAI / Groq / 硅基流动，或用 Windows 离线识别：先安装英语语音包 Add-WindowsCapability -Online -Name Language.Speech~~~en-US~0.0.1.0".to_string(),
        401 | 403 => "密钥无效，或该账号没有语音转写权限".to_string(),
        413 => "录音超过服务商的文件大小限制".to_string(),
        429 => "请求过于频繁或额度已用尽，请稍后重试".to_string(),
        _ => "请检查服务商地址、音频模型与账号额度".to_string(),
    };

    let request = format!("POST {url}，model={model}");
    let detail = if snippet.is_empty() {
        request
    } else {
        format!("{request}；上游响应：{snippet}")
    };
    AppError::new(code, format!("语音转写返回 HTTP {status}：{hint}（{detail}）"))
}

/// 上游响应体压成一行并截断，避免把整页 HTML 错误塞进界面
fn body_snippet(body: &str) -> String {
    let compact = body.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.chars().count() <= 200 {
        compact
    } else {
        let head: String = compact.chars().take(200).collect();
        format!("{head}…")
    }
}

fn audio_model(models: &[String]) -> Option<String> {
    models
        .iter()
        .find(|model| {
            let lower = model.to_lowercase();
            ["whisper", "transcribe", "audio", "voice", "stt", "asr"]
                .iter()
                .any(|keyword| lower.contains(keyword))
        })
        .cloned()
}

fn audio_extension(mime: &str) -> &'static str {
    match mime {
        "audio/wav" | "audio/wave" | "audio/x-wav" => "wav",
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" => "m4a",
        "audio/ogg" => "ogg",
        "audio/mpeg" => "mp3",
        _ => "webm",
    }
}

/// 兼容 OpenAI `{ "text": "..." }` 与部分服务商的 `{ "results": [{ "text": ... }] }`
fn extract_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
        return trimmed.to_string();
    };

    value
        .get("text")
        .and_then(Value::as_str)
        .or_else(|| {
            value
                .get("results")
                .and_then(Value::as_array)
                .and_then(|items| items.first())
                .and_then(|item| item.get("text"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .unwrap_or_default()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_payload_is_supported() {
        assert_eq!(extract_text(r#"{"text":" hello world "}"#), "hello world");
    }

    #[test]
    fn results_payload_is_supported() {
        assert_eq!(
            extract_text(r#"{"results":[{"text":"pacific ocean"}]}"#),
            "pacific ocean"
        );
    }

    #[test]
    fn plain_text_payload_is_supported() {
        assert_eq!(extract_text("just words"), "just words");
    }

    #[test]
    fn audio_models_are_detected() {
        assert_eq!(
            audio_model(&["deepseek-chat".to_string(), "whisper-1".to_string()]),
            Some("whisper-1".to_string())
        );
        assert_eq!(
            audio_model(&["gpt-4o-mini".to_string(), "glm-4-voice".to_string()]),
            Some("glm-4-voice".to_string())
        );
        assert_eq!(audio_model(&["deepseek-chat".to_string()]), None);
    }

    #[test]
    fn mime_maps_to_file_extension() {
        assert_eq!(audio_extension("audio/wav"), "wav");
        assert_eq!(audio_extension("audio/webm;codecs=opus"), "webm");
    }

    #[test]
    fn transcription_url_adds_v1_when_missing() {
        assert_eq!(
            transcription_urls("https://api.deepseek.com"),
            vec![
                "https://api.deepseek.com/audio/transcriptions".to_string(),
                "https://api.deepseek.com/v1/audio/transcriptions".to_string(),
            ]
        );
    }

    #[test]
    fn transcription_url_keeps_existing_version() {
        for base in [
            "https://api.openai.com/v1",
            "https://api.groq.com/openai/v1",
            "https://ark.cn-beijing.volces.com/api/v3",
            "https://generativelanguage.googleapis.com/v1beta/openai",
        ] {
            assert_eq!(
                transcription_urls(base),
                vec![format!("{base}/audio/transcriptions")],
                "base={base}"
            );
        }
    }

    #[test]
    fn body_snippet_is_compacted_and_truncated() {
        assert_eq!(body_snippet("  a \n b  "), "a b");
        let long = "x".repeat(500);
        assert_eq!(body_snippet(&long).chars().count(), 201);
    }
}

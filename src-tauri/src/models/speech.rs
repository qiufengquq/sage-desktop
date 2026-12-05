//! 语音输入的读写模型。对应 `src/types/speech.ts`。
//!
//! 识别结果只包含"听错的词 -> 词库里的词"，不返回题库外内容。

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechMatchView {
    /// 识别引擎给出的原词
    pub token: String,
    /// 词库中匹配到的词/短语
    pub term: String,
    pub entity_id: String,
    /// 0–1，包含上下文加权后的分数
    pub score: f64,
    /// 是否来自当前页面/练习草案的上下文
    pub in_context: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechRecognitionView {
    /// 用本地词库纠正后的文本
    pub corrected_text: String,
    pub matches: Vec<SpeechMatchView>,
    /// 当前本地发音词库规模
    pub lexicon_size: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechTranscriptionView {
    pub text: String,
    pub provider_id: String,
    pub model: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechLocalStatus {
    /// 是否安装了 en-US 的本地语音识别器
    pub available: bool,
    /// 本机已安装的识别器语言
    pub cultures: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeechLocalTranscript {
    pub text: String,
    /// 本次实际使用的识别器语言（如 `zh-CN` / `en-US`）
    pub culture: String,
}

//! 离线语音合成 DTO。
//!
//! 设计变更：从"多个单语模型 + 按需下载"改为"一个 Kokoro 双语模型 + 成对音色"：
//! - 模型文件随构建机本地安装（`resources/models/tts/kokoro`），仓库只保存清单；
//! - 音色通过 `speakerId` 切换，中英各一个实例、同一套 pair 编号；
//! - 不再有下载进度与硬件推荐。

use serde::{Deserialize, Serialize};

/// 一个可用的音色（manifest 里的条目）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoice {
    /// 运行期 id：`en#0` / `zh#0`
    pub id: String,
    /// 所属模型包
    pub package: String,
    /// en | zh
    pub lang: String,
    pub speaker_id: i32,
    /// 展示名，例如「女声 A」
    pub name: String,
    /// 配对编号：同 pair 的英文与中文音色一起切换
    pub pair: String,
    /// 一句话描述，用于试听前的预期
    pub description: String,
}

/// 一个模型包。`kind` 决定用哪套 C API 配置：
/// - `kokoro`（默认）：Kokoro 多语言模型，靠 voices.bin + espeak 数据；
/// - `vits`：VITS / MeloTTS 中英混合，靠 lexicon + jieba 词典，多音字按词消歧。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsPackage {
    pub id: String,
    /// 相对 `resources/models/tts` 的目录
    pub dir: String,
    #[serde(default = "default_kind")]
    pub kind: String,
    pub model: String,
    /// Kokoro 专用：音色向量表
    pub voices: Option<String>,
    pub tokens: String,
    /// 相对目录：espeak-ng-data（Kokoro 必需；MeloTTS 不用）
    pub data_dir: Option<String>,
    /// 相对目录：jieba 词典（中文分词）
    pub dict_dir: Option<String>,
    /// 发音词典，多个文件用英文逗号分隔（sherpa-onnx 支持多词典）
    pub lexicon: Option<String>,
    /// 文本规范化 FST，多个文件用英文逗号分隔（数字、日期、多音字）
    pub rule_fsts: Option<String>,
}

fn default_kind() -> String {
    "kokoro".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsManifest {
    pub version: i64,
    pub packages: Vec<TtsPackage>,
    pub voices: Vec<TtsVoice>,
}

/// 给前端的音色摘要
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsVoiceInfo {
    pub id: String,
    pub lang: String,
    pub name: String,
    pub pair: String,
    pub description: String,
    /// 模型包是否就位；缺失时前端整体回退系统语音
    pub installed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsStatus {
    pub available: bool,
    pub voices: Vec<TtsVoiceInfo>,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsAudio {
    pub voice_id: String,
    pub sample_rate: u32,
    pub duration_ms: u64,
    /// WAV（16-bit PCM）base64
    pub audio_base64: String,
    pub cached: bool,
}

//! 流式语音识别（sherpa-onnx OnlineRecognizer + 中英双语 Zipformer）。
//!
//! 与 `speech_local` 的分工：
//!   - 这里只负责"说话时就出字"：前端按 ~0.5s 增量送音频，返回当前累计文本；
//!   - 松开麦克风后，仍由 `speech_local` 的 SenseVoice 整段复核，得到更准的终稿。
//!
//! 识别器与音频流都常驻内存，音频只在进程内流转，不落盘、不联网。
//! 模型同样是 sherpa-onnx 的 C API，这里直接调用 `sherpa-rs-sys`：
//! `sherpa-rs` 只封装了离线接口，流式接口需要自己对接。
//!
//! 热词偏置：把词库里常用/较长的英文词作为 hotwords 送进解码器
//! （需要 `bpe.vocab` 把词切成模型词表里的 token），在解码阶段就减少错识。
//! 热词只在 `modified_beam_search` 下生效，因此有热词时会切换解码方式。

use std::collections::hash_map::DefaultHasher;
use std::ffi::{CStr, CString};
use std::hash::{Hash, Hasher};
use std::os::raw::c_int;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use sherpa_rs_sys::{
    SherpaOnnxCreateOnlineRecognizer, SherpaOnnxCreateOnlineStream,
    SherpaOnnxDecodeOnlineStream, SherpaOnnxDestroyOnlineRecognizer,
    SherpaOnnxDestroyOnlineRecognizerResult, SherpaOnnxDestroyOnlineStream,
    SherpaOnnxGetOnlineStreamResult, SherpaOnnxIsOnlineStreamReady,
    SherpaOnnxOnlineRecognizer, SherpaOnnxOnlineRecognizerConfig, SherpaOnnxOnlineStream,
    SherpaOnnxOnlineStreamAcceptWaveform, SherpaOnnxOnlineStreamInputFinished,
};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::repositories::speech_repository;
use crate::services::speech_local;
use crate::state::AppState;

/// 模型相对资源目录的路径
const MODEL_DIR: &str = "models/streaming-zipformer-zh-en";
const ENCODER_FILE: &str = "encoder-epoch-99-avg-1.int8.onnx";
const DECODER_FILE: &str = "decoder-epoch-99-avg-1.onnx";
const JOINER_FILE: &str = "joiner-epoch-99-avg-1.int8.onnx";
const TOKENS_FILE: &str = "tokens.txt";
/// 把热词切成模型 token 用；缺失时退化为不带热词的贪心解码
const BPE_VOCAB_FILE: &str = "bpe.vocab";

/// 热词条数上限：太多会拖慢 beam search 的上下文图
const HOTWORD_LIMIT: i64 = 200;
/// 热词加权；1.5 与 sherpa-onnx 官方示例一致
const HOTWORD_SCORE: f32 = 1.5;

/// 模型要求的采样率；其它采样率由 sherpa-onnx 内部重采样
const SAMPLE_RATE: u32 = 16_000;
/// 模型的特征维度
const FEATURE_DIM: i32 = 80;

/// 常驻的识别器：加载一次要一两秒，不能每次录音都重建
struct Engine {
    recognizer: *const SherpaOnnxOnlineRecognizer,
    /// 模型路径指纹；换了安装位置就重建
    key: String,
}

// sherpa-onnx 的识别器本身是可重入的，这里用互斥锁串行访问
unsafe impl Send for Engine {}
unsafe impl Sync for Engine {}

impl Drop for Engine {
    fn drop(&mut self) {
        unsafe { SherpaOnnxDestroyOnlineRecognizer(self.recognizer) };
    }
}

impl Engine {
    /// `bpe` 用于把热词切成模型 token；`hotwords` 为空时按原来的贪心解码。
    fn create(
        paths: &[PathBuf],
        bpe_path: Option<&Path>,
        hotwords: &[String],
    ) -> AppResult<Self> {
        let encoder = c_string(&paths[0])?;
        let decoder = c_string(&paths[1])?;
        let joiner = c_string(&paths[2])?;
        let tokens = c_string(&paths[3])?;
        let provider = c_string_of("cpu")?;
        let modeling_unit = c_string_of("cjkchar+bpe")?;

        let bpe = bpe_path.map(c_string).transpose()?;
        // 热词只在 modified_beam_search 下生效
        let use_hotwords = !hotwords.is_empty() && bpe.is_some();
        let decoding = c_string_of(if use_hotwords {
            "modified_beam_search"
        } else {
            "greedy_search"
        })?;
        let hotwords_text = if use_hotwords {
            Some(
                CString::new(hotwords.join("\n"))
                    .map_err(|_| AppError::internal("热词内容不合法"))?,
            )
        } else {
            None
        };

        // 全是裸指针/整数的 C 结构，清零即"未设置"
        let mut config: SherpaOnnxOnlineRecognizerConfig = unsafe { std::mem::zeroed() };
        config.feat_config.sample_rate = SAMPLE_RATE as i32;
        config.feat_config.feature_dim = FEATURE_DIM;
        config.model_config.transducer.encoder = encoder.as_ptr();
        config.model_config.transducer.decoder = decoder.as_ptr();
        config.model_config.transducer.joiner = joiner.as_ptr();
        config.model_config.tokens = tokens.as_ptr();
        config.model_config.num_threads = 2;
        config.model_config.provider = provider.as_ptr();
        config.model_config.debug = 0;
        if let Some(bpe) = &bpe {
            config.model_config.modeling_unit = modeling_unit.as_ptr();
            config.model_config.bpe_vocab = bpe.as_ptr();
        }
        config.decoding_method = decoding.as_ptr();
        config.max_active_paths = 4;
        if let Some(text) = &hotwords_text {
            config.hotwords_buf = text.as_ptr();
            config.hotwords_buf_size = text.as_bytes().len() as i32;
            config.hotwords_score = HOTWORD_SCORE;
        }
        // 断句由前端决定：整段录音只用一个流，中途不自动截断
        config.enable_endpoint = 0;
        config.rule1_min_trailing_silence = 2.4;
        config.rule2_min_trailing_silence = 1.2;
        config.rule3_min_utterance_length = 20.0;
        config.blank_penalty = 0.0;

        let recognizer = unsafe { SherpaOnnxCreateOnlineRecognizer(&config) };
        if recognizer.is_null() {
            return Err(AppError::new(
                "unavailable",
                "流式语音模型无法加载，请重新安装应用",
            ));
        }

        Ok(Self {
            recognizer,
            key: engine_key(paths, bpe_path, &hotwords_text),
        })
    }
}

/// 识别器缓存指纹：模型位置或热词内容变化时重建
fn engine_key(paths: &[PathBuf], bpe: Option<&Path>, hotwords: &Option<CString>) -> String {
    let mut hasher = DefaultHasher::new();
    paths.hash(&mut hasher);
    bpe.map(|path| path.to_string_lossy().into_owned())
        .hash(&mut hasher);
    if let Some(value) = hotwords {
        value.to_bytes().hash(&mut hasher);
    }
    format!("{:x}", hasher.finish())
}

struct Session {
    engine: Option<Engine>,
    stream: Option<*const SherpaOnnxOnlineStream>,
}

// 裸指针只在本模块的互斥锁内使用，访问是串行的
unsafe impl Send for Session {}
unsafe impl Sync for Session {}

impl Drop for Session {
    fn drop(&mut self) {
        if let Some(stream) = self.stream.take() {
            unsafe { SherpaOnnxDestroyOnlineStream(stream) };
        }
    }
}

static SESSION: OnceLock<Mutex<Session>> = OnceLock::new();

fn session<'a>() -> AppResult<MutexGuard<'a, Session>> {
    SESSION
        .get_or_init(|| {
            Mutex::new(Session {
                engine: None,
                stream: None,
            })
        })
        .lock()
        .map_err(|_| AppError::internal("流式识别状态异常，请重启应用"))
}

/// 开始一次流式识别：必要时加载模型，并新建一个干净的音频流。
pub fn start(app: &AppHandle) -> AppResult<()> {
    let (paths, bpe) = model_files(app)
        .ok_or_else(|| AppError::new("unavailable", "流式语音模型不可用，请重新安装应用"))?;
    let hotwords = hotwords_of(app);
    let hotwords_text = if hotwords.is_empty() {
        None
    } else {
        Some(
            CString::new(hotwords.join("\n"))
                .map_err(|_| AppError::internal("热词内容不合法"))?,
        )
    };
    let key = engine_key(&paths, bpe.as_deref(), &hotwords_text);

    let mut session = session()?;
    if session
        .engine
        .as_ref()
        .map(|engine| engine.key != key)
        .unwrap_or(true)
    {
        session.engine = Some(Engine::create(&paths, bpe.as_deref(), &hotwords)?);
    }

    if let Some(stream) = session.stream.take() {
        unsafe { SherpaOnnxDestroyOnlineStream(stream) };
    }

    let recognizer = session
        .engine
        .as_ref()
        .ok_or_else(|| AppError::internal("流式识别引擎未就绪，请重试"))?
        .recognizer;
    let stream = unsafe { SherpaOnnxCreateOnlineStream(recognizer) };
    if stream.is_null() {
        return Err(AppError::new(
            "unavailable",
            "流式识别无法开始，请重新点击麦克风",
        ));
    }

    session.stream = Some(stream);
    Ok(())
}

/// 模型文件：优先带 `bpe.vocab`（支持热词），缺失时退回四件套。
fn model_files(app: &AppHandle) -> Option<(Vec<PathBuf>, Option<PathBuf>)> {
    let with_bpe = [
        ENCODER_FILE,
        DECODER_FILE,
        JOINER_FILE,
        TOKENS_FILE,
        BPE_VOCAB_FILE,
    ];
    if let Some(mut paths) = speech_local::ascii_model(app, MODEL_DIR, &with_bpe) {
        let bpe = paths.pop();
        return Some((paths, bpe));
    }

    let plain = [ENCODER_FILE, DECODER_FILE, JOINER_FILE, TOKENS_FILE];
    speech_local::ascii_model(app, MODEL_DIR, &plain).map(|paths| (paths, None))
}

/// 本次会话的热词：词库里常用/较长的英文词（最多 200 条）。
fn hotwords_of(app: &AppHandle) -> Vec<String> {
    app.state::<AppState>()
        .db()
        .with_conn(|conn| speech_repository::hotwords(conn, HOTWORD_LIMIT))
        .unwrap_or_default()
}

/// 喂入一段音频，返回当前累计文本（可能还是空串）。
pub fn feed(pcm_base64: &str, sample_rate: u32) -> AppResult<String> {
    let samples = decode_pcm(pcm_base64)?;
    if samples.is_empty() {
        return Ok(String::new());
    }

    let session = session()?;
    let stream = session
        .stream
        .ok_or_else(|| AppError::new("unavailable", "语音流没有开始，请重新点击麦克风"))?;
    let recognizer = session
        .engine
        .as_ref()
        .ok_or_else(|| AppError::internal("流式识别引擎未就绪，请重试"))?
        .recognizer;

    let rate = if sample_rate == 0 {
        SAMPLE_RATE
    } else {
        sample_rate
    };
    unsafe {
        SherpaOnnxOnlineStreamAcceptWaveform(
            stream,
            rate as c_int,
            samples.as_ptr(),
            samples.len() as c_int,
        );
        while SherpaOnnxIsOnlineStreamReady(recognizer, stream) != 0 {
            SherpaOnnxDecodeOnlineStream(recognizer, stream);
        }
    }

    Ok(read_text(recognizer, stream))
}

/// 结束本次流式识别：把剩余音频解完，返回最后文本并释放音频流。
pub fn stop() -> AppResult<String> {
    let mut session = session()?;
    let Some(stream) = session.stream.take() else {
        return Ok(String::new());
    };

    let recognizer = session.engine.as_ref().map(|engine| engine.recognizer);
    let text = match recognizer {
        Some(recognizer) => {
            unsafe {
                SherpaOnnxOnlineStreamInputFinished(stream);
                while SherpaOnnxIsOnlineStreamReady(recognizer, stream) != 0 {
                    SherpaOnnxDecodeOnlineStream(recognizer, stream);
                }
            }
            read_text(recognizer, stream)
        }
        None => String::new(),
    };

    unsafe { SherpaOnnxDestroyOnlineStream(stream) };
    Ok(text)
}

/// 取当前解码结果文本
fn read_text(
    recognizer: *const SherpaOnnxOnlineRecognizer,
    stream: *const SherpaOnnxOnlineStream,
) -> String {
    unsafe {
        let result = SherpaOnnxGetOnlineStreamResult(recognizer, stream);
        if result.is_null() {
            return String::new();
        }
        let text = (*result).text;
        let text = if text.is_null() {
            String::new()
        } else {
            CStr::from_ptr(text).to_string_lossy().trim().to_string()
        };
        SherpaOnnxDestroyOnlineRecognizerResult(result);
        text
    }
}

/// 小端 16bit 单声道 PCM → [-1, 1] 的 f32 波形
fn decode_pcm(pcm_base64: &str) -> AppResult<Vec<f32>> {
    let bytes = BASE64
        .decode(pcm_base64.as_bytes())
        .map_err(|_| AppError::invalid("音频数据格式不正确，请重新录音"))?;
    if bytes.len() < 2 {
        return Ok(Vec::new());
    }

    Ok(bytes
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0)
        .collect())
}

fn c_string(path: &Path) -> AppResult<CString> {
    CString::new(path.display().to_string())
        .map_err(|_| AppError::internal("模型路径包含非法字符，请重新安装应用"))
}

fn c_string_of(value: &str) -> AppResult<CString> {
    CString::new(value).map_err(|_| AppError::internal("识别参数不合法"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pcm_decoding_matches_16bit_scale() {
        let samples = decode_pcm("AAAAQA==").expect("解码应成功");
        assert_eq!(samples.len(), 2);
        assert!((samples[0] - 0.0).abs() < 1e-6);
        assert!((samples[1] - 0.5).abs() < 1e-4);
    }

    #[test]
    fn empty_payload_is_not_an_error() {
        assert!(decode_pcm("").expect("空音频不应报错").is_empty());
    }

    #[test]
    fn invalid_payload_is_rejected() {
        assert!(decode_pcm("!!!").is_err());
    }

    /// 冒烟测试：模型就位时应能加载并解码一段静音（CI 无模型时跳过）
    #[test]
    fn streaming_engine_loads_and_decodes_silence() {
        use std::fs;
        use std::path::Path;

        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join(MODEL_DIR);
        let files = [ENCODER_FILE, DECODER_FILE, JOINER_FILE, TOKENS_FILE];
        if !files.iter().all(|file| dir.join(file).is_file()) {
            return;
        }

        // 与运行时一致：引擎用窄字符打开文件，路径必须全 ASCII
        fn ascii_copy(path: &Path) -> Option<PathBuf> {
            if path.to_string_lossy().is_ascii() {
                return Some(path.to_path_buf());
            }
            let dir = std::env::temp_dir().join("sage-streaming-test");
            fs::create_dir_all(&dir).ok()?;
            let target = dir.join(path.file_name()?);
            let same = fs::metadata(path).ok()?.len()
                == fs::metadata(&target).map(|meta| meta.len()).unwrap_or(0);
            if !same {
                fs::copy(path, &target).ok()?;
            }
            target.to_string_lossy().is_ascii().then_some(target)
        }

        let Some(paths) = files
            .iter()
            .map(|file| ascii_copy(&dir.join(file)))
            .collect::<Option<Vec<PathBuf>>>()
        else {
            return;
        };
        // 有 bpe.vocab 时顺带验证热词 + modified_beam_search 这条配置
        let bpe = ascii_copy(&dir.join(BPE_VOCAB_FILE));
        let hotwords = if bpe.is_some() {
            vec!["hello".to_string(), "practice".to_string()]
        } else {
            Vec::new()
        };
        let engine =
            Engine::create(&paths, bpe.as_deref(), &hotwords).expect("流式模型应可加载");

        unsafe {
            let stream = SherpaOnnxCreateOnlineStream(engine.recognizer);
            assert!(!stream.is_null(), "应能创建音频流");

            let silence = vec![0f32; SAMPLE_RATE as usize / 2];
            SherpaOnnxOnlineStreamAcceptWaveform(
                stream,
                SAMPLE_RATE as c_int,
                silence.as_ptr(),
                silence.len() as c_int,
            );
            while SherpaOnnxIsOnlineStreamReady(engine.recognizer, stream) != 0 {
                SherpaOnnxDecodeOnlineStream(engine.recognizer, stream);
            }
            let text = read_text(engine.recognizer, stream);
            assert!(text.is_empty(), "静音不应识别出文字：{text}");

            SherpaOnnxDestroyOnlineStream(stream);
        }
    }
}

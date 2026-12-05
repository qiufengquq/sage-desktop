//! 内置离线语音识别（sherpa-onnx + SenseVoice）。
//!
//! 特点：
//!   - 完全本地：模型随安装包分发，不调用任何系统语音组件，也不访问网络；
//!   - 支持中文/英文/日文/韩文/粤语，单次识别一段录音（非流式）；
//!   - 引擎与模型只加载一次，之后常驻内存。
//!
//! 音频由前端采集（16kHz 或任意采样率、单声道、PCM 16bit、base64），
//! 这里负责解码、重采样到 16kHz 并交给模型。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use sherpa_rs::sense_voice::{SenseVoiceConfig, SenseVoiceRecognizer};
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::models::speech::{SpeechLocalStatus, SpeechLocalTranscript};

/// 模型相对资源目录的路径
const MODEL_DIR: &str = "models/sense-voice";
const MODEL_FILE: &str = "model.int8.onnx";
const TOKENS_FILE: &str = "tokens.txt";

/// 模型要求的采样率
const SAMPLE_RATE: u32 = 16_000;

/// 识别器常驻缓存：加载一次要几百毫秒到两秒，不能每次录音都重建
static ENGINE: OnceLock<Mutex<Option<SenseVoiceRecognizer>>> = OnceLock::new();

/// 查询内置模型是否就位。
pub fn status(app: &AppHandle) -> SpeechLocalStatus {
    let available = resolve_model(app).is_some();
    SpeechLocalStatus {
        available,
        cultures: ["zh", "en", "ja", "ko", "yue"]
            .into_iter()
            .map(str::to_string)
            .collect(),
    }
}

/// 识别一段录音。
///
/// `pcm_base64` 是小端 16bit 单声道 PCM，`sample_rate` 是采集时的采样率。
pub fn listen(
    app: &AppHandle,
    pcm_base64: &str,
    sample_rate: u32,
) -> AppResult<SpeechLocalTranscript> {
    let (model, tokens) = resolve_ascii_model(app)
        .ok_or_else(|| AppError::new("unavailable", "内置语音模型不可用，请重新安装应用"))?;

    let bytes = BASE64
        .decode(pcm_base64.as_bytes())
        .map_err(|_| AppError::invalid("音频数据格式不正确，请重新录音"))?;
    if bytes.len() < 2 {
        return Err(AppError::invalid("没有录到声音，请检查麦克风后重试"));
    }

    let samples: Vec<f32> = bytes
        .chunks_exact(2)
        .map(|pair| i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0)
        .collect();

    let rate = if sample_rate == 0 {
        SAMPLE_RATE
    } else {
        sample_rate
    };
    if samples.len() < (rate as usize / 5) {
        return Err(AppError::invalid("录音太短，请说完一句完整的话再松开"));
    }

    let samples = resample_to_16k(&samples, rate);
    let result = {
        let mut guard = engine(&model, &tokens)?;
        let recognizer = guard
            .as_mut()
            .ok_or_else(|| AppError::internal("语音识别引擎未就绪，请重试"))?;
        recognizer.transcribe(SAMPLE_RATE, &samples)
    };

    let text = result.text.trim().to_string();
    if text.is_empty() {
        return Err(AppError::new(
            "unavailable",
            "没有听清，请靠近麦克风再说一次",
        ));
    }

    Ok(SpeechLocalTranscript {
        text,
        culture: language_label(&result.lang),
    })
}

/// 取得（必要时加载）识别器。
fn engine<'a>(
    model: &Path,
    tokens: &Path,
) -> AppResult<MutexGuard<'a, Option<SenseVoiceRecognizer>>> {
    let cell = ENGINE.get_or_init(|| Mutex::new(None));
    let mut guard = cell
        .lock()
        .map_err(|_| AppError::internal("语音识别引擎状态异常，请重启应用"))?;

    if guard.is_none() {
        let recognizer = SenseVoiceRecognizer::new(SenseVoiceConfig {
            model: model.display().to_string(),
            tokens: tokens.display().to_string(),
            language: "auto".into(),
            use_itn: true,
            num_threads: Some(2),
            debug: false,
            ..Default::default()
        })
        .map_err(|_| AppError::new("unavailable", "内置语音模型无法加载，请重新安装应用"))?;
        *guard = Some(recognizer);
    }

    Ok(guard)
}

/// 模型候选目录：安装包资源目录 → 应用数据目录 → 源码目录（开发期）
fn candidate_dirs(app: &AppHandle, model_dir: &str) -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    if let Ok(dir) = app.path().resource_dir() {
        // 打包后资源保留 `resources/...` 相对路径
        dirs.push(dir.join("resources").join(model_dir));
        dirs.push(dir.join(model_dir));
        // dev 模式下资源会落在 target/debug/_up_/ 下
        dirs.push(dir.join("_up_").join("resources").join(model_dir));
    }
    if let Ok(dir) = app.path().app_data_dir() {
        dirs.push(dir.join(model_dir));
    }
    dirs.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join(model_dir),
    );

    dirs
}

fn resolve_model(app: &AppHandle) -> Option<(PathBuf, PathBuf)> {
    let dir = candidate_dirs(app, MODEL_DIR)
        .into_iter()
        .find(|dir| dir.join(MODEL_FILE).is_file() && dir.join(TOKENS_FILE).is_file())?;
    Some((dir.join(MODEL_FILE), dir.join(TOKENS_FILE)))
}

/// 交付给识别引擎的模型路径。
///
/// sherpa-onnx 内部用窄字符（ANSI）打开文件，路径里只要有中文就报“文件不存在”，
/// 所以这里保证交出去的是纯 ASCII 路径：原路径本身是 ASCII 就直接用，
/// 否则先取 8.3 短路径，再不行把模型复制到纯 ASCII 的数据目录。
fn resolve_ascii_model(app: &AppHandle) -> Option<(PathBuf, PathBuf)> {
    let mut paths = ascii_model(app, MODEL_DIR, &[MODEL_FILE, TOKENS_FILE])?.into_iter();
    Some((paths.next()?, paths.next()?))
}

/// 把 `model_dir` 下的一组文件解析成引擎可直接打开的 ASCII 路径。
///
/// 流式识别（`speech_stream`）复用这套逻辑，区别只是文件个数。
pub(crate) fn ascii_model(
    app: &AppHandle,
    model_dir: &str,
    files: &[&str],
) -> Option<Vec<PathBuf>> {
    let origin = candidate_dirs(app, model_dir)
        .into_iter()
        .find(|dir| files.iter().all(|file| dir.join(file).is_file()))?;
    let sources: Vec<PathBuf> = files.iter().map(|file| origin.join(file)).collect();

    if sources.iter().all(|path| is_ascii(path)) {
        return Some(sources);
    }

    let shorts: Option<Vec<PathBuf>> = sources.iter().map(|path| short_path(path)).collect();
    if let Some(shorts) = shorts {
        if shorts.iter().all(|path| is_ascii(path)) {
            return Some(shorts);
        }
    }

    let dir = ascii_staging_dir(app, model_dir)?;
    fs::create_dir_all(&dir).ok()?;
    let mut targets = Vec::with_capacity(sources.len());
    for (source, file) in sources.iter().zip(files.iter()) {
        let target = dir.join(file);
        if !same_size(source, &target) {
            fs::copy(source, &target).ok()?;
        }
        targets.push(target);
    }

    if targets.iter().all(|path| is_ascii(path)) {
        Some(targets)
    } else {
        None
    }
}

/// 模型暂存目录：必须全 ASCII，否则引擎仍然打不开
fn ascii_staging_dir(app: &AppHandle, model_dir: &str) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(dir) = app.path().app_local_data_dir() {
        candidates.push(dir.join(model_dir));
    }
    candidates.push(PathBuf::from(r"C:\ProgramData\Sage").join(model_dir));
    candidates.push(std::env::temp_dir().join("sage").join(model_dir));

    candidates
        .into_iter()
        .find(|dir| is_ascii(dir))
}

fn is_ascii(path: &Path) -> bool {
    path.to_string_lossy().is_ascii()
}

fn same_size(a: &Path, b: &Path) -> bool {
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(left), Ok(right)) => left.len() == right.len(),
        _ => false,
    }
}

/// 取 Windows 8.3 短路径（NTFS 未启用短名时返回 None）
#[cfg(windows)]
fn short_path(path: &Path) -> Option<PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut buffer = vec![0u16; 32_768];
    let len = unsafe { GetShortPathNameW(wide.as_ptr(), buffer.as_mut_ptr(), buffer.len() as u32) };
    if len == 0 || len as usize >= buffer.len() {
        return None;
    }

    Some(PathBuf::from(OsString::from_wide(&buffer[..len as usize])))
}

#[cfg(windows)]
extern "system" {
    fn GetShortPathNameW(path: *const u16, out: *mut u16, cap: u32) -> u32;
}

#[cfg(not(windows))]
fn short_path(_path: &Path) -> Option<PathBuf> {
    None
}

/// 线性插值重采样到 16kHz（模型只接受 16k）
fn resample_to_16k(samples: &[f32], rate: u32) -> Vec<f32> {
    if rate == SAMPLE_RATE || samples.is_empty() {
        return samples.to_vec();
    }

    let ratio = SAMPLE_RATE as f64 / rate as f64;
    let out_len = ((samples.len() as f64) * ratio).round().max(1.0) as usize;
    let last = samples.len() - 1;

    (0..out_len)
        .map(|index| {
            let position = index as f64 / ratio;
            let base = position.floor() as usize;
            let frac = (position - base as f64) as f32;
            let a = samples[base.min(last)];
            let b = samples[(base + 1).min(last)];
            a + (b - a) * frac
        })
        .collect()
}

/// SenseVoice 返回的语言标记 → 简化语言码
fn language_label(lang: &str) -> String {
    let lower = lang.to_ascii_lowercase();
    ["zh", "en", "ja", "ko", "yue"]
        .iter()
        .find(|code| lower.contains(*code))
        .map(|code| (*code).to_string())
        .unwrap_or_else(|| "auto".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resample_keeps_16k_untouched() {
        let input = vec![0.1, 0.2, 0.3];
        assert_eq!(resample_to_16k(&input, SAMPLE_RATE), input);
    }

    #[test]
    fn resample_from_48k_preserves_duration() {
        let input = vec![0.5f32; 48_000];
        let output = resample_to_16k(&input, 48_000);
        assert!((output.len() as i32 - 16_000).abs() <= 1);
        assert!(output.iter().all(|value| (*value - 0.5).abs() < 1e-6));
    }

    #[test]
    fn empty_audio_is_not_resampled() {
        assert!(resample_to_16k(&[], 44_100).is_empty());
    }

    #[test]
    fn language_labels_are_normalised() {
        assert_eq!(language_label("<|zh|>"), "zh");
        assert_eq!(language_label("EN"), "en");
        assert_eq!(language_label("yue"), "yue");
        assert_eq!(language_label("unknown"), "auto");
    }
}

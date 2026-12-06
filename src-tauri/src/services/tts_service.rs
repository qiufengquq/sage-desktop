//! 离线语音合成：Kokoro 双语单模型。
//!
//! 与上一版的区别：
//! - 引擎从 VITS/Piper 换成 `KokoroTts`（同一模型支持中英、多音色）；
//! - 中英各一个实例（`lang` 是模型配置项），按 `speakerId` 切换音色；
//! - 不再下载模型：模型缺失时返回 `unavailable`，前端回退系统语音。

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use base64::Engine as _;
use tauri::{AppHandle, Manager};

use crate::error::{AppError, AppResult};
use crate::models::tts::{TtsAudio, TtsPackage};
use crate::services::tts_catalog;

/// 单次合成的字符上限：长文本由前端分句
const MAX_CHARS: usize = 240;

/// 合成线程数：按物理核数取 4–8，超过 8 对 82M 模型收益很小
fn num_threads() -> i32 {
    std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(4)
        .clamp(4, 8) as i32
}

static ENGINES: OnceLock<Mutex<HashMap<String, TtsEngine>>> = OnceLock::new();

fn engines() -> &'static Mutex<HashMap<String, TtsEngine>> {
    ENGINES.get_or_init(|| Mutex::new(HashMap::new()))
}

/* ------------------------------- 路径解析 -------------------------------- */

fn split_paths(root: &Path, value: Option<&String>) -> Vec<PathBuf> {
    value
        .map(|paths| {
            paths
                .split(',')
                .map(str::trim)
                .filter(|path| !path.is_empty())
                .map(|path| root.join(path))
                .collect()
        })
        .unwrap_or_default()
}

fn join_paths(paths: &[PathBuf]) -> String {
    paths
        .iter()
        .map(|path| path.display().to_string())
        .collect::<Vec<_>>()
        .join(",")
}

struct PackagePaths {
    kind: String,
    model: PathBuf,
    /// Kokoro 专用音色向量表
    voices: Option<PathBuf>,
    tokens: PathBuf,
    /// 发音词典（MeloTTS 为 lexicon.txt，Kokoro 为英/中两份）
    lexicons: Vec<PathBuf>,
    data_dir: Option<PathBuf>,
    dict_dir: Option<PathBuf>,
    /// 文本规范化 FST（数字 / 日期 / 多音字）
    rule_fsts: Vec<PathBuf>,
}

fn is_ascii_path(path: &Path) -> bool {
    path.to_string_lossy().is_ascii()
}

fn all_ascii(paths: &PackagePaths) -> bool {
    is_ascii_path(&paths.model)
        && paths.voices.as_ref().is_none_or(|p| is_ascii_path(p))
        && is_ascii_path(&paths.tokens)
        && paths.lexicons.iter().all(|path| is_ascii_path(path))
        && paths.rule_fsts.iter().all(|path| is_ascii_path(path))
        && paths
            .data_dir
            .as_ref()
            .is_none_or(|path| is_ascii_path(path))
        && paths
            .dict_dir
            .as_ref()
            .is_none_or(|path| is_ascii_path(path))
}

fn resolve(root: &Path, package: &TtsPackage, model: PathBuf) -> PackagePaths {
    PackagePaths {
        kind: package.kind.clone(),
        model,
        voices: package.voices.as_ref().map(|path| root.join(path)),
        tokens: root.join(&package.tokens),
        lexicons: split_paths(root, package.lexicon.as_ref()),
        data_dir: package.data_dir.as_ref().map(|path| root.join(path)),
        dict_dir: package.dict_dir.as_ref().map(|path| root.join(path)),
        rule_fsts: split_paths(root, package.rule_fsts.as_ref()),
    }
}

fn map_short(paths: PackagePaths) -> Option<PackagePaths> {
    Some(PackagePaths {
        kind: paths.kind,
        model: short_path(&paths.model)?,
        voices: match paths.voices {
            Some(path) => Some(short_path(&path)?),
            None => None,
        },
        tokens: short_path(&paths.tokens)?,
        lexicons: paths
            .lexicons
            .iter()
            .map(|path| short_path(path))
            .collect::<Option<Vec<_>>>()?,
        data_dir: match paths.data_dir {
            Some(path) => Some(short_path(&path)?),
            None => None,
        },
        dict_dir: match paths.dict_dir {
            Some(path) => Some(short_path(&path)?),
            None => None,
        },
        rule_fsts: paths
            .rule_fsts
            .iter()
            .map(|path| short_path(path))
            .collect::<Option<Vec<_>>>()?,
    })
}

fn staging_dir(app: &AppHandle, package_id: &str) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(dir) = app.path().app_local_data_dir() {
        candidates.push(dir.join("tts-models").join(package_id));
    }
    candidates.push(PathBuf::from(r"C:\ProgramData\Sage\tts-models").join(package_id));
    candidates.push(
        std::env::temp_dir()
            .join("sage/tts-models")
            .join(package_id),
    );

    candidates.into_iter().find(|dir| is_ascii_path(dir))
}

/// 复制完成的标记：没有它说明上次复制被中断，目录不可用
const STAGED_MARKER: &str = ".staged-ok";
/// 复制 350MB 耗时较长，同一次调用内不能并发（否则会写出半成品目录）
static STAGE_LOCK: Mutex<()> = Mutex::new(());

fn paths_exist(paths: &PackagePaths) -> bool {
    paths.model.is_file()
        && paths.voices.as_ref().is_none_or(|path| path.is_file())
        && paths.tokens.is_file()
        && paths.lexicons.iter().all(|path| path.is_file())
        && paths.rule_fsts.iter().all(|path| path.is_file())
        && paths.data_dir.as_ref().is_none_or(|dir| dir.is_dir())
        && paths.dict_dir.as_ref().is_none_or(|dir| dir.is_dir())
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        // 下载残留（压缩包与分块）不进暂存目录
        if entry.file_name() == ".download" {
            continue;
        }
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

/// 把整包复制到纯 ASCII 暂存目录；只有完整复制并写入标记后才算可用
fn stage_package(app: &AppHandle, root: &Path, package: &TtsPackage) -> AppResult<PackagePaths> {
    let staged = staging_dir(app, &package.id)
        .ok_or_else(|| AppError::internal("找不到可用的纯英文路径来存放语音模型"))?;

    let _guard = STAGE_LOCK.lock().unwrap_or_else(|err| err.into_inner());

    let usable = staged.join(STAGED_MARKER).is_file()
        && tts_catalog::model_file(&staged, package).is_some()
        && tts_catalog::package_ready(&staged, package);
    if !usable {
        // 半成品目录（复制中断、崩溃残留）直接清掉重来
        fs::remove_dir_all(&staged).ok();
        fs::create_dir_all(&staged)
            .map_err(|err| AppError::internal(format!("创建语音模型暂存目录失败：{err}")))?;
        // 只复制当前包目录（manifest 里的路径都带包名前缀），
        // 不把其余模型包一起搬过去。
        let dir = Path::new(&package.dir);
        copy_dir(&root.join(dir), &staged.join(dir))
            .map_err(|err| AppError::internal(format!("复制语音模型到可访问目录失败：{err}")))?;

        if tts_catalog::model_file(&staged, package).is_none() || !tts_catalog::package_ready(&staged, package) {
            fs::remove_dir_all(&staged).ok();
            return Err(AppError::new(
                "unavailable",
                "语音模型复制不完整：请确认 resources/models/tts 下的模型文件齐全",
            ));
        }
        fs::write(staged.join(STAGED_MARKER), b"ok")
            .map_err(|err| AppError::internal(format!("写入语音模型标记失败：{err}")))?;
    }

    let model = tts_catalog::model_file(&staged, package)
        .ok_or_else(|| AppError::internal("暂存目录里没有模型文件"))?;
    let paths = resolve(&staged, package, model);
    if all_ascii(&paths) && paths_exist(&paths) {
        Ok(paths)
    } else {
        Err(AppError::internal("语音模型路径仍包含非英文字符或文件不完整"))
    }
}

/// 引擎只能打开纯 ASCII 路径：原样 → 8.3 短路径 → 复制整包到 ASCII 暂存目录
fn ascii_paths(app: &AppHandle, root: &Path, package: &TtsPackage) -> AppResult<PackagePaths> {
    let model = tts_catalog::model_file(root, package)
        .ok_or_else(|| AppError::new("unavailable", "内置语音模型文件缺失"))?;

    let direct = resolve(root, package, model);
    if all_ascii(&direct) {
        return Ok(direct);
    }

    let model = tts_catalog::model_file(root, package);
    if let Some(short) = model.and_then(|model| map_short(resolve(root, package, model))) {
        if all_ascii(&short) {
            return Ok(short);
        }
    }

    stage_package(app, root, package)
}

/* --------------------------- 引擎封装（空指针检查） ------------------------- */

/// sherpa-rs 的 `KokoroTts::new` / `MatchaTts::new` 不检查 C API 返回值：
/// 配置无效时拿到空指针，下一次 `create` 就会以 STATUS_ACCESS_VIOLATION
/// 直接杀掉进程。这里自己调 C API，创建失败立即报错。
struct TtsEngine {
    tts: *const sherpa_rs_sys::SherpaOnnxOfflineTts,
}

// 引擎只被 `Mutex<HashMap<...>>` 内的单次调用使用
unsafe impl Send for TtsEngine {}

struct EngineConfig {
    kind: String,
    model: String,
    voices: String,
    tokens: String,
    data_dir: String,
    dict_dir: String,
    lexicon: String,
    rule_fsts: String,
}

impl EngineConfig {
    fn from_paths(paths: &PackagePaths) -> Self {
        let optional = |value: &Option<PathBuf>| {
            value
                .as_ref()
                .map(|path| path.display().to_string())
                .unwrap_or_default()
        };
        Self {
            kind: paths.kind.clone(),
            model: paths.model.display().to_string(),
            voices: optional(&paths.voices),
            tokens: paths.tokens.display().to_string(),
            data_dir: optional(&paths.data_dir),
            dict_dir: optional(&paths.dict_dir),
            lexicon: join_paths(&paths.lexicons),
            rule_fsts: join_paths(&paths.rule_fsts),
        }
    }
}

impl TtsEngine {
    fn new(config: &EngineConfig) -> AppResult<Self> {
        let kind = config.kind.to_ascii_lowercase();
        let model = cstring(&config.model)?;
        let tokens = cstring(&config.tokens)?;
        let data_dir = cstring(&config.data_dir)?;
        let dict_dir = cstring(&config.dict_dir)?;
        let lexicon = cstring(&config.lexicon)?;
        let provider = cstring("cpu")?;
        let rule_fsts = cstring(&config.rule_fsts)?;
        let rule_ptr = if config.rule_fsts.is_empty() {
            std::ptr::null()
        } else {
            rule_fsts.as_ptr()
        };

        let tts = unsafe {
            let model_config = if kind == "vits" {
                // MeloTTS 中英混合：lexicon 是词级词典（多音字按词消歧），
                // 中文分词靠 jieba 词典目录；espeak 数据用不到。
                sherpa_rs_sys::SherpaOnnxOfflineTtsModelConfig {
                    vits: sherpa_rs_sys::SherpaOnnxOfflineTtsVitsModelConfig {
                        model: model.as_ptr(),
                        lexicon: lexicon.as_ptr(),
                        tokens: tokens.as_ptr(),
                        data_dir: data_dir.as_ptr(),
                        noise_scale: 0.667,
                        noise_scale_w: 0.8,
                        length_scale: 1.0,
                        dict_dir: dict_dir.as_ptr(),
                    },
                    num_threads: num_threads(),
                    debug: 0,
                    provider: provider.as_ptr(),
                    matcha: std::mem::zeroed(),
                    kokoro: std::mem::zeroed(),
                    kitten: std::mem::zeroed(),
                }
            } else {
                let voices = cstring(&config.voices)?;
                let lang = cstring("")?;
                sherpa_rs_sys::SherpaOnnxOfflineTtsModelConfig {
                    vits: std::mem::zeroed(),
                    num_threads: num_threads(),
                    debug: 0,
                    provider: provider.as_ptr(),
                    matcha: std::mem::zeroed(),
                    kokoro: sherpa_rs_sys::SherpaOnnxOfflineTtsKokoroModelConfig {
                        model: model.as_ptr(),
                        voices: voices.as_ptr(),
                        tokens: tokens.as_ptr(),
                        data_dir: data_dir.as_ptr(),
                        length_scale: 1.0,
                        dict_dir: dict_dir.as_ptr(),
                        lexicon: lexicon.as_ptr(),
                        // 必须留空：sherpa-onnx 会退回模型 metadata 的 voice
                        lang: lang.as_ptr(),
                    },
                    kitten: std::mem::zeroed(),
                }
            };
            let raw = sherpa_rs_sys::SherpaOnnxOfflineTtsConfig {
                max_num_sentences: 2,
                model: model_config,
                rule_fars: std::ptr::null(),
                rule_fsts: rule_ptr,
                silence_scale: 0.2,
            };
            sherpa_rs_sys::SherpaOnnxCreateOfflineTts(&raw)
        };

        if tts.is_null() {
            return Err(AppError::new(
                "unavailable",
                "语音合成引擎初始化失败：模型配置无效，请重新安装模型",
            ));
        }
        Ok(Self { tts })
    }

    fn synthesize(&mut self, text: &str, speaker_id: i32, speed: f32) -> AppResult<(Vec<f32>, u32)> {
        let text = cstring(text)?;
        unsafe {
            let audio_ptr =
                sherpa_rs_sys::SherpaOnnxOfflineTtsGenerate(self.tts, text.as_ptr(), speaker_id, speed);
            if audio_ptr.is_null() {
                return Err(AppError::new("unavailable", "语音合成失败：没有返回音频"));
            }
            let audio = audio_ptr.read();
            let ok = audio.n > 0 && !audio.samples.is_null();
            let result = if ok {
                let samples =
                    std::slice::from_raw_parts(audio.samples, audio.n as usize).to_vec();
                Ok((samples, audio.sample_rate.max(1) as u32))
            } else {
                Err(AppError::new("unavailable", "语音合成失败：音频为空"))
            };
            sherpa_rs_sys::SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio_ptr);
            result
        }
    }
}

impl Drop for TtsEngine {
    fn drop(&mut self) {
        unsafe { sherpa_rs_sys::SherpaOnnxDestroyOfflineTts(self.tts) };
    }
}

/// 后台预热：提前完成暂存复制与模型加载。
///
/// 首次试听原本要等「复制模型 + 加载 ONNX」，会有十几秒空白；
/// 启动时在后台线程做完，用户点试听时基本即时出声。
pub fn prewarm(app: AppHandle) {
    std::thread::spawn(move || {
        let Some((root, manifest)) = tts_catalog::load(&app) else {
            return;
        };

        for package in &manifest.packages {
            if !tts_catalog::package_ready(&root, package) {
                continue;
            }
            let Ok(paths) = ascii_paths(&app, &root, package) else {
                continue;
            };
            if !paths_exist(&paths) {
                continue;
            }

            let Ok(mut guard) = engines().lock() else {
                return;
            };
            if guard.contains_key(&package.id) {
                continue;
            }

            // 预热失败不影响使用：点试听时会再报一次具体错误
            match TtsEngine::new(&EngineConfig::from_paths(&paths)) {
                Ok(engine) => {
                    guard.insert(package.id.clone(), engine);
                    eprintln!("[tts] 语音模型预热完成：{} ({})", package.id, package.kind);
                }
                Err(err) => eprintln!("[tts] 语音模型预热失败：{err}"),
            }
        }
    });
}

fn cstring(value: &str) -> AppResult<std::ffi::CString> {
    std::ffi::CString::new(value)
        .map_err(|_| AppError::internal("语音模型路径包含非法字符"))
}

/* --------------------------------- 合成 ---------------------------------- */

pub fn synthesize(app: &AppHandle, text: &str, voice_id: &str, speed: f32) -> AppResult<TtsAudio> {
    let text = text.trim();
    if text.is_empty() {
        return Err(AppError::invalid("要朗读的文本为空"));
    }
    if text.chars().count() > MAX_CHARS {
        return Err(AppError::invalid(format!(
            "单次合成最多 {MAX_CHARS} 个字符，请先分句"
        )));
    }

    let speed = speed.clamp(0.5, 1.5);
    let (root, manifest) = tts_catalog::load(app).ok_or_else(|| {
        AppError::new(
            "unavailable",
            "音色清单缺失：请确认 resources/models/tts/manifest.json",
        )
    })?;

    // 未指定音色时按文本语言选第一个（英文/中文各一实例）
    let target_id = if voice_id.trim().is_empty() {
        let has_cjk = text
            .chars()
            .any(|ch| ('\u{4e00}'..='\u{9fff}').contains(&ch));
        let lang = if has_cjk { "zh" } else { "en" };
        manifest
            .voices
            .iter()
            .find(|item| item.lang == lang)
            .map(|item| item.id.clone())
    } else {
        Some(voice_id.trim().to_string())
    };
    let target_id = target_id.ok_or_else(|| AppError::not_found("可用音色"))?;

    let voice = manifest
        .voices
        .iter()
        .find(|item| item.id == target_id)
        .ok_or_else(|| AppError::not_found(format!("音色 {target_id}")))?;
    let package = manifest
        .packages
        .iter()
        .find(|item| item.id == voice.package)
        .ok_or_else(|| AppError::not_found(format!("模型包 {}", voice.package)))?;

    if !tts_catalog::package_ready(&root, package) {
        return Err(AppError::new(
            "unavailable",
            "内置语音模型未安装：请把 Kokoro 模型放到 resources/models/tts/kokoro",
        ));
    }

    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|err| AppError::internal(format!("无法定位缓存目录：{err}")))?
        .join("tts");
    fs::create_dir_all(&cache_dir)
        .map_err(|err| AppError::internal(format!("创建语音缓存目录失败：{err}")))?;

    // 音色 id 不变但 speakerId 可能随 manifest 修正，缓存键必须带上它，
    // 否则改过音色映射后仍会命中旧音频。
    let cache_key = format!(
        "{}_{}_s{}_{}_{}",
        package.id,
        voice.id,
        voice.speaker_id,
        (speed * 100.0).round() as i32,
        short_hash(text)
    );
    let cache_file = cache_dir.join(format!("{cache_key}.wav"));

    if cache_file.is_file() {
        if let Ok(bytes) = fs::read(&cache_file) {
            return Ok(TtsAudio {
                voice_id: voice.id.clone(),
                sample_rate: sample_rate_of(&bytes).unwrap_or(24_000),
                duration_ms: duration_of(&bytes),
                audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                cached: true,
            });
        }
    }

    let paths = ascii_paths(app, &root, package)?;
    // C API 在配置无效时会返回空指针，而 sherpa-rs 不检查它，继续使用会直接
    // STATUS_ACCESS_VIOLATION 杀掉进程；所以创建引擎前必须自己确认文件齐全。
    if !paths_exist(&paths) {
        return Err(AppError::new(
            "unavailable",
            "内置语音模型文件不完整，请重新安装（npm run tts:assets）",
        ));
    }
    // 语言由文本正则决定（中文走 jieba，其余走 espeak），一个模型包一个引擎；
    // 音色只切 speakerId，不需要按语言重复加载 325MB 的 ONNX。
    let engine_key = package.id.clone();

    let mut guard = engines()
        .lock()
        .map_err(|_| AppError::internal("语音合成引擎状态异常，请重启应用"))?;

    if !guard.contains_key(&engine_key) {
        let engine = TtsEngine::new(&EngineConfig::from_paths(&paths))?;
        guard.insert(engine_key.clone(), engine);
    }

    let engine = guard
        .get_mut(&engine_key)
        .ok_or_else(|| AppError::internal("语音合成引擎初始化失败"))?;

    let (samples, sample_rate) = engine.synthesize(text, voice.speaker_id, speed)?;

    let bytes = wav_bytes(&samples, sample_rate);

    let temp = cache_file.with_extension("wav.tmp");
    if fs::write(&temp, &bytes).is_ok() && fs::rename(&temp, &cache_file).is_err() {
        let _ = fs::remove_file(&temp);
    }

    Ok(TtsAudio {
        voice_id: voice.id.clone(),
        sample_rate,
        duration_ms: (samples.len() as u64 * 1000) / sample_rate.max(1) as u64,
        audio_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        cached: false,
    })
}

/* -------------------------------- WAV 编码 -------------------------------- */

fn wav_bytes(samples: &[f32], sample_rate: u32) -> Vec<u8> {
    let data_len = samples.len() * 2;
    let mut out = Vec::with_capacity(44 + data_len);

    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&((36 + data_len) as u32).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&sample_rate.to_le_bytes());
    out.extend_from_slice(&(sample_rate * 2).to_le_bytes());
    out.extend_from_slice(&2u16.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data_len as u32).to_le_bytes());

    for sample in samples {
        let value = (sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16;
        out.extend_from_slice(&value.to_le_bytes());
    }
    out
}

fn sample_rate_of(bytes: &[u8]) -> Option<u32> {
    if bytes.len() < 28 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return None;
    }
    Some(u32::from_le_bytes([
        bytes[24], bytes[25], bytes[26], bytes[27],
    ]))
}

fn duration_of(bytes: &[u8]) -> u64 {
    let rate = sample_rate_of(bytes).unwrap_or(24_000) as u64;
    let data = bytes.len().saturating_sub(44) as u64;
    if rate == 0 {
        return 0;
    }
    (data / 2) * 1000 / rate
}

fn short_hash(text: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    format!("{:x}", hasher.finalize())[..16].to_string()
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wav_header_is_readable() {
        let samples = vec![0.0_f32, 0.5, -0.5, 1.0];
        let bytes = wav_bytes(&samples, 24_000);

        assert_eq!(&bytes[0..4], b"RIFF");
        assert_eq!(&bytes[8..12], b"WAVE");
        assert_eq!(sample_rate_of(&bytes), Some(24_000));
        assert_eq!(bytes.len(), 44 + samples.len() * 2);
    }

    #[test]
    fn hash_is_stable_and_short() {
        let left = short_hash("hello");
        assert_eq!(left, short_hash("hello"));
        assert_eq!(left.len(), 16);
        assert_ne!(left, short_hash("hello!"));
    }
}

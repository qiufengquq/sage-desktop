//! 语音音色清单：读取仓库内的 `manifest.json`，检测模型包是否就位。
//!
//! 固定为一个 Kokoro 双语模型包：
//! - 模型文件不进 Git（构建机本地安装），仓库只提交 `manifest.json`（音色名与描述）；
//! - 不再有下载、镜像、硬件推荐；缺失模型时 `available=false`，前端回退系统语音。

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use crate::models::tts::{TtsManifest, TtsPackage, TtsStatus, TtsVoiceInfo};

/// 仓库自带清单：运行时目录里没有 manifest 时作为兜底
const DEFAULT_MANIFEST: &str = include_str!("../../resources/models/tts/manifest.json");

/// 清单候选目录：打包资源 → 应用数据 → 源码目录（开发期）
pub fn candidate_dirs(app: &AppHandle) -> Vec<PathBuf> {
    let mut dirs = Vec::new();

    if let Ok(dir) = app.path().resource_dir() {
        dirs.push(dir.join("resources").join("models").join("tts"));
        dirs.push(dir.join("models").join("tts"));
        dirs.push(
            dir.join("_up_")
                .join("resources")
                .join("models")
                .join("tts"),
        );
    }
    if let Ok(dir) = app.path().app_data_dir() {
        dirs.push(dir.join("models").join("tts"));
    }
    dirs.push(source_dir());

    dirs
}

fn source_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join("models")
        .join("tts")
}

/// 找到清单与它所在目录（音色路径都相对于这个目录）
pub fn load(app: &AppHandle) -> Option<(PathBuf, TtsManifest)> {
    for dir in candidate_dirs(app) {
        let path = dir.join("manifest.json");
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };
        if let Ok(manifest) = serde_json::from_str::<TtsManifest>(&raw) {
            if !manifest.packages.is_empty() && !manifest.voices.is_empty() {
                return Some((dir, manifest));
            }
        }
    }

    serde_json::from_str::<TtsManifest>(DEFAULT_MANIFEST)
        .ok()
        .map(|manifest| (source_dir(), manifest))
}

/// 模型文件优先用 int8（更快更小），没有时回落到普通 onnx
pub fn model_file(root: &Path, package: &TtsPackage) -> Option<PathBuf> {
    let model = root.join(&package.model);
    if model.is_file() {
        return Some(model);
    }

    let int8 = model.with_file_name(
        model
            .file_name()?
            .to_string_lossy()
            .replace(".onnx", ".int8.onnx"),
    );
    int8.is_file().then_some(int8)
}

/// 逗号分隔的多个文件是否都存在
fn files_ready(root: &Path, value: Option<&String>) -> bool {
    value.is_none_or(|paths| {
        paths
            .split(',')
            .filter(|path| !path.trim().is_empty())
            .all(|path| root.join(path.trim()).is_file())
    })
}

/// 包是否就位：按 `kind` 校验各自必需的文件
pub fn package_ready(root: &Path, package: &TtsPackage) -> bool {
    let has_model = model_file(root, package).is_some();
    let has_tokens = root.join(&package.tokens).is_file();
    let has_data = package
        .data_dir
        .as_ref()
        .is_none_or(|path| root.join(path).is_dir());
    let has_dict = package
        .dict_dir
        .as_ref()
        .is_none_or(|path| root.join(path).is_dir());
    let has_lexicon = files_ready(root, package.lexicon.as_ref());
    let has_rules = files_ready(root, package.rule_fsts.as_ref());

    let kind_ok = if is_vits(package) {
        // VITS / MeloTTS：词典 + 可选 jieba 目录即可，不需要音色向量表
        package.lexicon.is_some()
    } else {
        // Kokoro：必须有 voices.bin 与 espeak 数据
        package
            .voices
            .as_ref()
            .is_some_and(|path| root.join(path).is_file())
            && has_data
    };

    has_model && has_tokens && has_data && has_dict && has_lexicon && has_rules && kind_ok
}

pub fn is_vits(package: &TtsPackage) -> bool {
    package.kind.eq_ignore_ascii_case("vits")
}

pub fn status(app: &AppHandle) -> TtsStatus {
    let Some((root, manifest)) = load(app) else {
        return TtsStatus {
            available: false,
            voices: Vec::new(),
            reason: Some(
                "音色清单缺失：请确认 resources/models/tts/manifest.json 存在".to_string(),
            ),
        };
    };

    let ready = manifest
        .packages
        .iter()
        .all(|package| package_ready(&root, package));

    TtsStatus {
        available: ready,
        voices: manifest
            .voices
            .iter()
            .map(|voice| TtsVoiceInfo {
                id: voice.id.clone(),
                lang: voice.lang.clone(),
                name: voice.name.clone(),
                pair: voice.pair.clone(),
                description: voice.description.clone(),
                installed: ready,
            })
            .collect(),
        reason: if ready {
            None
        } else {
            Some("内置语音模型未安装：请把 Kokoro 模型放到 resources/models/tts/kokoro".to_string())
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn built_in_manifest_is_valid() {
        let manifest: TtsManifest =
            serde_json::from_str(DEFAULT_MANIFEST).expect("内置 manifest 必须是合法 JSON");

        assert_eq!(manifest.packages.len(), 1, "固定为一个双语模型包");
        assert!(!manifest.voices.is_empty());

        let mut ids = std::collections::HashSet::new();
        for voice in &manifest.voices {
            assert!(ids.insert(voice.id.as_str()), "音色 id 不能重复");
            assert!(!voice.pair.is_empty());
            assert!(!voice.description.is_empty());
        }

        // 每个 pair 必须中英成对，否则"统一音色"不成立
        let mut pairs: std::collections::HashMap<&str, (bool, bool)> =
            std::collections::HashMap::new();
        for voice in &manifest.voices {
            let entry = pairs.entry(voice.pair.as_str()).or_insert((false, false));
            if voice.lang == "en" {
                entry.0 = true;
            }
            if voice.lang == "zh" {
                entry.1 = true;
            }
        }
        for (pair, (has_en, has_zh)) in pairs {
            assert!(has_en && has_zh, "pair {pair} 缺少中文或英文音色");
        }
    }
}

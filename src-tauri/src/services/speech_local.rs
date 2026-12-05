//! Windows 离线语音识别（不经过任何 AI 服务商）。
//!
//! 使用系统自带的 `System.Speech`（SAPI）识别器：
//!   - 完全本地，不联网、不产生 API 调用；
//!   - 语言跟随本机已安装的识别器：中文系统用 `zh-CN`，英文系统用 `en-US`；
//!   - 英语 + 本地词库时用 `Choices` 约束候选；中文等其它语言用
//!     `DictationGrammar` 自由听写，把整句转成文字。
//!
//! 为什么不用纯算法：声学识别必须有声学模型，这一层由 Windows 提供；
//! 本模块负责"调用系统引擎 + （英语场景）用词库约束候选 + 返回文本"。

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::models::speech::{SpeechLocalStatus, SpeechLocalTranscript};

const STATUS_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$cultures = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | ForEach-Object { $_.Culture.Name })
@{ ok = $true; cultures = $cultures } | ConvertTo-Json -Compress
"#;

const LISTEN_SCRIPT: &str = r#"
param([string]$TermsPath, [int]$Seconds = 8, [string]$Language = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech

$installed = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers())
if ($installed.Count -eq 0) {
  @{ ok = $false; error = 'no-recognizer' } | ConvertTo-Json -Compress
  exit 0
}

# 用户指定语言优先；否则中文 → 英文 → 第一个可用的识别器
$name = ''
if ($Language) {
  $hit = $installed | Where-Object { $_.Culture.Name -ieq $Language } | Select-Object -First 1
  if (-not $hit) {
    $hit = $installed | Where-Object { $_.Culture.Name -like "$Language*" } | Select-Object -First 1
  }
  if ($hit) { $name = $hit.Culture.Name }
}
if (-not $name) {
  $hit = $installed | Where-Object { $_.Culture.Name -like 'zh-*' } | Select-Object -First 1
  if (-not $hit) {
    $hit = $installed | Where-Object { $_.Culture.Name -like 'en-*' } | Select-Object -First 1
  }
  if (-not $hit) { $hit = $installed | Select-Object -First 1 }
  $name = $hit.Culture.Name
}

$culture = [System.Globalization.CultureInfo]::GetCultureInfo($name)
$engine = $null
try {
  $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine -ArgumentList $culture
} catch {
  @{ ok = $false; error = 'engine'; culture = $name } | ConvertTo-Json -Compress
  exit 0
}

$terms = @()
if ($TermsPath -and (Test-Path -LiteralPath $TermsPath)) {
  $raw = Get-Content -LiteralPath $TermsPath -Raw -Encoding UTF8
  if ($raw -and $raw.Trim()) { $terms = @($raw | ConvertFrom-Json) }
}

# 先试词库 grammar（英语 + 词库），失败或无词库时退回自由听写；
# 两种情况都用 Grammars.Count 确认真的挂上了，避免 Recognize 时报
# "At least one grammar must be loaded"。
$loaded = 0
if ($culture.Name -like 'en-*' -and $terms.Count -gt 0) {
  try {
    $choices = New-Object System.Speech.Recognition.Choices
    foreach ($term in $terms) { if ($term) { $choices.Add([string]$term) } }
    if ($choices.Count -gt 0) {
      $builder = New-Object System.Speech.Recognition.GrammarBuilder
      $builder.Culture = $culture
      $null = $builder.Append($choices)
      $grammar = New-Object System.Speech.Recognition.Grammar -ArgumentList $builder
      $engine.LoadGrammar($grammar)
      $loaded = $engine.Grammars.Count
    }
  } catch {
    $loaded = 0
  }
}

if ($loaded -eq 0) {
  # 自由听写：用 GrammarBuilder.AppendDictation() 构造，
  # 比直接 new DictationGrammar 更容易被非英语识别器接受
  try {
    $builder = New-Object System.Speech.Recognition.GrammarBuilder
    $builder.Culture = $culture
    $builder.AppendDictation()
    $grammar = New-Object System.Speech.Recognition.Grammar -ArgumentList $builder
    $engine.LoadGrammar($grammar)
    $loaded = $engine.Grammars.Count
  } catch {
    $loaded = 0
  }
}

if ($loaded -eq 0) {
  @{ ok = $false; error = 'no-grammar'; culture = $culture.Name } | ConvertTo-Json -Compress
  if ($engine) { $engine.Dispose() }
  exit 0
}

try {
  $engine.SetInputToDefaultAudioDevice()
} catch {
  @{ ok = $false; error = 'no-input'; culture = $culture.Name } | ConvertTo-Json -Compress
  if ($engine) { $engine.Dispose() }
  exit 0
}

try {
  $result = $engine.Recognize([TimeSpan]::FromSeconds($Seconds))
  $text = if ($result) { $result.Text } else { '' }
  @{ ok = $true; text = $text; culture = $culture.Name } | ConvertTo-Json -Compress
} catch {
  # 不把 .NET 的英文异常透给界面，只回错误码，由 Rust 侧给中文提示
  @{ ok = $false; error = 'recognize'; culture = $culture.Name } | ConvertTo-Json -Compress
} finally {
  if ($engine) { $engine.Dispose() }
}
"#;

pub fn status() -> AppResult<SpeechLocalStatus> {
    let raw = run_script(STATUS_SCRIPT, &[])?;
    let value = parse_json(&raw, "语音识别器状态")?;
    let cultures = value
        .get("cultures")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    // 任何已安装的识别器都能用：中文系统通常只有 zh-CN，
    // 英文系统通常只有 en-US，不该因为缺 en-US 就判定"不可用"。
    let available = !cultures.is_empty();
    Ok(SpeechLocalStatus {
        available,
        cultures,
    })
}

/// 一次离线听写。
///
/// `language` 为空时优先中文、其次英文、最后任意可用识别器；
/// 英语且词库非空时用词库 grammar 约束候选，其它语言走自由听写。
pub fn listen(
    terms: &[String],
    seconds: u64,
    language: Option<&str>,
) -> AppResult<SpeechLocalTranscript> {
    let seconds = seconds.clamp(3, 15);
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    let terms_path = std::env::temp_dir().join(format!("sage-speech-terms-{stamp}.json"));
    let json = serde_json::to_string(terms)
        .map_err(|_| AppError::internal("语音词表生成失败，请重试"))?;
    fs::write(&terms_path, json)
        .map_err(|_| AppError::internal("无法写入语音词表，请检查临时目录权限"))?;

    let terms_arg = terms_path.to_string_lossy().to_string();
    let language = language.unwrap_or_default();
    let result = run_script(
        LISTEN_SCRIPT,
        &[terms_arg.as_str(), &seconds.to_string(), language],
    );
    let _ = fs::remove_file(&terms_path);
    let raw = result?;

    let value = parse_json(&raw, "本地语音识别")?;
    let ok = value.get("ok").and_then(Value::as_bool).unwrap_or(false);
    if !ok {
        let error = value.get("error").and_then(Value::as_str).unwrap_or_default();
        return Err(AppError::new("unavailable", listen_error_message(error)));
    }

    Ok(SpeechLocalTranscript {
        text: value
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .trim()
            .to_string(),
        culture: value
            .get("culture")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string(),
    })
}

/// 错误码 → 中文提示。
///
/// 脚本内部的 .NET 异常一律不外传（英文、且对用户没有意义），
/// 界面只看到这里的中文说明。
fn listen_error_message(code: &str) -> &'static str {
    match code {
        "no-recognizer" => {
            "本机没有可用的语音识别器：请在 Windows 设置 → 时间和语言 → 语言和区域中添加中文（简体）或 English (US)，并勾选语音识别"
        }
        "engine" => "无法启动该语言的语音识别器，请确认对应的语音包已安装完成",
        "no-grammar" => {
            "语音识别引擎没有加载到听写语法：该语言的语音组件可能不完整，请在 Windows 设置的「语言和区域」里为中文或 English (US) 安装语音识别，然后重启应用再试"
        }
        "no-input" => {
            "没有可用的麦克风：请检查麦克风是否连接，并在 Windows 设置的「隐私和安全性 → 麦克风」中允许桌面应用访问"
        }
        "recognize" => "本地语音识别没有完成，请靠近麦克风再说一次",
        _ => "本地语音识别没有完成，请重试",
    }
}

fn parse_json(raw: &str, scope: &str) -> AppResult<Value> {
    serde_json::from_str(raw.trim())
        .map_err(|_| AppError::internal(format!("{scope}返回了无法解析的内容")))
}

/// 写一个临时 ps1 再执行：避免把词库或路径拼进命令行造成注入
fn run_script(script: &str, args: &[&str]) -> AppResult<String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|value| value.as_millis())
        .unwrap_or(0);
    let script_path: PathBuf =
        std::env::temp_dir().join(format!("sage-speech-{}-{stamp}.ps1", std::process::id()));
    fs::write(&script_path, script)
        .map_err(|_| AppError::internal("无法写入语音脚本，请检查临时目录权限"))?;

    let mut command = Command::new("powershell.exe");
    command.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
    ]);
    command.arg(&script_path);
    for arg in args {
        command.arg(arg);
    }

    let output = match command.output() {
        Ok(output) => output,
        Err(_) => {
            let _ = fs::remove_file(&script_path);
            return Err(AppError::new(
                "unavailable",
                "无法启动系统语音识别组件，请确认 PowerShell 可正常运行",
            ));
        }
    };
    let _ = fs::remove_file(&script_path);

    if !output.status.success() {
        return Err(AppError::new(
            "unavailable",
            "系统语音识别没有正常结束，请重试",
        ));
    }

    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_terms_serialize_to_empty_array() {
        // 中文听写不需要词库，空词库必须能正常写入临时文件
        let json = serde_json::to_string(&Vec::<String>::new()).unwrap();
        assert_eq!(json, "[]");
    }

    #[test]
    fn json_parse_reports_clear_errors() {
        assert!(parse_json("not json", "测试").is_err());
    }

    #[test]
    fn error_codes_map_to_chinese_messages() {
        for code in [
            "no-recognizer",
            "engine",
            "no-grammar",
            "no-input",
            "recognize",
            "something-new",
        ] {
            let message = listen_error_message(code);
            assert!(!message.is_empty(), "code={code}");
            assert!(
                message.chars().any(|ch| ('\u{4e00}'..='\u{9fff}').contains(&ch)),
                "提示必须是中文：{message}"
            );
            assert!(
                !message.is_ascii(),
                "不允许整句只有英文：{message}"
            );
        }
    }
}

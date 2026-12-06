/**
 * 语音朗读：内置 Kokoro 双语单模型 + 成对音色。
 *
 * 朗读偏好是设备级设置（不同设备可用音色不同），存在 `useUiStore`，
 * 不写入后端的 `app_settings`。
 */

export type TtsLang = "en" | "zh";
export type TtsEngineMode = "auto" | "system" | "local";

export interface TtsVoiceInfo {
  id: string;
  lang: TtsLang;
  name: string;
  /** 配对编号：同 pair 的英文与中文音色一起切换 */
  pair: string;
  description: string;
  /** 模型包是否就位；缺失时整体回退系统语音 */
  installed: boolean;
}

export interface TtsStatus {
  available: boolean;
  voices: TtsVoiceInfo[];
  reason: string | null;
}

export interface TtsAudio {
  voiceId: string;
  sampleRate: number;
  durationMs: number;
  /** WAV（16-bit PCM）base64 */
  audioBase64: string;
  cached: boolean;
}

export interface TtsSettings {
  /** 是否自动朗读 AI 回复 */
  autoSpeak: boolean;
  /** 发声方式：auto = 本地可用则本地，否则系统 */
  engine: TtsEngineMode;
  /** 中英音色配对（同 pair 听感一致） */
  voiceEn: string | null;
  voiceZh: string | null;
  /** 系统语音的音色（voiceURI） */
  systemVoiceEn: string | null;
  systemVoiceZh: string | null;
  /** 0.6–1.2，默认略慢于常速，便于学习 */
  rate: number;
}

export const DEFAULT_TTS_SETTINGS: TtsSettings = {
  autoSpeak: true,
  engine: "auto",
  voiceEn: null,
  voiceZh: null,
  systemVoiceEn: null,
  systemVoiceZh: null,
  rate: 0.92,
};

export interface SpeechSegment {
  text: string;
  lang: TtsLang;
}

export interface SpeechEngine {
  readonly kind: "system" | "local";
  /** 播放到结束才 resolve；被 stop 打断时也 resolve */
  speak(text: string, voiceId: string | null, rate: number): Promise<void>;
  stop(): void;
}

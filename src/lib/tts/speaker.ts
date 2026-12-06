import type {
  SpeechEngine,
  SpeechSegment,
  TtsLang,
  TtsSettings,
  TtsStatus,
} from "@/types/tts";
import { splitByLanguage, splitSentences } from "./split";
import { SystemSpeechEngine } from "./system-engine";
import { LocalSpeechEngine } from "./local-engine";

/**
 * 朗读调度：切句 → 按语言选模型 → 串行播放。
 *
 * 两个模型（英文 / 中文）共用一套语速与停顿规则，音色按语言配对，
 * 目标是"讲解和例句听起来像同一个人"。
 */

let generation = 0;
let active: SpeechEngine | null = null;

function pickLocalVoice(lang: TtsLang, settings: TtsSettings, status: TtsStatus | null): string | null {
  const preferred = lang === "zh" ? settings.voiceZh : settings.voiceEn;
  if (preferred && status?.voices.some((voice) => voice.id === preferred)) {
    return preferred;
  }
  return status?.voices.find((voice) => voice.lang === lang)?.id ?? null;
}

function pickSystemVoice(lang: TtsLang, settings: TtsSettings): string | null {
  return lang === "zh" ? settings.systemVoiceZh : settings.systemVoiceEn;
}

function engineFor(settings: TtsSettings, status: TtsStatus | null): SpeechEngine {
  const localReady = status?.available === true;
  const useLocal =
    settings.engine === "local" ? localReady : settings.engine === "auto" && localReady;

  const desired: SpeechEngine["kind"] = useLocal ? "local" : "system";
  if (active?.kind !== desired) {
    active?.stop();
    active = desired === "local" ? new LocalSpeechEngine() : new SystemSpeechEngine();
  }
  return active;
}

export interface SpeakInput {
  text: string;
  settings: TtsSettings;
  status: TtsStatus | null;
}

/**
 * 同一语言的相邻句子合并成一段再合成。
 *
 * 逐句合成会让每句重新起韵律、句间有明显断口；合并到 90 字以内既减少
 * 请求次数，也让模型内部保留停顿，同时控制单段合成耗时（Rust 上限 240 字）。
 */
function mergeSegments(segments: SpeechSegment[], maxChars = 90): SpeechSegment[] {
  const out: SpeechSegment[] = [];
  for (const segment of segments) {
    const last = out[out.length - 1];
    if (last && last.lang === segment.lang && last.text.length + segment.text.length <= maxChars) {
      last.text = `${last.text} ${segment.text}`;
    } else {
      out.push({ ...segment });
    }
  }
  return out;
}

/**
 * 朗读一段文本；再次调用会打断上一次。
 * 返回的 Promise 在读完或被打断后 resolve，不会 reject。
 */
export async function speakText({ text, settings, status }: SpeakInput): Promise<void> {
  const current = ++generation;
  const engine = engineFor(settings, status);
  const segments = mergeSegments(
    splitSentences(text).flatMap((sentence) => splitByLanguage(sentence)),
  );

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (current !== generation) return;

    const localVoice = pickLocalVoice(segment.lang, settings, status);
    const systemVoice = pickSystemVoice(segment.lang, settings);

    // 本地模型：趁播放当前段时先合成下一段（写入缓存），避免句间空档
    const upcoming = segments[index + 1];
    if (upcoming && engine instanceof LocalSpeechEngine) {
      engine.prefetch(
        upcoming.text,
        pickLocalVoice(upcoming.lang, settings, status),
        settings.rate,
      );
    }

    try {
      await engine.speak(
        segment.text,
        engine.kind === "local" ? localVoice : systemVoice,
        settings.rate,
      );
    } catch {
      if (current !== generation) return;
      // 本地合成失败（模型损坏、路径异常）时自动回退系统语音，不打断整段朗读
      if (engine.kind === "local") {
        active = new SystemSpeechEngine();
        await active.speak(segment.text, systemVoice, settings.rate).catch(() => undefined);
      }
    }
  }
}

/** 立即停止并丢弃后续句子 */
export function stopSpeech(): void {
  generation += 1;
  active?.stop();
  active = null;
}

/** 供界面判断是否要显示"停止"图标 */
export function speechGeneration(): number {
  return generation;
}

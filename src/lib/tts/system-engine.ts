import type { SpeechEngine } from "@/types/tts";
import { langTagOf } from "./split";

/**
 * 系统语音：WebView2 / 浏览器自带的 SpeechSynthesis。
 *
 * 作为兜底路径存在：本地语音包未安装、或用户显式选择"系统"时使用。
 * 音色由操作系统提供，跨平台差异大，因此只暴露 voiceURI 供用户选择。
 */

let cached: SpeechSynthesisVoice[] = [];

function synth(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return window.speechSynthesis;
}

/** 已加载的系统音色（首次调用可能为空，需要等 voiceschanged） */
export function systemVoices(): { id: string; name: string; lang: string }[] {
  const api = synth();
  if (!api) return [];
  const voices = api.getVoices();
  if (voices.length > 0) cached = voices;
  return cached.map((voice) => ({ id: voice.voiceURI, name: voice.name, lang: voice.lang }));
}

/** 首次获取音色是异步的：等一次 voiceschanged，最多 800ms */
export function waitForVoices(timeoutMs = 800): Promise<void> {
  const api = synth();
  if (!api) return Promise.resolve();
  if (api.getVoices().length > 0) return Promise.resolve();

  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      api.removeEventListener("voiceschanged", done);
      resolve();
    };
    api.addEventListener("voiceschanged", done);
    setTimeout(done, timeoutMs);
  });
}

export class SystemSpeechEngine implements SpeechEngine {
  readonly kind = "system" as const;

  async speak(text: string, voiceId: string | null, rate: number): Promise<void> {
    const api = synth();
    if (!api) throw new Error("当前环境不支持系统语音");

    api.cancel();
    await waitForVoices();

    return new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(text);
      const voices = cached;
      const tag = langTagOf(text);
      const chosen =
        (voiceId ? voices.find((voice) => voice.voiceURI === voiceId) : undefined) ??
        voices.find((voice) => voice.lang === tag) ??
        voices.find((voice) => voice.lang.startsWith(tag.slice(0, 2)));

      if (chosen) {
        utterance.voice = chosen;
        utterance.lang = chosen.lang;
      } else {
        utterance.lang = tag;
      }
      utterance.rate = rate;
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();

      api.speak(utterance);
    });
  }

  stop(): void {
    synth()?.cancel();
  }
}

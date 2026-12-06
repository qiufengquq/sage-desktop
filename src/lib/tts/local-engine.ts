import type { SpeechEngine } from "@/types/tts";
import { ttsService } from "@/services/api";

/**
 * 本地双模型引擎：Rust 合成 WAV → 前端 AudioContext 播放。
 *
 * 合成在 Rust 侧缓存（同句同音色同语速直接命中），前端只负责排队与打断；
 * 语速在合成阶段就已应用，播放时不再变速，避免音高失真。
 */

let context: AudioContext | null = null;

function audioContext(): AudioContext {
  if (!context) {
    context = new AudioContext();
  }
  return context;
}

function decodeBase64(value: string): ArrayBuffer {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes.buffer;
}

export class LocalSpeechEngine implements SpeechEngine {
  readonly kind = "local" as const;
  private source: AudioBufferSourceNode | null = null;

  async speak(text: string, voiceId: string | null, rate: number): Promise<void> {
    const response = await ttsService.speak(text, voiceId, rate);
    if (!response.ok) {
      throw new Error(response.error.detail ?? response.error.message);
    }

    const ctx = audioContext();
    if (ctx.state === "suspended") await ctx.resume();

    const buffer = await ctx.decodeAudioData(decodeBase64(response.data.audioBase64));

    await new Promise<void>((resolve) => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);
      source.onended = () => {
        if (this.source === source) this.source = null;
        resolve();
      };
      this.source = source;
      source.start();
    });
  }

  /**
   * 预合成下一段：只把音频写进 Rust 侧缓存，不播放。
   * 播放当前段的同时先合成下一段，能把句间空档抹平。
   */
  prefetch(text: string, voiceId: string | null, rate: number): void {
    void ttsService.speak(text, voiceId, rate).catch(() => undefined);
  }

  stop(): void {
    const source = this.source;
    this.source = null;
    try {
      source?.stop();
    } catch {
      // 已经停止时 stop 会抛，忽略即可
    }
  }
}

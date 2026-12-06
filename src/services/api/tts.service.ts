import type { ApiResult, RequestOptions } from "@/types";
import type { TtsAudio, TtsStatus } from "@/types/tts";
import { latency } from "@/services/mock/base";
import { COMMANDS } from "./contracts";
import { serve } from "./transport";

/**
 * 离线语音合成。
 *
 * 模型内置：浏览器模式没有本地模型，返回 `available: false`；
 * 桌面端模型缺失时同样返回不可用，前端统一回退系统语音。
 */
export function getStatus(options: RequestOptions = {}): Promise<ApiResult<TtsStatus>> {
  return serve(
    COMMANDS.ttsStatus,
    async () => {
      await latency(options.signal);
      return {
        available: false,
        voices: [],
        reason: "浏览器模式没有内置语音模型，将使用系统语音",
      } satisfies TtsStatus;
    },
    { request: options },
  );
}

export function speak(
  text: string,
  voiceId: string | null,
  speed: number,
  options: RequestOptions = {},
): Promise<ApiResult<TtsAudio>> {
  return serve(
    COMMANDS.ttsSpeak,
    async () => {
      throw { code: "unavailable", message: "浏览器模式不支持本地语音合成", retryable: false };
    },
    { args: { text, voiceId, speed }, request: options },
  );
}

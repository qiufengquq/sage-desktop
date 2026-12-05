import type {
  ApiResult,
  RequestOptions,
  SpeechLocalStatus,
  SpeechLocalTranscript,
  SpeechRecognition,
} from "@/types";
import { latency } from "@/services/mock/base";
import { COMMANDS } from "./contracts";
import { serve } from "./transport";

/**
 * 语音输入服务（全部本地）。
 *
 * - `recognize`：任何识别文本都会经过本地发音词库 + 上下文纠错；
 * - `listenLocal`：内置 sherpa-onnx 模型把录音直接转成文字，不联网、不依赖服务商。
 *
 * mock 模式下不做假识别：纠错原文返回，本地听写明确报不可用。
 */
export function recognize(
  text: string,
  contextEntityIds: string[] = [],
  page?: string,
  options: RequestOptions = {},
): Promise<ApiResult<SpeechRecognition>> {
  return serve(
    COMMANDS.speechRecognize,
    async () => {
      await latency(options.signal);
      return { correctedText: text, matches: [], lexiconSize: 0 };
    },
    {
      args: { text, contextEntityIds, page: page ?? null },
      request: options,
    },
  );
}

/**
 * 查询内置离线语音模型是否就位。
 *
 * 模型随安装包分发；mock 模式一律返回不可用，避免误以为可以识别。
 */
export function localStatus(
  options: RequestOptions = {},
): Promise<ApiResult<SpeechLocalStatus>> {
  return serve(
    COMMANDS.speechLocalStatus,
    async () => ({ available: false, cultures: [] }),
    { request: options },
  );
}

/**
 * 用内置模型识别一段录音。
 *
 * `pcmBase64` 为小端 16bit 单声道 PCM，`sampleRate` 为采集采样率。
 */
export function listenLocal(
  pcmBase64: string,
  sampleRate: number,
  options: RequestOptions = {},
): Promise<ApiResult<SpeechLocalTranscript>> {
  return serve(
    COMMANDS.speechLocalListen,
    async () => {
      throw {
        code: "unavailable",
        message: "离线语音识别只在桌面端可用",
        detail: "mock 模式下没有内置语音模型",
        retryable: false,
      };
    },
    {
      args: { pcmBase64, sampleRate },
      request: options,
    },
  );
}

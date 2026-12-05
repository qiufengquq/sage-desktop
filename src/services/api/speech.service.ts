import type {
  ApiResult,
  RequestOptions,
  SpeechLocalStatus,
  SpeechLocalTranscript,
  SpeechRecognition,
  SpeechTranscribeInput,
  SpeechTranscription,
} from "@/types";
import { latency } from "@/services/mock/base";
import { COMMANDS } from "./contracts";
import { serve } from "./transport";

/**
 * 语音输入服务。
 *
 * - `recognize`：任何引擎的识别文本都会经过本地发音词库 + 上下文纠错；
 * - `transcribe`：把录音交给当前服务商的 `/audio/transcriptions`，
 *   解决 WebView2 没有 Web Speech API 的问题。
 *
 * mock 模式下不做假识别：纠错原文返回，转写明确报不可用。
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

export function transcribe(
  input: SpeechTranscribeInput,
  options: RequestOptions = {},
): Promise<ApiResult<SpeechTranscription>> {
  return serve(
    COMMANDS.speechTranscribe,
    async () => {
      throw {
        code: "unavailable",
        message: "语音转写需要桌面端与服务商音频模型",
        detail: "mock 模式下没有本地转写引擎",
        retryable: false,
      };
    },
    {
      args: {
        providerId: input.providerId ?? null,
        model: input.model ?? null,
        mime: input.mime,
        audioBase64: input.audioBase64,
      },
      request: options,
    },
  );
}

/**
 * 查询本机是否具备离线英语识别能力。
 *
 * 依赖 Windows 已安装的 en-US 语音识别语言包；mock 模式一律返回不可用，
 * 避免在没有桌面端的环境里误导用户。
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
 * 用 Windows 自带识别器做一次离线听写。
 *
 * `language` 缺省时后端优先中文、其次英文；英语场景用本地词库约束候选，
 * 中文等其它语言自由听写，把整句转成文字。
 */
export function listenLocal(
  seconds?: number,
  language?: string,
  options: RequestOptions = {},
): Promise<ApiResult<SpeechLocalTranscript>> {
  return serve(
    COMMANDS.speechLocalListen,
    async () => {
      throw {
        code: "unavailable",
        message: "离线听写需要桌面端与 Windows 语音识别语言包",
        detail: "mock 模式下没有本地语音识别器",
        retryable: false,
      };
    },
    {
      args: { seconds: seconds ?? null, language: language ?? null },
      request: options,
    },
  );
}

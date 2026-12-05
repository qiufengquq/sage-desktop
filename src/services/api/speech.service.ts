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
 * - `listenLocal`：内置 sherpa-onnx 模型把整段录音转成文字，不联网、不依赖服务商；
 * - `streamStart/streamFeed/streamStop`：流式模型边说边出字，松手后再用 `listenLocal` 复核。
 *
 * mock 模式下不做假识别：纠错原文返回，本地听写/流式识别明确报不可用。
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

/** 流式识别不可用时的统一错误（mock / 模型缺失都会走这里） */
const STREAM_UNAVAILABLE = {
  code: "unavailable",
  message: "实时转写只在桌面端可用",
  detail: "mock 模式下没有流式语音模型",
  retryable: false,
} as const;

/**
 * 开始一次流式识别。
 *
 * 失败时调用方应回退到 `listenLocal` 的分段识别，不要阻塞录音。
 */
export function streamStart(
  options: RequestOptions = {},
): Promise<ApiResult<null>> {
  return serve(
    COMMANDS.speechStreamStart,
    async () => {
      throw STREAM_UNAVAILABLE;
    },
    { request: options },
  );
}

/**
 * 追加一段音频，返回当前累计文本（可能还是空串）。
 *
 * `pcmBase64` 为小端 16bit 单声道 PCM，`sampleRate` 为采集采样率。
 */
export function streamFeed(
  pcmBase64: string,
  sampleRate: number,
  options: RequestOptions = {},
): Promise<ApiResult<string>> {
  return serve(
    COMMANDS.speechStreamFeed,
    async () => {
      throw STREAM_UNAVAILABLE;
    },
    {
      args: { pcmBase64, sampleRate },
      request: options,
    },
  );
}

/** 结束流式识别，返回最后文本并释放音频流。 */
export function streamStop(
  options: RequestOptions = {},
): Promise<ApiResult<string>> {
  return serve(
    COMMANDS.speechStreamStop,
    async () => "",
    { request: options },
  );
}

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { SpeechMatch } from "@/types";
import { speechService } from "@/services/api";

/**
 * 语音输入：采集 PCM → 本地识别 → 本地词库纠错。
 *
 * 不依赖浏览器语音服务，也不依赖任何服务商接口；音频只在内存中处理，
 * 不落盘、不联网。
 *
 * 双引擎 + 逐句复核：
 *   - 说话过程中用流式模型（双语 Zipformer）每 400ms 增量识别，草稿以浅色显示；
 *   - 每说完一句（停顿约 600ms），把这一句的音频交给 SenseVoice 复核，
 *     通过后立即定稿并以正常颜色写入输入框；
 *   - 松手时把最后一句也送检，再对整段做一次词库 + 上下文纠错。
 *
 * 这样即使一次说很久，已确认的句子也已落进输入框，不会因为中途停止而大面积丢失。
 *
 * 流式模型不可用时（mock 或模型缺失）退回能量检测分段 + SenseVoice：
 * 每识别完一句就直接写入输入框，行为与之前一致。
 */

export type VoiceInputState = "idle" | "requesting" | "recording" | "transcribing";

interface VoiceInputOptions {
  /** 本次语音会话结束后的最终文本（已按上下文/词库纠错），只包含本次语音 */
  onText: (text: string, matches: SpeechMatch[]) => void;
  /** 录音过程中逐句返回**已复核**的累计文本，用于实时写入输入框 */
  onPartial?: (text: string) => void;
  /** 开始一次语音会话前回调，调用方可在此时记录输入框已有内容 */
  onSessionStart?: () => void;
  contextEntityIds?: string[];
  /** 当前界面，用于后续页面级加权 */
  page?: string;
  disabled?: boolean;
}

/** 一次录音上限，避免长时间占用麦克风 */
const MAX_RECORD_MS = 60_000;

/** 每段音频太短时直接提示，不做无意义的推理 */
const MIN_RECORD_MS = 300;

/** 一句话的最短长度；低于它的停顿会继续累积，避免把半句切断 */
const MIN_SEGMENT_MS = 400;

/** 非流式模式下停顿多久视为一句结束 */
const SILENCE_MS = 300;

/** 流式模式下停顿多久视为一句结束（留出气口，避免把半句送去复核） */
const SENTENCE_SILENCE_MS = 600;

/** 连续说话时的强制切分长度，保证文字能持续出现 */
const MAX_SEGMENT_MS = 4_000;

/** 流式模式下单句的强制切分长度，避免一句话无限延长 */
const MAX_SENTENCE_MS = 10_000;

/** 语音能量阈值（归一化振幅），用于区分说话与静音 */
const SPEECH_RMS = 0.0065;

/** 麦克风电平的显示增益：把正常说话映射到接近满格 */
const LEVEL_GAIN = 16;

/** 电平回落系数，让波形在字与字之间平滑收放 */
const LEVEL_DECAY = 0.65;

/** 模型只接受 16kHz；采集时优先按这个采样率打开*/
const TARGET_SAMPLE_RATE = 16_000;

/** 流式识别每次送出的音频长度：太短会增加推理次数，太长文字会一跳一跳 */
const FEED_INTERVAL_MS = 400;

/** 采集回调的缓冲区长度：约 128ms，兼顾波形动画与开销 */
const PROCESSOR_BUFFER = 2_048;

/**
 * 录音模式：
 * - `pending`：还在确认流式模型是否可用，先攒音频，两条链路都还没跑；
 * - `stream`：流式模型可用，边说边出字、逐句复核；
 * - `vad`：流式不可用，退回能量检测分段识别。
 */
type VoiceMode = "pending" | "stream" | "vad";

/** 等待 SenseVoice 复核的一句话 */
interface SegmentJob {
  audio: Float32Array;
  rate: number;
  /** 流式模型给出的这一句草稿；复核失败时兜底 */
  draft: string;
}

/**
 * 把新一段语音文本接到已有文本后面：
 * 两边都是拉丁字母/数字时补一个空格，中文等直接拼接。
 */
export function appendVoiceText(base: string, next: string): string {
  const left = base.trimEnd();
  const right = next.trimStart();
  if (!left) return right;
  if (!right) return base;
  const glue = /[A-Za-z0-9]$/.test(left) && /^[A-Za-z0-9]/.test(right) ? " " : "";
  return `${left}${glue}${right}`;
}

/** Float32 波形 → 小端 16bit PCM → base64 */
function floatToPcmBase64(samples: Float32Array): string {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]));
    view.setInt16(index * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  const bytes = new Uint8Array(buffer);
  let binary = "";
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return btoa(binary);
}

function mergeChunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const merged = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function rmsOf(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let index = 0; index < samples.length; index += 1) {
    sum += samples[index] * samples[index];
  }
  return Math.sqrt(sum / samples.length);
}

/* -------------------------------- 麦克风电平 ------------------------------- */

/**
 * 电平约每秒变化 8 次。如果放进 `useState`，整个调用方（对话页含消息列表、
 * 草案面板）都会跟着重渲染；改为外部 store，让波形自己订阅、自己重渲染。
 */
let levelValue = 0;
const levelListeners = new Set<() => void>();

function publishLevel(next: number) {
  const stable = next < 0.01 ? 0 : next;
  // 小于半个像素级的抖动不通知，减少无意义的渲染
  if (Math.abs(stable - levelValue) < 0.005) return;
  levelValue = stable;
  for (const listener of levelListeners) listener();
}

function subscribeLevel(listener: () => void): () => void {
  levelListeners.add(listener);
  return () => {
    levelListeners.delete(listener);
  };
}

/** 当前麦克风电平（0–1）；只在录音期间变化 */
export function useVoiceLevel(): number {
  return useSyncExternalStore(
    subscribeLevel,
    () => levelValue,
    () => 0,
  );
}

export function useVoiceInput({
  onText,
  onPartial,
  onSessionStart,
  contextEntityIds,
  page,
  disabled = false,
}: VoiceInputOptions) {
  const [state, setState] = useState<VoiceInputState>("idle");
  /** 还没复核的草稿：界面用浅色显示，复核通过后转为正常文本 */
  const [liveText, setLiveText] = useState("");

  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const muteRef = useRef<GainNode | null>(null);
  const timerRef = useRef<number | null>(null);
  const disposedRef = useRef(false);
  /** 结束流程只跑一次：按钮与超时可能同时触发 */
  const finishingRef = useRef(false);
  const levelRef = useRef(0);

  /** 非流式链路：当前待识别的音频（一句话） */
  const pendingRef = useRef<Float32Array[]>([]);
  const pendingSamplesRef = useRef(0);
  const capturedSamplesRef = useRef(0);
  const sampleRateRef = useRef(TARGET_SAMPLE_RATE);
  const speechSeenRef = useRef(false);
  const silentMsRef = useRef(0);
  /** 非流式链路：本次会话累计文本 */
  const sessionTextRef = useRef("");
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const segmentErrorRef = useRef<string | null>(null);

  /** 流式链路：当前这一句的音频（送 SenseVoice 复核用） */
  const segmentChunksRef = useRef<Float32Array[]>([]);
  const segmentSamplesRef = useRef(0);
  const segmentSpeechSeenRef = useRef(false);
  const segmentSilenceMsRef = useRef(0);
  /** 还没送给流式模型的音频 */
  const feedChunksRef = useRef<Float32Array[]>([]);
  const feedSamplesRef = useRef(0);
  /** 流式识别串行执行，避免并发推理打乱顺序 */
  const streamChainRef = useRef<Promise<void>>(Promise.resolve());
  /** 当前这一句的流式草稿（换句时清空） */
  const streamTextRef = useRef("");
  /** 已通过 SenseVoice 复核的文本 */
  const committedRef = useRef("");
  /** 等待复核的句子队列（保持说话顺序） */
  const jobsRef = useRef<SegmentJob[]>([]);
  /** 复核串行执行 */
  const verifyChainRef = useRef<Promise<void>>(Promise.resolve());
  /** 句序号：丢弃换句之后才返回的旧流式结果 */
  const epochRef = useRef(0);
  /** 本次会话走哪条链路 */
  const modeRef = useRef<VoiceMode>("vad");
  /** 流式模型的启动结果；停止录音时若还没返回，需要等它 */
  const streamStartRef = useRef<Promise<boolean> | null>(null);

  const latest = useRef({ onText, onPartial, onSessionStart, contextEntityIds, page });
  useEffect(() => {
    latest.current = { onText, onPartial, onSessionStart, contextEntityIds, page };
  }, [onText, onPartial, onSessionStart, contextEntityIds, page]);

  const supported =
    typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const releaseCapture = useCallback(() => {
    clearTimer();

    const processor = processorRef.current;
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
    }
    processorRef.current = null;

    sourceRef.current?.disconnect();
    sourceRef.current = null;
    muteRef.current?.disconnect();
    muteRef.current = null;

    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, [clearTimer]);

  /** 草稿 = 待复核的句子 + 当前这一句的流式结果 */
  const composeLive = useCallback(() => {
    let pending = "";
    for (const job of jobsRef.current) {
      pending = appendVoiceText(pending, job.draft);
    }
    return appendVoiceText(pending, streamTextRef.current);
  }, []);

  const syncLive = useCallback(() => {
    setLiveText(composeLive());
  }, [composeLive]);

  /**
   * 一句一句复核：SenseVoice 通过后立即并入已定稿文本。
   * 复核失败或没听清时退回该句的流式草稿，保证不丢内容。
   */
  const processJobs = useCallback(async () => {
    while (jobsRef.current.length > 0) {
      const job = jobsRef.current[0];
      let text = job.draft.trim();
      const result = await speechService.listenLocal(floatToPcmBase64(job.audio), job.rate);
      if (disposedRef.current) return;
      if (result.ok) {
        const verified = result.data.text.trim();
        if (verified) text = verified;
      }
      jobsRef.current.shift();
      if (text) committedRef.current = appendVoiceText(committedRef.current, text);
      syncLive();
      latest.current.onPartial?.(committedRef.current);
    }
  }, [syncLive]);

  /** 把攒下的音频送给流式模型，用返回的"当前句文本"更新草稿 */
  const flushStream = useCallback(() => {
    if (feedChunksRef.current.length === 0) return;
    const audio = mergeChunks(feedChunksRef.current);
    feedChunksRef.current = [];
    feedSamplesRef.current = 0;
    const rate = sampleRateRef.current;
    const epoch = epochRef.current;

    streamChainRef.current = streamChainRef.current
      .then(async () => {
        if (disposedRef.current) return;
        const result = await speechService.streamFeed(floatToPcmBase64(audio), rate);
        // 换句之后返回的旧结果直接丢弃
        if (disposedRef.current || !result.ok || epoch !== epochRef.current) return;
        const text = result.data.trim();
        if (!text || text === streamTextRef.current) return;
        streamTextRef.current = text;
        syncLive();
      })
      .catch(() => {
        // 命令异常同样只影响这一小段，继续后续音频
      });
  }, [syncLive]);

  /** 换句后重开流式会话，让草稿只统计当前这一句 */
  const restartStream = useCallback(() => {
    streamChainRef.current = streamChainRef.current
      .then(async () => {
        if (disposedRef.current) return;
        await speechService.streamStop();
        if (disposedRef.current) return;
        await speechService.streamStart();
      })
      .catch(() => {
        // 重开失败时只是没有实时草稿，逐句复核仍然照常
      });
  }, []);

  /**
   * 结束当前这一句：把音频排入复核队列，并重开流式会话。
   * `force` 用于松手时把最后一句也送检。
   */
  const cutSegment = useCallback(
    (force = false) => {
      const chunks = segmentChunksRef.current;
      const samples = segmentSamplesRef.current;
      const rate = sampleRateRef.current;
      const spoke = segmentSpeechSeenRef.current;
      const draft = streamTextRef.current;

      segmentChunksRef.current = [];
      segmentSamplesRef.current = 0;
      segmentSpeechSeenRef.current = false;
      segmentSilenceMsRef.current = 0;
      feedChunksRef.current = [];
      feedSamplesRef.current = 0;
      streamTextRef.current = "";
      epochRef.current += 1;

      const minimum = (rate * MIN_SEGMENT_MS) / 1000;
      if (samples >= minimum && (spoke || force)) {
        jobsRef.current.push({ audio: mergeChunks(chunks), rate, draft });
        verifyChainRef.current = verifyChainRef.current
          .then(processJobs)
          .catch(() => {
            // 单句失败不影响后续句子
          });
      }

      syncLive();
      if (modeRef.current === "stream" && !finishingRef.current) {
        restartStream();
      }
    },
    [processJobs, restartStream, syncLive],
  );

  /** 非流式链路：把当前缓冲的一句话送去识别 */
  const flushSegment = useCallback((isFinal = false) => {
    const chunks = pendingRef.current;
    const samples = pendingSamplesRef.current;
    const rate = sampleRateRef.current;

    pendingRef.current = [];
    pendingSamplesRef.current = 0;
    speechSeenRef.current = false;
    silentMsRef.current = 0;

    if (chunks.length === 0) return;
    const minimum = (rate * (isFinal ? MIN_RECORD_MS : MIN_SEGMENT_MS)) / 1000;
    if (samples < minimum) return;

    const audio = mergeChunks(chunks);
    chainRef.current = chainRef.current
      .then(async () => {
        if (disposedRef.current) return;
        const result = await speechService.listenLocal(floatToPcmBase64(audio), rate);
        if (disposedRef.current) return;
        if (!result.ok) {
          // 单句失败不打断整段输入；记住原因，整段都没识别出来时再提示
          segmentErrorRef.current ??= result.error.detail ?? result.error.message;
          return;
        }
        const text = result.data.text.trim();
        if (!text) return;
        sessionTextRef.current = appendVoiceText(sessionTextRef.current, text);
        latest.current.onPartial?.(sessionTextRef.current);
      })
      .catch(() => {
        // 网络/命令异常同样只影响当前句，继续处理后续音频
      });
  }, []);

  const applyCorrection = useCallback(async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setState("idle");
      return;
    }
    const {
      onText: deliver,
      contextEntityIds: context,
      page: currentPage,
    } = latest.current;
    const result = await speechService.recognize(trimmed, context ?? [], currentPage);
    if (disposedRef.current) return;
    if (result.ok) {
      deliver(result.data.correctedText, result.data.matches);
    } else {
      deliver(trimmed, []);
    }
    setState("idle");
  }, []);

  /** 非流式收尾：把最后一句识别完，再对整段纠错 */
  const finishSegments = useCallback(
    async (captured: number) => {
      flushSegment(true);
      await chainRef.current;
      if (disposedRef.current) return;

      const session = sessionTextRef.current.trim();
      if (!session) {
        setState("idle");
        const minimum = (sampleRateRef.current * MIN_RECORD_MS) / 1000;
        if (captured < minimum) {
          toast.error("说话时间太短，请说完一句再停止");
        } else {
          toast.error(segmentErrorRef.current ?? "没有听清，请靠近麦克风再说一次");
        }
        return;
      }

      await applyCorrection(session);
    },
    [applyCorrection, flushSegment],
  );

  /** 流式收尾：最后一句送检，等所有句子复核完再整段纠错 */
  const finishStreaming = useCallback(
    async (captured: number) => {
      cutSegment(true);
      await verifyChainRef.current;
      if (disposedRef.current) return;

      await streamChainRef.current;
      const stopped = await speechService.streamStop();
      if (disposedRef.current) return;

      const minimum = (sampleRateRef.current * MIN_RECORD_MS) / 1000;
      const session =
        committedRef.current.trim() || (stopped.ok ? stopped.data.trim() : "");
      if (!session) {
        setState("idle");
        if (captured < minimum) {
          toast.error("说话时间太短，请说完一句再停止");
        } else {
          toast.error("没有听清，请靠近麦克风再说一次");
        }
        return;
      }

      await applyCorrection(session);
    },
    [applyCorrection, cutSegment],
  );

  const resetSession = useCallback(() => {
    pendingRef.current = [];
    pendingSamplesRef.current = 0;
    capturedSamplesRef.current = 0;
    speechSeenRef.current = false;
    silentMsRef.current = 0;
    sessionTextRef.current = "";
    chainRef.current = Promise.resolve();
    segmentErrorRef.current = null;

    segmentChunksRef.current = [];
    segmentSamplesRef.current = 0;
    segmentSpeechSeenRef.current = false;
    segmentSilenceMsRef.current = 0;
    feedChunksRef.current = [];
    feedSamplesRef.current = 0;
    streamChainRef.current = Promise.resolve();
    streamTextRef.current = "";
    committedRef.current = "";
    jobsRef.current = [];
    verifyChainRef.current = Promise.resolve();
    epochRef.current = 0;
    modeRef.current = "vad";
    streamStartRef.current = null;

    levelRef.current = 0;
    publishLevel(0);
    setLiveText("");
  }, []);

  /** 停止采集：流式模式逐句复核，否则先把最后一句识别完再纠错 */
  const finish = useCallback(async () => {
    if (finishingRef.current) return;
    finishingRef.current = true;

    const context = contextRef.current;
    releaseCapture();
    if (context) {
      contextRef.current = null;
      void context.close();
    }

    const captured = capturedSamplesRef.current;

    try {
      setState("transcribing");

      // 可能还在等模型加载：先等启动结果，再决定走哪条链路
      const streaming =
        modeRef.current === "stream" ||
        (modeRef.current === "pending" && (await streamStartRef.current) === true);

      if (streaming) {
        await finishStreaming(captured);
      } else {
        await finishSegments(captured);
      }
    } finally {
      finishingRef.current = false;
      resetSession();
    }
  }, [finishSegments, finishStreaming, releaseCapture, resetSession]);

  const start = useCallback(async () => {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      toast.error("当前环境不支持录音");
      return;
    }
    if (typeof AudioContext === "undefined") {
      toast.error("当前环境不支持音频采集");
      return;
    }

    setState("requesting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (disposedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      const context = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
      contextRef.current = context;
      await context.resume();

      const sampleRate = context.sampleRate || TARGET_SAMPLE_RATE;
      sampleRateRef.current = sampleRate;

      const source = context.createMediaStreamSource(stream);
      sourceRef.current = source;
      const processor = context.createScriptProcessor(PROCESSOR_BUFFER, 1, 1);
      processorRef.current = processor;
      resetSession();
      latest.current.onSessionStart?.();
      // 先按"待定"采集：流式模型确认可用之前，音频也不会丢
      modeRef.current = "pending";

      processor.onaudioprocess = (event) => {
        const chunk = new Float32Array(event.inputBuffer.getChannelData(0));
        const rms = rmsOf(chunk);
        const chunkMs = (chunk.length / sampleRate) * 1000;

        // 波形动画：取本帧能量与衰减值的较大者，避免忽明忽暗
        levelRef.current = Math.max(
          Math.min(1, rms * LEVEL_GAIN),
          levelRef.current * LEVEL_DECAY,
        );
        publishLevel(levelRef.current);

        if (modeRef.current === "vad") {
          pendingRef.current.push(chunk);
          pendingSamplesRef.current += chunk.length;
          capturedSamplesRef.current += chunk.length;

          if (rms >= SPEECH_RMS) {
            speechSeenRef.current = true;
            silentMsRef.current = 0;
          } else {
            silentMsRef.current += chunkMs;
          }

          const pendingMs = (pendingSamplesRef.current / sampleRate) * 1000;
          const shouldFlush =
            speechSeenRef.current &&
            pendingMs >= MIN_SEGMENT_MS &&
            (silentMsRef.current >= SILENCE_MS || pendingMs >= MAX_SEGMENT_MS);
          if (shouldFlush) {
            flushSegment(false);
          }
          return;
        }

        // 待定/流式：这一句的音频全部留好，供 SenseVoice 复核
        capturedSamplesRef.current += chunk.length;
        if (modeRef.current === "pending") {
          // 万一流式模型最终不可用，这段音频还要交给能量检测分段
          pendingRef.current.push(chunk);
          pendingSamplesRef.current += chunk.length;
        }
        segmentChunksRef.current.push(chunk);
        segmentSamplesRef.current += chunk.length;
        feedChunksRef.current.push(chunk);
        feedSamplesRef.current += chunk.length;

        if (rms >= SPEECH_RMS) {
          segmentSpeechSeenRef.current = true;
          segmentSilenceMsRef.current = 0;
        } else {
          segmentSilenceMsRef.current += chunkMs;
        }

        if (modeRef.current !== "stream") return;

        const segmentMs = (segmentSamplesRef.current / sampleRate) * 1000;
        const sentenceEnded =
          segmentSpeechSeenRef.current &&
          ((segmentSilenceMsRef.current >= SENTENCE_SILENCE_MS &&
            segmentMs >= MIN_SEGMENT_MS) ||
            segmentMs >= MAX_SENTENCE_MS);
        if (sentenceEnded) {
          cutSegment(false);
          return;
        }

        if ((feedSamplesRef.current / sampleRate) * 1000 >= FEED_INTERVAL_MS) {
          flushStream();
        }
      };

      // ScriptProcessor 必须接到 destination 才会持续回调；
      // 串一个 0 增益节点，避免把麦克风声音放出来。
      const mute = context.createGain();
      mute.gain.value = 0;
      muteRef.current = mute;

      source.connect(processor);
      processor.connect(mute);
      mute.connect(context.destination);

      finishingRef.current = false;
      setState("recording");
      timerRef.current = window.setTimeout(() => {
        void finish();
      }, MAX_RECORD_MS);

      // 确认流式模型是否可用；加载期间采集到的音频已在缓冲区里，可用后立刻补送
      streamStartRef.current = (async () => {
        const result = await speechService.streamStart();
        if (disposedRef.current || modeRef.current !== "pending") return result.ok;
        if (result.ok) {
          modeRef.current = "stream";
          flushStream();
        } else {
          modeRef.current = "vad";
          // 退回非流式：这一段音频交给能量检测分段
          segmentChunksRef.current = [];
          segmentSamplesRef.current = 0;
          segmentSpeechSeenRef.current = false;
          segmentSilenceMsRef.current = 0;
          feedChunksRef.current = [];
          feedSamplesRef.current = 0;
        }
        return result.ok;
      })();
    } catch (error) {
      releaseCapture();
      const context = contextRef.current;
      contextRef.current = null;
      if (context) void context.close();
      setState("idle");

      const name = error instanceof DOMException ? error.name : "";
      if (name === "NotAllowedError" || name === "SecurityError") {
        toast.error("麦克风权限被拒绝，请在系统设置中允许本应用访问麦克风");
      } else if (name === "NotFoundError") {
        toast.error("没有检测到麦克风，请检查设备连接");
      } else if (name === "NotReadableError") {
        toast.error("麦克风被其他程序占用，请关闭后重试");
      } else {
        toast.error("无法启动录音，请检查麦克风权限");
      }
    }
  }, [cutSegment, finish, flushSegment, flushStream, releaseCapture, resetSession]);

  const stop = useCallback(() => {
    if (state === "recording") {
      void finish();
    }
  }, [finish, state]);

  const toggle = useCallback(() => {
    if (disabled) return;
    if (state === "recording") {
      stop();
      return;
    }
    if (state !== "idle") return;
    void start();
  }, [disabled, start, state, stop]);

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      releaseCapture();
      publishLevel(0);
      // 录音中切走页面时不会走 finish()，这里主动释放 Rust 侧的识别流，
      // 否则全局 Session 会一直持有上次的 C 对象。
      void speechService.streamStop();
      const context = contextRef.current;
      contextRef.current = null;
      if (context) void context.close();
    };
  }, [releaseCapture]);

  return {
    state,
    supported,
    liveText,
    recording: state === "recording",
    transcribing: state === "transcribing",
    toggle,
    stop,
  };
}

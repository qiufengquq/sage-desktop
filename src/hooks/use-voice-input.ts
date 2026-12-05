import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { SpeechMatch } from "@/types";
import { speechService } from "@/services/api";

/**
 * 语音输入：采集 PCM → 内置离线模型识别 → 本地词库纠错。
 *
 * 不依赖浏览器语音服务，也不依赖任何服务商接口；音频只在内存中处理，
 * 不落盘、不联网。
 */

export type VoiceInputState = "idle" | "requesting" | "recording" | "transcribing";

interface VoiceInputOptions {
  onText: (text: string, matches: SpeechMatch[]) => void;
  contextEntityIds?: string[];
  /** 当前界面，用于后续页面级加权 */
  page?: string;
  disabled?: boolean;
}

/** 一次录音上限，避免长音频拖慢识别 */
const MAX_RECORD_MS = 10_000;

/** 每段音频太短时直接提示，不做无意义的推理 */
const MIN_RECORD_MS = 300;

/** 模型只接受 16kHz；采集时优先按这个采样率打开*/
const TARGET_SAMPLE_RATE = 16_000;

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

export function useVoiceInput({ onText, contextEntityIds, page, disabled = false }: VoiceInputOptions) {
  const [state, setState] = useState<VoiceInputState>("idle");

  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const muteRef = useRef<GainNode | null>(null);
  const chunksRef = useRef<Float32Array[]>([]);
  const timerRef = useRef<number | null>(null);
  const disposedRef = useRef(false);
  /** 结束流程只跑一次：按钮与超时可能同时触发 */
  const finishingRef = useRef(false);

  const latest = useRef({ onText, contextEntityIds, page });
  useEffect(() => {
    latest.current = { onText, contextEntityIds, page };
  }, [onText, contextEntityIds, page]);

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

  const applyCorrection = useCallback(async (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setState("idle");
      return;
    }
    const { onText: deliver, contextEntityIds: context, page: currentPage } = latest.current;
    const result = await speechService.recognize(trimmed, context ?? [], currentPage);
    if (disposedRef.current) return;
    if (result.ok) {
      deliver(result.data.correctedText, result.data.matches);
    } else {
      deliver(trimmed, []);
    }
    setState("idle");
  }, []);

  /** 停止采集并识别 */
  const finish = useCallback(async () => {
    if (finishingRef.current) return;
    finishingRef.current = true;

    const context = contextRef.current;
    const sampleRate = context?.sampleRate ?? TARGET_SAMPLE_RATE;
    const chunks = chunksRef.current;
    chunksRef.current = [];

    releaseCapture();
    if (context) {
      contextRef.current = null;
      void context.close();
    }

    try {
      if (chunks.length === 0) {
        setState("idle");
        toast.error("没有录到声音，请检查麦克风后重试");
        return;
      }

      const samples = mergeChunks(chunks);
      if (samples.length < (sampleRate * MIN_RECORD_MS) / 1000) {
        setState("idle");
        toast.error("说话时间太短，请按住说完一句再松手");
        return;
      }

      setState("transcribing");
      const result = await speechService.listenLocal(floatToPcmBase64(samples), sampleRate);
      if (disposedRef.current) return;

      if (!result.ok) {
        setState("idle");
        toast.error(result.error.detail ?? result.error.message);
        return;
      }

      const text = result.data.text.trim();
      if (!text) {
        setState("idle");
        toast.error("没有听清，请靠近麦克风再说一次");
        return;
      }

      await applyCorrection(text);
    } finally {
      finishingRef.current = false;
    }
  }, [applyCorrection, releaseCapture]);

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

      const source = context.createMediaStreamSource(stream);
      sourceRef.current = source;
      const processor = context.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      chunksRef.current = [];

      processor.onaudioprocess = (event) => {
        chunksRef.current.push(new Float32Array(event.inputBuffer.getChannelData(0)));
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
  }, [finish, releaseCapture]);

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
      const context = contextRef.current;
      contextRef.current = null;
      if (context) void context.close();
    };
  }, [releaseCapture]);

  return {
    state,
    supported,
    recording: state === "recording",
    transcribing: state === "transcribing",
    toggle,
    stop,
  };
}

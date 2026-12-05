import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { SpeechMatch } from "@/types";
import { speechService } from "@/services/api";

/**
 * 语音输入：优先用系统 Web Speech；桌面端没有该能力时优先走 Windows
 * 离线识别（`speech_local_listen`），再退回录音 + 服务商转写，
 * 三条链路都会经过本地词库纠错。
 */

export type VoiceInputState = "idle" | "requesting" | "recording" | "transcribing";

interface SpeechRecognitionResultLike {
  transcript: string;
}

interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionEventLike {
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function speechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const target = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return target.SpeechRecognition ?? target.webkitSpeechRecognition ?? null;
}

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"];
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const separator = result.indexOf(",");
      resolve(separator >= 0 ? result.slice(separator + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取录音失败"));
    reader.readAsDataURL(blob);
  });
}

const MAX_RECORD_MS = 15_000;

/** 离线听写的单次录音时长（后端默认也是 8 秒） */
const LOCAL_LISTEN_SECONDS = 8;

/**
 * 模型名是否像音频/转写模型。
 *
 * 语音转写只能用它自己的模型（whisper-1、whisper-large-v3、SenseVoice…），
 * 复用它服务商之外的聊天模型会直接 404。
 */
function isAudioModel(name: string | null | undefined): boolean {
  if (!name) return false;
  const lower = name.toLowerCase();
  return ["whisper", "transcribe", "audio", "voice", "stt", "asr"].some((keyword) =>
    lower.includes(keyword),
  );
}

interface VoiceInputOptions {
  onText: (text: string, matches: SpeechMatch[]) => void;
  contextEntityIds?: string[];
  providerId?: string | null;
  model?: string | null;
  /** 当前界面，用于后续页面级加权 */
  page?: string;
  disabled?: boolean;
}

export function useVoiceInput({
  onText,
  contextEntityIds,
  providerId,
  model,
  page,
  disabled = false,
}: VoiceInputOptions) {
  const [state, setState] = useState<VoiceInputState>("idle");

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const disposedRef = useRef(false);
  /** 系统语音服务不可用时，回退到"录音 + 服务商转写" */
  const recordingFallbackRef = useRef<(() => void) | null>(null);
  /** Web Speech 不可用时若本机有离线识别器，优先走本地听写 */
  const localFallbackRef = useRef<(() => void) | null>(null);
  const webSpeechUnavailableRef = useRef(false);
  /** Windows 是否装了 en-US 离线识别器（探测失败按不可用处理） */
  const localAvailableRef = useRef(false);
  /** 离线听写是同步阻塞的一次调用，无法中途取消 */
  const localListeningRef = useRef(false);

  const latest = useRef({ onText, contextEntityIds, providerId, model, page });
  useEffect(() => {
    latest.current = { onText, contextEntityIds, providerId, model, page };
  }, [onText, contextEntityIds, providerId, model, page]);

  const supported = useMemo(
    () =>
      Boolean(speechRecognitionCtor()) ||
      (typeof MediaRecorder !== "undefined" &&
        typeof navigator !== "undefined" &&
        Boolean(navigator.mediaDevices?.getUserMedia)),
    [],
  );

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cleanupStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    recorderRef.current = null;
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

  const handleRecorded = useCallback(
    async (mimeType: string) => {
      clearTimer();
      cleanupStream();
      const chunks = chunksRef.current;
      chunksRef.current = [];
      if (chunks.length === 0) {
        setState("idle");
        toast.error("没有录到声音");
        return;
      }

      setState("transcribing");
      try {
        const blob = new Blob(chunks, { type: mimeType || "audio/webm" });
        const audioBase64 = await blobToBase64(blob);
        const result = await speechService.transcribe({
          providerId: latest.current.providerId ?? undefined,
          // 聊天模型（deepseek-flash、gpt-4o-mini …）不是转写模型，
          // 传过去只会 404；交给后端从服务商模型里挑音频模型
          model: isAudioModel(latest.current.model) ? (latest.current.model ?? undefined) : undefined,
          mime: blob.type || "audio/webm",
          audioBase64,
        });
        if (disposedRef.current) return;
        if (!result.ok) {
          setState("idle");
          toast.error(result.error.detail ?? result.error.message);
          return;
        }
        await applyCorrection(result.data.text);
      } catch {
        if (disposedRef.current) return;
        setState("idle");
        toast.error("语音转写失败，请重试");
      }
    },
    [applyCorrection, cleanupStream, clearTimer],
  );

  const startWebSpeech = useCallback(() => {
    const Ctor = speechRecognitionCtor();
    if (!Ctor) return;

    const recognition = new Ctor();
    recognition.lang = "en-US";
    recognition.continuous = false;
    recognition.interimResults = true;

    let transcript = "";
    recognition.onresult = (event) => {
      let text = "";
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result?.length) text += result[0].transcript;
      }
      transcript = text;
    };
    recognition.onerror = (event) => {
      recognitionRef.current = null;
      setState("idle");
      const code = (event as { error?: string } | null)?.error ?? "";

      if (code === "not-allowed" || code === "audio-capture") {
        toast.error(
          code === "not-allowed"
            ? "麦克风权限被拒绝：请在 Windows 设置 → 隐私和安全性 → 麦克风中允许桌面应用访问"
            : "没有检测到麦克风，请检查设备连接",
        );
        return;
      }

      // WebView2 里 Chromium 的在线语音服务通常不可用：
      // 有离线识别器就直接本地听写，否则退回录音 + 服务商转写
      webSpeechUnavailableRef.current = true;
      if (localAvailableRef.current) {
        toast.info("系统语音服务不可用，已切换到 Windows 离线识别");
        localFallbackRef.current?.();
      } else {
        toast.info("系统语音服务不可用，已切换到录音转写");
        recordingFallbackRef.current?.();
      }
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      const captured = transcript.trim();
      if (!captured) {
        setState("idle");
        return;
      }
      setState("transcribing");
      void applyCorrection(captured);
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setState("recording");
    } catch {
      recognitionRef.current = null;
      setState("idle");
      toast.error("语音输入启动失败");
    }
  }, [applyCorrection]);

  /** 桌面端离线听写：Windows 自带识别器 + 本地发音词库 grammar */
  const startLocalListen = useCallback(async () => {
    setState("recording");
    localListeningRef.current = true;
    // 跟随系统语言：中文 Windows 用 zh-CN 自由听写，英文 Windows 仍走英文词库 grammar
    const language = typeof navigator === "undefined" ? undefined : navigator.language;
    const result = await speechService.listenLocal(LOCAL_LISTEN_SECONDS, language);
    localListeningRef.current = false;
    if (disposedRef.current) return;
    if (!result.ok) {
      setState("idle");
      toast.error(result.error.detail ?? result.error.message);
      return;
    }
    const captured = result.data.text.trim();
    if (!captured) {
      setState("idle");
      toast.error("没有听清，请再说一次");
      return;
    }
    setState("transcribing");
    await applyCorrection(captured);
  }, [applyCorrection]);

  const startRecording = useCallback(async () => {
    const { providerId: currentProvider } = latest.current;
    if (!currentProvider) {
      toast.error("先选择一个 AI 服务商，语音转写需要音频模型");
      return;
    }
    if (
      typeof MediaRecorder === "undefined" ||
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      toast.error("当前环境不支持录音");
      return;
    }

    setState("requesting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      if (disposedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      chunksRef.current = [];

      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        void handleRecorded(recorder.mimeType || mimeType || "audio/webm");
      };
      recorder.start();
      setState("recording");
      timerRef.current = window.setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, MAX_RECORD_MS);
    } catch (error) {
      cleanupStream();
      setState("idle");
      const name = error instanceof DOMException ? error.name : "";
      if (name === "NotAllowedError" || name === "SecurityError") {
        toast.error(
          "麦克风权限被拒绝：请在 Windows 设置 → 隐私和安全性 → 麦克风中允许桌面应用访问",
        );
      } else if (name === "NotFoundError") {
        toast.error("没有检测到麦克风，请检查设备连接");
      } else if (name === "NotReadableError") {
        toast.error("麦克风被其他程序占用，请关闭后重试");
      } else {
        toast.error("无法启动录音，请检查麦克风权限");
      }
    }
  }, [cleanupStream, handleRecorded]);

  // 回退函数在 startRecording 定义后再挂上，避免 Web Speech 回调里引用未初始化变量
  useEffect(() => {
    recordingFallbackRef.current = () => {
      void startRecording();
    };
    localFallbackRef.current = () => {
      void startLocalListen();
    };
    return () => {
      recordingFallbackRef.current = null;
      localFallbackRef.current = null;
    };
  }, [startLocalListen, startRecording]);

  // 探测本机离线识别能力；非桌面端 mock 直接返回不可用
  const lastProbeRef = useRef(0);
  const refreshLocalStatus = useCallback(() => {
    lastProbeRef.current = Date.now();
    void speechService.localStatus().then((result) => {
      if (disposedRef.current) return;
      localAvailableRef.current = result.ok && result.data.available;
    });
  }, []);

  useEffect(() => {
    disposedRef.current = false;
    refreshLocalStatus();
  }, [refreshLocalStatus]);

  // 用户可能刚照着提示装完语音包，切回窗口时再探一次（3 秒节流）
  useEffect(() => {
    const onFocus = () => {
      if (Date.now() - lastProbeRef.current < 3_000) return;
      refreshLocalStatus();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshLocalStatus]);

  const stop = useCallback(() => {
    clearTimer();
    if (localListeningRef.current) {
      toast.info(`离线听写进行中，约 ${LOCAL_LISTEN_SECONDS} 秒后自动结束`);
      return;
    }
    if (recognitionRef.current) {
      recognitionRef.current.stop();
      return;
    }
    const recorder = recorderRef.current;
    if (recorder && recorder.state === "recording") {
      recorder.stop();
    }
  }, [clearTimer]);

  const toggle = useCallback(() => {
    if (disabled) return;
    if (state === "recording") {
      stop();
      return;
    }
    if (state !== "idle") return;

    if (speechRecognitionCtor() && !webSpeechUnavailableRef.current) {
      startWebSpeech();
    } else if (localAvailableRef.current) {
      void startLocalListen();
    } else {
      void startRecording();
    }
  }, [disabled, startLocalListen, startRecording, startWebSpeech, state, stop]);

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      clearTimer();
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      const recorder = recorderRef.current;
      if (recorder && recorder.state === "recording") recorder.stop();
      cleanupStream();
    };
  }, [cleanupStream, clearTimer]);

  return {
    state,
    supported,
    recording: state === "recording",
    transcribing: state === "transcribing",
    toggle,
    stop,
  };
}

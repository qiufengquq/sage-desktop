import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  Bot,
  Check,
  ChevronsUpDown,
  Eraser,
  Loader2,
  Mic,
  Send,
  Square,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { AiStatus, AiStreamFinished } from "@/types/ai";
import type { ExerciseKind, PracticeDraft, TrainingTrack, TtsStatus } from "@/types";
import {
  aiService,
  dashboardService,
  dataSource,
  engineService,
  knowledgeService,
  practiceService,
  ttsService,
} from "@/services/api";
import { useUiStore } from "@/app/store/ui-store";
import { speakText, stopSpeech } from "@/lib/tts/speaker";
import { DEFAULT_KNOWLEDGE_FILTER } from "@/types/knowledge";
import { composeChatSystem } from "@/lib/ai/persona";
import { pickMethod } from "@/lib/ai/method-picker";
import { buildLearnerProfile } from "@/lib/ai/learner-profile";
import { LearnerInsightCard } from "./components/learner-insight";
import { useQuery } from "@/hooks/use-query";
import { useVoiceInput, useVoiceLevel, appendVoiceText } from "@/hooks/use-voice-input";
import { PracticeDraftPanel } from "@/components/common/practice-draft-panel";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * 不可谈判的基础规则：模型只能用"知识库范围"里的条目和既有题型。
 * 人设与学习模型只能在此基础上调整语气与安排，不能覆盖它。
 */
const BASE_RULES = [
  "你是 SAGE 的 AI 练习助手。",
  "只能使用“知识库范围”里列出的条目与既有题型（选择、填空、拼写、听写、翻译、排序、纠错、改写、跟读、情景对话）来组织练习或讲解；",
  "不得引入列表之外的知识点，不得编造单词、例句或答案。",
  "复习只使用已到期的条目；学习时新词控制在约 30%。",
  "如果用户要求的知识不在列表里，直接说明不在当前知识库范围内，并建议先到知识库补充。",
].join("");

const QUICK_PROMPTS = ["生成今天的练习", "复习今天到期的内容", "用约 30% 新词安排学习"];

/** 录音中的波形：随麦克风电平起伏，替代静态麦克风图标。
 *  自己订阅电平，避免录音时整个对话页跟着重渲染。 */
function VoiceWave() {
  const level = useVoiceLevel();
  const weights = [0.55, 1, 0.75, 0.95, 0.6];
  return (
    <span className="flex h-4 w-4 items-center justify-center gap-[2px]" aria-hidden>
      {weights.map((weight, index) => (
        <span
          key={index}
          className="h-full w-[2px] rounded-full bg-current transition-transform duration-150 ease-out"
          style={{
            transform: `scaleY(${Math.max(0.18, Math.min(1, level * weight * 1.3))})`,
            opacity: 0.5 + level * 0.5,
          }}
        />
      ))}
    </span>
  );
}

/** 把草案压缩成可放进 system/user 消息的知识库范围 */
function knowledgeContext(draft: PracticeDraft | null): string {
  if (!draft || draft.sections.length === 0) return "";
  return draft.sections
    .map((section) => {
      const items = section.items
        .map(
          (item) =>
            `- ${item.label}${item.secondary ? `：${item.secondary}` : ""}（${item.reason}）`,
        )
        .join("\n");
      return `【${section.title}】入口：${section.entry === "review" ? "复习" : "训练"}\n${items}`;
    })
    .join("\n\n");
}

/* ---------------------------------- 消息 ---------------------------------- */

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  status: "streaming" | "done" | "cancelled" | "error";
  error?: string;
  /** 本次回答采用的学习方法（AI 按场景自动选择，用户无需配置） */
  methodName?: string;
  methodReason?: string;
}

let messageSeq = 0;
function nextId() {
  messageSeq += 1;
  return `msg_${messageSeq}`;
}

/** 对话历史预算：超出时只带最近一段，避免 prompt 随会话无限增长 */
const HISTORY_MAX_CHARS = 4_000;
const HISTORY_MAX_MESSAGES = 12;

/**
 * 把已有对话压成 prompt 里的一段文本：
 * 从最新一条往前累计，条数或字符数到上限就停，并标明"已省略"。
 */
function recentTranscript(history: ChatMessage[]): string {
  const lines: string[] = [];
  let chars = 0;
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const item = history[index];
    const line = `${item.role === "user" ? "用户" : "助手"}：${item.content}`;
    if (lines.length >= HISTORY_MAX_MESSAGES || chars + line.length > HISTORY_MAX_CHARS) break;
    lines.unshift(line);
    chars += line.length;
  }
  const omitted = lines.length < history.length;
  return `${omitted ? "（更早的对话已省略）\n" : ""}${lines.join("\n")}`;
}

/**
 * AI 对话主体（一级导航 `/chat` 页面）。
 *
 * 整页铺满主内容区：不套外框，消息区居中留白；
 * 输入、语音转文字与模型切换统一收在底部一行。
 */
export function ChatPanel() {
  const navigate = useNavigate();

  const [status, setStatus] = useState<AiStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [model, setModel] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [draft, setDraft] = useState<PracticeDraft | null>(null);

  const requestRef = useRef<string | null>(null);
  const assistantIdRef = useRef<string | null>(null);
  /** 还在等 startStream 返回时就点了"停止"：拿到 requestId 后立即取消 */
  const stopPendingRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    void practiceService.getPracticeDraft().then((response) => {
      if (!cancelled && response.ok) setDraft(response.data);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const goTraining = useCallback(
    (kind: ExerciseKind, track: TrainingTrack) => {
      navigate(
        `/training?start=1&kind=${encodeURIComponent(kind)}&track=${encodeURIComponent(track)}`,
      );
    },
    [navigate],
  );

  const goReview = useCallback(() => {
    navigate("/review");
  }, [navigate]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void aiService.getStatus().then((response) => {
      if (cancelled) return;
      setLoading(false);
      if (!response.ok) {
        setStatus(null);
        return;
      }
      const next = response.data;
      setStatus(next);
      const first = next.providers.find((item) => item.enabled) ?? next.providers[0] ?? null;
      setProviderId((prev) =>
        prev && next.providers.some((item) => item.id === prev) ? prev : (first?.id ?? null),
      );
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const engineQuery = useQuery((options) => engineService.getSnapshot(options), []);
  const engine = engineQuery.data;

  // 朗读：本地双模型状态 + 设备级偏好；本地不可用时 speaker 自动回退系统语音
  const ttsQuery = useQuery<TtsStatus>((options) => ttsService.getStatus(options), []);
  const ttsSettings = useUiStore((state) => state.tts);
  const setTts = useUiStore((state) => state.setTts);
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  /** 已自动朗读过的消息，避免语速/音色变化时重读 */
  const spokenRef = useRef<Set<string>>(new Set());
  /** 当前启用的三项：参与 system prompt 组装，也用于顶部标识 */
  const activePersona =
    engine?.personas.find((item) => item.id === engine.selection.personaId) ?? null;
  const activeModel = engine?.models.find((item) => item.id === engine.selection.modelId) ?? null;
  const activeMethod = engine?.methods.find((item) => item.id === engine.selection.methodId) ?? null;

  // 学情分析：首页快照 + 知识库摘要，全部由现有数据现算，不新增存储
  const dashboardQuery = useQuery((options) => dashboardService.getDashboard(options), []);
  const knowledgeQuery = useQuery(
    (options) => knowledgeService.getKnowledgeList(DEFAULT_KNOWLEDGE_FILTER, options),
    [],
  );
  const learner = useMemo(
    () =>
      dashboardQuery.data && knowledgeQuery.data
        ? buildLearnerProfile({
            dashboard: dashboardQuery.data,
            knowledge: knowledgeQuery.data,
            model: activeModel,
          })
        : null,
    [dashboardQuery.data, knowledgeQuery.data, activeModel],
  );

  const providers = status?.providers ?? [];
  const provider = providers.find((item) => item.id === providerId) ?? null;

  // 切换服务商后，模型落到该服务商的默认模型
  useEffect(() => {
    if (!provider) return;
    setModel((prev) =>
      prev && provider.models.includes(prev)
        ? prev
        : (provider.defaultModel ?? provider.models[0] ?? null),
    );
  }, [provider]);

  const appendDelta = useCallback((text: string) => {
    setMessages((prev) =>
      prev.map((item) =>
        item.id === assistantIdRef.current ? { ...item, content: item.content + text } : item,
      ),
    );
  }, []);

  const finishAssistant = useCallback((payload: AiStreamFinished) => {
    // 只接受当前请求的终态：requestRef 为空表示 startStream 还没返回，
    // 此时事件只可能属于当前这次请求。迟到的旧流终态直接丢弃。
    if (requestRef.current && payload.requestId !== requestRef.current) return;
    const id = assistantIdRef.current;
    assistantIdRef.current = null;
    requestRef.current = null;
    stopPendingRef.current = false;
    setStreaming(false);
    if (!id) return;
    setMessages((prev) =>
      prev.map((item) =>
        item.id === id
          ? {
              ...item,
              content: payload.text || item.content || (payload.error ? "请求失败" : "没有返回内容"),
              reasoning: payload.reasoning || item.reasoning,
              status: payload.error ? "error" : payload.interrupted ? "cancelled" : "done",
              error: payload.error?.message,
            }
          : item,
      ),
    );
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void aiService
      .subscribe({
        onEvent: (event) => {
          const delta = aiService.textDeltaOf(event);
          if (delta) appendDelta(delta);
        },
        onFinished: finishAssistant,
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [appendDelta, finishAssistant]);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [messages]);

  // 把当前练习草案的实体交给语音纠错，作为"当前界面"的上下文
  const contextEntityIds = useMemo(
    () =>
      draft
        ? draft.sections.flatMap((section) => section.items.map((item) => item.entityId))
        : [],
    [draft],
  );

  // 语音输入只替换本次说出的内容：开始前先记住输入框已有文字
  const voiceBaseRef = useRef("");
  /** 上一次已定稿的文本，用来算出这次新增的句子 */
  const lastPartialRef = useRef("");
  /** 本次语音里用户是否手动改过输入框（删除/输入） */
  const editedRef = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  /** 内容超过四行、进入框内滚动状态 */
  const cappedRef = useRef(false);
  const settleTimerRef = useRef<number | null>(null);
  /** 刚定稿的增量：短暂高亮，让"浅色草稿变实色"不那么生硬 */
  const [freshSuffix, setFreshSuffix] = useState("");
  const [freshSettled, setFreshSettled] = useState(true);
  /** 输入框是否已超过一行（决定圆角形态） */
  const [multiline, setMultiline] = useState(false);

  const voice = useVoiceInput({
    onSessionStart: () => {
      voiceBaseRef.current = input;
      lastPartialRef.current = "";
      editedRef.current = false;
      setFreshSuffix("");
      setFreshSettled(true);
    },
    onPartial: (text) => {
      // 只把"新增的句子"接到当前输入框后面。
      // 不按 base + 累计文本重算，否则用户中途删掉的字符会被再次写回来。
      const previous = lastPartialRef.current;
      lastPartialRef.current = text;
      if (text.length <= previous.length || !text.startsWith(previous)) return;
      const added = text.slice(previous.length);
      if (!added.trim()) return;

      setInput((current) => appendVoiceText(current, added));
      setFreshSuffix(added);
      setFreshSettled(false);
      if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = window.setTimeout(() => setFreshSettled(true), 40);
    },
    onText: (text) => {
      setFreshSuffix("");
      setFreshSettled(true);
      // 用户动过输入框时以用户内容为准：终稿只做纠错，不该把删掉的字符补回来
      if (editedRef.current) return;
      setInput(appendVoiceText(voiceBaseRef.current, text));
    },
    contextEntityIds,
    page: "/chat",
    disabled: streaming,
  });

  // 已复核的文字在输入框里正常显示，未复核的草稿以浅色跟在后面
  const voiceActive = voice.recording || voice.transcribing;
  const voiceDraft = voiceActive ? voice.liveText : "";
  const hasFresh = voiceActive && freshSuffix.length > 0 && input.endsWith(freshSuffix);

  // 输入框内容变化时按行数增高，最多四行，超过后框内滚动
  useEffect(() => {
    const node = inputRef.current;
    if (!node) return;
    node.style.height = "auto";
    const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight) || 20;
    const maxHeight = lineHeight * 4;
    // 未定稿的浅色草稿实际显示在覆盖层里，不算输入框的内容；
    // 这里取两者中更高的内容高度，让草稿换行时输入框提前撑开，而不是被压到框外。
    const mirrorHeight = mirrorRef.current?.scrollHeight ?? 0;
    const contentHeight = Math.max(node.scrollHeight, mirrorHeight);
    const height = Math.min(contentHeight, maxHeight);
    node.style.height = `${height}px`;
    node.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
    cappedRef.current = contentHeight > maxHeight;
    setMultiline(contentHeight > lineHeight + 1);
    if (cappedRef.current) {
      // 超过四行时始终展示最新的一句：草稿比输入框内容更长，单独滚到底
      node.scrollTop = node.scrollHeight;
      if (mirrorRef.current) mirrorRef.current.scrollTop = mirrorRef.current.scrollHeight;
    }
  }, [input, voiceDraft, freshSuffix]);

  // 草稿覆盖层与输入框同排版：滚动位置保持一致，避免文字错位
  useEffect(() => {
    const node = inputRef.current;
    const mirror = mirrorRef.current;
    if (!node || !mirror) return;
    mirror.scrollLeft = node.scrollLeft;
    mirror.scrollTop = cappedRef.current ? mirror.scrollHeight : node.scrollTop;
  }, [input, voiceDraft, freshSuffix]);

  useEffect(() => {
    return () => {
      if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
    };
  }, []);

  const send = async () => {
    const text = input.trim();
    if (!text || streaming || !providerId) return;

    // 新一轮生成先停掉上一段朗读，避免两条回复叠着读
    stopSpeech();
    setSpeakingId(null);

    const history = messages.filter(
      (item) => item.role === "user" || item.status === "done" || item.status === "cancelled",
    );
    const transcript = recentTranscript(history);
    const context = knowledgeContext(draft);
    const prompt = [
      context ? `知识库范围（只能使用这些条目）：\n${context}` : "知识库范围：当前为空。",
      transcript ? `对话记录：\n${transcript}` : "",
      `用户：${text}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    // 学习方法不再由设置页切换：按这句话的场景临时挑一个，
    // 没有匹配时回退到上次选择/当前节奏偏好的方法。
    const picked = pickMethod({
      text,
      model: activeModel,
      candidates: engine?.methods ?? [],
      fallbackId: engine?.selection.methodId ?? null,
    });

    // 人设与学习模型只调整语气和安排，不改变知识边界；
    // 学习者画像让回答能结合当前状态与性格，但不逐条复述数据。
    const system = composeChatSystem({
      baseRules: BASE_RULES,
      persona: activePersona,
      model: activeModel,
      method: picked?.method ?? activeMethod,
      learner: learner?.summary ?? null,
    });

    const assistantId = nextId();
    assistantIdRef.current = assistantId;
    requestRef.current = null;
    stopPendingRef.current = false;
    setMessages((prev) => [
      ...prev,
      { id: nextId(), role: "user", content: text, status: "done" },
      {
        id: assistantId,
        role: "assistant",
        content: "",
        status: "streaming",
        methodName: picked?.method.name,
        methodReason: picked?.reason,
      },
    ]);
    setInput("");
    setStreaming(true);

    const response = await aiService.startStream({
      prompt,
      providerId,
      model: model ?? undefined,
      system,
    });

    if (!response.ok) {
      assistantIdRef.current = null;
      setStreaming(false);
      stopPendingRef.current = false;
      setMessages((prev) =>
        prev.map((item) =>
          item.id === assistantId
            ? {
                ...item,
                content: response.error.detail ?? response.error.message,
                status: "error",
              }
            : item,
        ),
      );
      return;
    }
    requestRef.current = response.data.requestId;
    // 请求返回前用户就点了停止：现在才拿得到 requestId，补发取消
    if (stopPendingRef.current) {
      stopPendingRef.current = false;
      await aiService.cancelStream(response.data.requestId);
    }
  };

  const stop = async () => {
    stopSpeech();
    setSpeakingId(null);

    if (requestRef.current) {
      await aiService.cancelStream(requestRef.current);
      return;
    }
    // startStream 还没返回：记下意图，等 requestId 到手再取消
    if (streaming) stopPendingRef.current = true;
  };

  /** 朗读单条回复；再次点同一条会停止 */
  const speakMessage = useCallback(
    (message: ChatMessage) => {
      if (!message.content.trim()) return;
      stopSpeech();
      setSpeakingId(message.id);
      void speakText({
        text: message.content,
        settings: ttsSettings,
        status: ttsQuery.data ?? null,
      }).finally(() => {
        setSpeakingId((prev) => (prev === message.id ? null : prev));
      });
    },
    [ttsSettings, ttsQuery.data],
  );

  const toggleSpeak = (message: ChatMessage) => {
    if (speakingId === message.id) {
      stopSpeech();
      setSpeakingId(null);
      return;
    }
    speakMessage(message);
  };

  // 自动朗读：扫描所有"已完成且未读"的回复，避免用户紧接着发下一条时漏读
  useEffect(() => {
    if (!ttsSettings.autoSpeak) return;

    const pending = messages.filter(
      (message) =>
        message.role === "assistant" &&
        message.status === "done" &&
        message.content.trim().length > 0 &&
        !spokenRef.current.has(message.id),
    );
    if (pending.length === 0) return;

    // 只读最新一条；更早的标记为已读，避免排队回读造成打断
    const target = pending[pending.length - 1];
    for (const message of pending) spokenRef.current.add(message.id);
    speakMessage(target);
  }, [messages, ttsSettings.autoSpeak, speakMessage]);

  const hasProviders = providers.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper">
      {/* 顶部：只有标题与会话操作，不再放模型选择 */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 px-6">
        <div className="flex min-w-0 items-center gap-2">
          <Bot className="size-4 shrink-0 text-brand" />
          <h1 className="text-[15px] font-medium text-ink">AI 对话</h1>
          <Badge variant="brand">知识库内练习</Badge>
          {activePersona && (
            <span className="hidden items-center gap-1 text-2xs text-ink-muted sm:flex">
              人设
              <span className="text-ink-soft">{activePersona.name}</span>
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {streaming && (
            <Button size="sm" variant="ghost" onClick={() => void stop()}>
              <Square />
              停止
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              stopSpeech();
              setSpeakingId(null);
              setMessages([]);
              spokenRef.current.clear();
            }}
            disabled={messages.length === 0 || streaming}
            className="text-ink-muted"
          >
            <Eraser />
            清空
          </Button>
        </div>
      </header>

      {/* 消息区：铺满整页，内容居中 */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[780px] px-6 py-6">
          {draft && (
            <div className="mb-6">
              <PracticeDraftPanel
                draft={draft}
                compact
                disabled={streaming}
                onStartTraining={goTraining}
                onReview={goReview}
              />
            </div>
          )}

          {learner && (
            <div className="mb-6">
              <LearnerInsightCard
                profile={learner}
                onOpenKnowledge={(id) => navigate(`/knowledge?id=${encodeURIComponent(id)}`)}
              />
            </div>
          )}

          {loading && <p className="text-2xs text-ink-muted">正在读取 AI 配置…</p>}

          {!loading && !hasProviders && (
            <div className="mx-auto max-w-md py-10 text-center">
              <p className="text-[13px] text-ink">还没有可用的 AI 服务商</p>
              <p className="mt-1 text-2xs leading-relaxed text-ink-muted">
                {dataSource === "mock"
                  ? "当前为本地模拟模式，AI 对话只在桌面端（Tauri）可用；上方草案仍可直接开始。"
                  : "先到设置里选一个服务商并填入密钥，再回来对话；上方草案仍可直接开始。"}
              </p>
              <Button asChild variant="outline" size="sm" className="mt-3">
                <Link to="/settings">去设置 AI 服务商</Link>
              </Button>
            </div>
          )}

          {messages.length === 0 && hasProviders && (
            <div>
              <p className="text-2xs leading-relaxed text-ink-muted">
                对话只围绕知识库里已有的条目与题型展开；上方草案可以直接开始，不依赖模型。
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {QUICK_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => setInput(prompt)}
                    className="rounded-full border border-line px-2.5 py-1 text-2xs text-ink-muted transition-colors hover:border-brand/40 hover:text-brand"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-3">
            {messages.map((message) => (
              <div
                key={message.id}
                className={cn(
                  "flex gap-2",
                  message.role === "user" ? "justify-end" : "justify-start",
                )}
              >
                {message.role === "assistant" && (
                  <Bot className="mt-1 size-3.5 shrink-0 text-brand" />
                )}
                <div
                  className={cn(
                    "flex min-w-0 max-w-[85%] flex-col gap-1",
                    message.role === "user" ? "items-end" : "items-start",
                  )}
                >
                  <div
                    className={cn(
                      "rounded-lg px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap",
                      message.role === "user"
                        ? "bg-brand-tint text-ink"
                        : "bg-sunken/60 text-ink-soft",
                    )}
                  >
                  {message.methodName && (
                    <span className="mb-1 block text-[10px] leading-relaxed text-ink-muted">
                      本次方法：{message.methodName}
                      {message.methodReason ? ` · ${message.methodReason}` : ""}
                    </span>
                  )}
                  {message.content || (message.status === "streaming" ? "正在生成…" : "")}
                  {message.status === "streaming" && message.content && (
                    <Loader2 className="ml-1 inline size-3 animate-spin text-ink-muted" />
                  )}
                  {message.status === "error" && message.error && (
                    <p className="mt-1 text-2xs text-danger">{message.error}</p>
                  )}
                  {message.status === "cancelled" && (
                    <p className="mt-1 text-2xs text-ink-muted">已停止生成</p>
                  )}
                  </div>

                  {message.role === "assistant" && message.status === "done" && message.content && (
                    <button
                      type="button"
                      onClick={() => toggleSpeak(message)}
                      className="flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] text-ink-muted transition-colors hover:text-brand"
                      aria-label={speakingId === message.id ? "停止朗读这条回复" : "朗读这条回复"}
                    >
                      {speakingId === message.id ? (
                        <Square className="size-2.5" />
                      ) : (
                        <Volume2 className="size-2.5" />
                      )}
                      {speakingId === message.id ? "停止" : "朗读"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 底部：输入（自动增高，最多四行） + 模型选择 + 语音 + 发送 */}
      <div className="shrink-0 px-6 pt-2 pb-6">
        <div className="mx-auto w-full max-w-[780px]">
          <div
            className={cn(
              "flex items-center gap-1.5 border bg-surface py-1.5 pr-1.5 pl-4 transition-colors",
              multiline ? "rounded-2xl" : "rounded-full",
              voice.recording
                ? "border-brand/60 ring-1 ring-brand/15"
                : "border-line focus-within:border-brand/50",
            )}
          >
            <div className="relative min-w-0 flex-1">
              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                onChange={(event) => {
                  setInput(event.target.value);
                  // 语音进行中的手动修改以用户为准，终稿不再覆盖
                  if (voice.state !== "idle") editedRef.current = true;
                }}
                onScroll={(event) => {
                  const mirror = mirrorRef.current;
                  if (!mirror) return;
                  mirror.scrollLeft = event.currentTarget.scrollLeft;
                  mirror.scrollTop = cappedRef.current
                    ? mirror.scrollHeight
                    : event.currentTarget.scrollTop;
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
                disabled={!providerId}
                placeholder={
                  voiceDraft
                    ? ""
                    : voice.transcribing
                      ? "正在按上下文整理本次语音…"
                      : voice.recording
                        ? "正在聆听，说完一句会自动写入…"
                        : providerId
                          ? "问点什么，或按麦克风说出你想练习的内容"
                          : "先配置一个 AI 服务商（上方草案仍可直接开始）"
                }
                aria-label="对话输入"
                className={cn(
                  "w-full resize-none bg-transparent p-0 text-[13.5px] leading-[20px] outline-none transition-colors placeholder:text-ink-muted/70 disabled:opacity-60",
                  voiceActive ? "text-transparent caret-ink" : "text-ink",
                )}
              />
              {voiceActive && (
                // 已复核与未复核的文字用深浅区分：前者正常色，后者浅色；
                // 刚定稿的增量短暂高亮，再平滑过渡成正常颜色
                <div
                  ref={mirrorRef}
                  aria-hidden
                  className="pointer-events-none absolute inset-0 overflow-hidden text-[13.5px] leading-[20px] break-words whitespace-pre-wrap"
                >
                  {hasFresh ? (
                    <>
                      <span className="text-ink">
                        {input.slice(0, input.length - freshSuffix.length)}
                      </span>
                      <span
                        className={cn(
                          "rounded-[3px] transition-[color,background-color] duration-700 ease-out",
                          freshSettled ? "bg-transparent text-ink" : "bg-brand/15 text-brand",
                        )}
                      >
                        {freshSuffix}
                      </span>
                    </>
                  ) : (
                    <span className="text-ink">{input}</span>
                  )}
                  {voiceDraft && <span className="text-ink-muted">{voiceDraft}</span>}
                </div>
              )}
            </div>

            {/* 当前模型：显示在输入框内，点击后向上展开可选模型列表 */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={!hasProviders}
                  aria-label="选择模型"
                  title={model ?? "选择模型"}
                  className={cn(
                    "flex min-w-0 max-w-[140px] shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] transition-colors",
                    hasProviders
                      ? "text-ink-muted hover:bg-sunken hover:text-ink"
                      : "text-ink-muted/50",
                  )}
                >
                  <span className="truncate font-mono">
                    {hasProviders ? (model ?? "选择模型") : "未配置模型"}
                  </span>
                  <ChevronsUpDown className="size-3 shrink-0" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                align="end"
                className="max-h-72 w-64 overflow-y-auto"
              >
                {providers.map((item) => (
                  <Fragment key={item.id}>
                    {providers.length > 1 && (
                      <DropdownMenuLabel>{item.displayName}</DropdownMenuLabel>
                    )}
                    {item.models.length === 0 ? (
                      <DropdownMenuItem disabled className="text-2xs">
                        没有可用模型
                      </DropdownMenuItem>
                    ) : (
                      item.models.map((name) => (
                        <DropdownMenuItem
                          key={`${item.id}:${name}`}
                          disabled={!item.enabled}
                          onSelect={() => {
                            setProviderId(item.id);
                            setModel(name);
                          }}
                          className="text-[12px]"
                        >
                          <span className="min-w-0 flex-1 truncate font-mono">{name}</span>
                          {item.id === providerId && name === model && (
                            <Check className="size-3.5 text-brand" />
                          )}
                        </DropdownMenuItem>
                      ))
                    )}
                  </Fragment>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* 语音输出开关：与麦克风（语音输入）并列 */}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => {
                const next = !ttsSettings.autoSpeak;
                setTts({ autoSpeak: next });
                if (!next) {
                  stopSpeech();
                  setSpeakingId(null);
                }
              }}
              aria-label={ttsSettings.autoSpeak ? "关闭 AI 回复朗读" : "开启 AI 回复朗读"}
              aria-pressed={ttsSettings.autoSpeak}
              title={ttsSettings.autoSpeak ? "朗读 AI 回复：开" : "朗读 AI 回复：关"}
              className={cn(
                "rounded-full",
                ttsSettings.autoSpeak ? "text-brand" : "text-ink-muted hover:text-brand",
              )}
            >
              {ttsSettings.autoSpeak ? <Volume2 /> : <VolumeX />}
            </Button>

            <Button
              variant="ghost"
              size="icon-sm"
              onClick={voice.toggle}
              disabled={
                !providerId ||
                streaming ||
                voice.transcribing ||
                voice.state === "requesting"
              }
              aria-label={voice.recording ? "停止语音输入" : "语音转文字"}
              aria-pressed={voice.recording}
              title={
                voice.recording
                  ? "停止语音输入"
                  : voice.supported
                    ? "语音输入（边说边写，结束自动纠错）"
                    : "当前环境不支持语音输入"
              }
              className={cn(
                "rounded-full",
                voice.recording ? "text-brand" : "text-ink-muted hover:text-brand",
              )}
            >
              {voice.transcribing ? (
                <Loader2 className="animate-spin" />
              ) : voice.recording ? (
                <VoiceWave />
              ) : (
                <Mic />
              )}
            </Button>

            <Button
              size="icon-sm"
              onClick={() => void send()}
              disabled={!input.trim() || streaming || !providerId}
              aria-label="发送"
              className="rounded-full"
            >
              <Send />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

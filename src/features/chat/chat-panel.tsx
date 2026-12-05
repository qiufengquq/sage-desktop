import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { Bot, Check, ChevronsUpDown, Eraser, Loader2, Mic, Send, Square } from "lucide-react";
import type { AiStatus, AiStreamFinished } from "@/types/ai";
import type { ExerciseKind, PracticeDraft, TrainingTrack } from "@/types";
import { aiService, dataSource, practiceService } from "@/services/api";
import { useVoiceInput } from "@/hooks/use-voice-input";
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
 * 练习的硬边界：模型只能用下面"知识库范围"里的条目和既有题型。
 * 不在列表里的内容一律说明"不在当前知识库"，不允许编造。
 */
const SYSTEM_PROMPT = [
  "你是 SAGE 的 AI 练习助手。",
  "只能使用“知识库范围”里列出的条目与既有题型（选择、填空、拼写、听写、翻译、排序、纠错、改写、跟读、情景对话）来组织练习或讲解；",
  "不得引入列表之外的知识点，不得编造单词、例句或答案。",
  "复习只使用已到期的条目；学习时新词控制在约 30%。",
  "如果用户要求的知识不在列表里，直接说明不在当前知识库范围内，并建议先到知识库补充。",
].join("");

const QUICK_PROMPTS = ["生成今天的练习", "复习今天到期的内容", "用约 30% 新词安排学习"];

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
}

let messageSeq = 0;
function nextId() {
  messageSeq += 1;
  return `msg_${messageSeq}`;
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
    const id = assistantIdRef.current;
    assistantIdRef.current = null;
    requestRef.current = null;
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

  const voice = useVoiceInput({
    onText: (text) => setInput(text),
    contextEntityIds,
    providerId,
    model,
    page: "/chat",
    disabled: !providerId || streaming,
  });

  const send = async () => {
    const text = input.trim();
    if (!text || streaming || !providerId) return;

    const history = messages.filter(
      (item) => item.role === "user" || item.status === "done" || item.status === "cancelled",
    );
    const transcript = history
      .map((item) => `${item.role === "user" ? "用户" : "助手"}：${item.content}`)
      .join("\n");
    const context = knowledgeContext(draft);
    const prompt = [
      context ? `知识库范围（只能使用这些条目）：\n${context}` : "知识库范围：当前为空。",
      transcript ? `对话记录：\n${transcript}` : "",
      `用户：${text}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const assistantId = nextId();
    assistantIdRef.current = assistantId;
    setMessages((prev) => [
      ...prev,
      { id: nextId(), role: "user", content: text, status: "done" },
      { id: assistantId, role: "assistant", content: "", status: "streaming" },
    ]);
    setInput("");
    setStreaming(true);

    const response = await aiService.startStream({
      prompt,
      providerId,
      model: model ?? undefined,
      system: SYSTEM_PROMPT,
    });

    if (!response.ok) {
      assistantIdRef.current = null;
      setStreaming(false);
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
  };

  const stop = async () => {
    if (requestRef.current) await aiService.cancelStream(requestRef.current);
  };

  const hasProviders = providers.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper">
      {/* 顶部：只有标题与会话操作，不再放模型选择 */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 px-6">
        <div className="flex min-w-0 items-center gap-2">
          <Bot className="size-4 shrink-0 text-brand" />
          <h1 className="text-[15px] font-medium text-ink">AI 对话</h1>
          <Badge variant="brand">知识库内练习</Badge>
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
            onClick={() => setMessages([])}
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
                    "max-w-[85%] rounded-lg px-3.5 py-2 text-[13px] leading-relaxed whitespace-pre-wrap",
                    message.role === "user"
                      ? "bg-brand-tint text-ink"
                      : "bg-sunken/60 text-ink-soft",
                  )}
                >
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
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 底部：单行输入 + 模型选择 + 语音 + 发送 */}
      <div className="shrink-0 px-6 pt-2 pb-6">
        <div className="mx-auto w-full max-w-[780px]">
          <div
            className={cn(
              "flex items-center gap-1.5 rounded-full border bg-surface py-1.5 pr-1.5 pl-4 transition-colors",
              voice.recording
                ? "border-brand/60 ring-1 ring-brand/15"
                : "border-line focus-within:border-brand/50",
            )}
          >
            <input
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              disabled={!providerId}
              placeholder={
                voice.transcribing
                  ? "正在识别语音并对齐知识库…"
                  : providerId
                    ? "问点什么，或按麦克风说出你想练习的内容"
                    : "先配置一个 AI 服务商（上方草案仍可直接开始）"
              }
              aria-label="对话输入"
              className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-ink-muted/70 disabled:opacity-60"
            />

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
                    ? "语音转文字（本地词库自动纠错）"
                    : "当前环境不支持语音输入"
              }
              className={cn(
                "rounded-full",
                voice.recording ? "text-brand" : "text-ink-muted hover:text-brand",
              )}
            >
              {voice.transcribing ? (
                <Loader2 className="animate-spin" />
              ) : (
                <Mic className={cn(voice.recording && "animate-pulse")} />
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

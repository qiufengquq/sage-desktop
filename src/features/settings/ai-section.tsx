import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  Check,
  ChevronDown,
  Loader2,
  PlugZap,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import type { AiProviderView, AiStatus } from "@/types/ai";
import { aiService, dataSource } from "@/services/api";
import {
  AI_PROVIDER_CATALOG,
  AI_PROVIDER_GROUPS,
  detectProtocol,
  filterProviderCatalog,
  findProviderPreset,
  type AiProviderPreset,
} from "@/lib/ai/catalog";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { LoadingState } from "@/components/common/states";
import { AiImportDialog } from "./ai-import-dialog";

const STATUS_META: Record<string, { label: string; hint: string }> = {
  uninitialized: { label: "未初始化", hint: "尚未读取配置" },
  initializing: { label: "初始化中", hint: "正在加载 Provider" },
  ready: { label: "正常运行", hint: "配置已生效" },
  error: { label: "异常", hint: "初始化失败，可重新保存配置" },
  shutdown: { label: "已关闭", hint: "应用退出时置位" },
};

const PROTOCOL_LABEL: Record<string, string> = {
  "openai-compatible": "OpenAI 兼容",
  anthropic: "Anthropic",
};

/** 部分聚合服务商会返回几百个模型，保存前只保留前 60 个，避免配置与切换列表失控 */
const MODEL_LIMIT = 60;

const PROTOCOLS = [
  {
    value: "openai-compatible",
    label: "OpenAI 兼容",
    hint: "绝大多数服务商使用这个协议",
  },
  { value: "anthropic", label: "Anthropic", hint: "Claude 原生 Messages API" },
] as const;

interface Draft {
  id: string;
  displayName: string;
  protocol: string;
  baseUrl: string;
  defaultModel: string;
  models: string;
  apiKey: string;
  enabled: boolean;
}

const EMPTY_DRAFT: Draft = {
  id: "",
  displayName: "",
  protocol: "openai-compatible",
  baseUrl: "",
  defaultModel: "",
  models: "",
  apiKey: "",
  enabled: true,
};

export function AiSection() {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editing, setEditing] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [query, setQuery] = useState("");
  const [importOpen, setImportOpen] = useState(false);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [modelError, setModelError] = useState<string | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  /** 同一把密钥只自动拉取一次，避免反复请求 */
  const fetchedKeyRef = useRef("");

  const load = useCallback(async () => {
    const response = await aiService.getStatus();
    setLoading(false);
    if (response.ok) {
      setStatus(response.data);
      setError(null);
    } else {
      setStatus(null);
      setError(response.error.detail ?? response.error.message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => filterProviderCatalog(query), [query]);

  const modelOptions = draft.models
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  const preset = findProviderPreset(draft.id);
  const existing = status?.providers.find((provider) => provider.id === draft.id);

  /**
   * 向服务商拉取真实可用模型。
   * 已保存的 Provider 由 Rust 侧读密钥；新配置则临时使用页面里刚填的密钥。
   */
  const fetchModels = async ({ silent = false }: { silent?: boolean } = {}) => {
    if (fetchingModels) return;
    setFetchingModels(true);
    setModelError(null);

    try {
      const response = await aiService.listModels({
        providerId: existing?.id,
        baseUrl: draft.baseUrl.trim() || undefined,
        protocol: draft.protocol,
        apiKey: draft.apiKey.trim() || undefined,
      });

      if (!response.ok) {
        const detail = response.error.detail ?? response.error.message;
        setModelError(detail);
        if (!silent) toast.error("没有获取到模型列表", { description: detail });
        return;
      }

      const all = response.data;
      if (all.length === 0) {
        setModelError("服务商返回了空的模型列表");
        if (!silent) toast.error("服务商没有返回任何模型");
        return;
      }

      const list = all.slice(0, MODEL_LIMIT);
      setDraft((prev) => ({
        ...prev,
        models: list.join(", "),
        defaultModel: list.includes(prev.defaultModel) ? prev.defaultModel : (list[0] ?? ""),
      }));
      setModelQuery("");
      if (!silent) {
        toast.success(`已获取 ${all.length} 个模型`, {
          description:
            all.length > MODEL_LIMIT
              ? `列表较长，只保留前 ${MODEL_LIMIT} 个`
              : "点选一个作为默认模型",
        });
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : "请求没有完成";
      setModelError(detail);
      if (!silent) toast.error("没有获取到模型列表", { description: detail });
    } finally {
      setFetchingModels(false);
    }
  };

  const fillFromPreset = (target: AiProviderPreset) => {
    setDraft({
      ...EMPTY_DRAFT,
      id: target.id,
      displayName: target.label,
      protocol: target.protocol,
      baseUrl: target.baseUrl,
      defaultModel: target.models[0] ?? "",
      models: target.models.join(", "),
    });
    setAdvanced(Boolean(target.needsBaseUrl));
    setEditing(true);
    setModelQuery("");
    setModelError(null);
    fetchedKeyRef.current = "";
  };

  const selectPreset = (target: AiProviderPreset) => {
    const configured = status?.providers.find((provider) => provider.id === target.id);
    if (configured) {
      editProvider(configured);
      return;
    }
    fillFromPreset(target);
  };

  const editProvider = (provider: AiProviderView) => {
    setDraft({
      id: provider.id,
      displayName: provider.displayName,
      protocol: provider.protocol,
      baseUrl: provider.baseUrl,
      defaultModel: provider.defaultModel ?? "",
      models: provider.models.join(", "),
      // 密钥永不回传，留空表示不修改
      apiKey: "",
      enabled: provider.enabled,
    });
    setAdvanced(false);
    setEditing(true);
    setModelQuery("");
    setModelError(null);
  };

  const startCustom = () => {
    setDraft(EMPTY_DRAFT);
    setAdvanced(true);
    setEditing(true);
  };

  const updateBaseUrl = (value: string) =>
    setDraft((prev) => ({
      ...prev,
      baseUrl: value,
      // 改地址时重新识别协议，仍可在高级设置里手动覆盖
      protocol: detectProtocol(value, prev.apiKey),
    }));

  const saveProvider = async () => {
    if (!draft.id.trim()) {
      toast.error("请先选择一个服务商");
      return;
    }
    if (!draft.baseUrl.trim()) {
      toast.error("这个服务商需要先填写 Base URL", { description: "在「高级设置」里补充地址" });
      setAdvanced(true);
      return;
    }
    setSaving(true);

    try {
      // 用户这次填了新密钥：先拿真实模型列表，选中项不在列表里就落到第一个
      const apiKey = draft.apiKey.trim();
      let models = modelOptions;
      let defaultModel = draft.defaultModel.trim() || null;
      let fetchedCount = 0;

      if (apiKey) {
        const listResponse = await aiService.listModels({
          providerId: draft.id.trim(),
          baseUrl: draft.baseUrl.trim(),
          protocol: draft.protocol,
          apiKey,
        });
        if (listResponse.ok && listResponse.data.length > 0) {
          const list = listResponse.data.slice(0, MODEL_LIMIT);
          fetchedCount = listResponse.data.length;
          models = list;
          if (!defaultModel || !list.includes(defaultModel)) defaultModel = list[0] ?? defaultModel;
        }
      }

      const response = await aiService.upsertProvider({
        id: draft.id.trim(),
        displayName: draft.displayName.trim() || draft.id.trim(),
        protocol: draft.protocol,
        baseUrl: draft.baseUrl.trim(),
        defaultModel,
        models,
        enabled: draft.enabled,
        // 空字符串表示"不修改"，因此只在用户输入时才传
        apiKey: apiKey ? apiKey : undefined,
      });

      if (response.ok) {
        toast.success(`${draft.displayName || draft.id} 已保存`, {
          description:
            fetchedCount > 0
              ? `已同步 ${fetchedCount} 个可用模型，默认 ${defaultModel ?? "未设置"}`
              : undefined,
        });
        setDraft((prev) => ({
          ...prev,
          apiKey: "",
          models: models.join(", "),
          defaultModel: defaultModel ?? "",
        }));
        void load();
      } else {
        toast.error("AI 配置没有保存成功", { description: response.error.detail });
      }
    } catch (error) {
      // 保存按钮永远不能停在 loading 状态
      toast.error("AI 配置没有保存成功", {
        description: error instanceof Error ? error.message : "请求没有完成，请稍后重试",
      });
    } finally {
      setSaving(false);
    }
  };

  const deleteProvider = async (providerId: string) => {
    const response = await aiService.deleteProvider(providerId);
    if (response.ok) {
      toast.success("已删除该 Provider 与其密钥");
      if (draft.id === providerId) {
        setDraft(EMPTY_DRAFT);
        setEditing(false);
      }
      void load();
    } else {
      toast.error("删除失败", { description: response.error.detail });
    }
  };

  const testProvider = async (providerId?: string) => {
    setTesting(true);
    const response = await aiService.testProvider(providerId);
    setTesting(false);
    if (!response.ok) {
      toast.error("连接探测未完成", { description: response.error.detail });
      return;
    }
    const result = response.data;
    if (result.ok) {
      toast.success(`连接正常 · ${result.latencyMs} ms`, {
        description: `${result.providerId} / ${result.model}`,
      });
    } else {
      toast.error("连接失败", { description: result.message ?? "Provider 未返回内容" });
    }
  };

  return (
    <section id="ai" className="scroll-mt-4">
      <div className="mb-3 flex items-start gap-2.5">
        <Bot className="mt-0.5 size-4 shrink-0 text-ink-muted" />
        <div>
          <h2 className="type-section-title text-ink">AI 集成</h2>
          <p className="mt-0.5 text-2xs text-ink-muted">
            选服务商、填密钥即可。协议与地址自动识别，密钥只保存在本机后端，不会进入前端页面。
          </p>
        </div>
      </div>

      <div className="space-y-4">
        {/* 运行时状态 */}
        <div className="rounded-md border border-line bg-surface p-4">
          {loading ? (
            <LoadingState variant="text" />
          ) : status ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13.5px] font-medium text-ink">SAGE Intelligence</span>
                  <Badge variant="outline" className="font-mono">
                    v{status.version.intelligenceVersion}
                  </Badge>
                  <Badge variant="outline" className="font-mono">
                    {status.version.integrationMode}
                  </Badge>
                  <Badge variant="outline" className="font-mono">
                    {`Sage v${status.version.clientVersion}`}
                  </Badge>
                </div>
                <Badge variant="outline">
                  {STATUS_META[status.status]?.label ?? status.status}
                </Badge>
              </div>
              <Separator className="my-3" />
              <dl className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                <InfoItem label="框架提交" value={status.version.intelligenceCommit.slice(0, 7)} />
                <InfoItem label="集成协议" value={`v${status.version.protocolVersion}`} />
                <InfoItem label="构建平台" value={status.version.platform} />
                <InfoItem label="构建时间" value={status.version.buildTime} />
              </dl>
              <Separator className="my-3" />
              <dl className="grid gap-2 sm:grid-cols-3">
                <InfoItem label="当前默认 Provider" value={status.defaultProvider ?? "未配置"} />
                <InfoItem label="默认模型" value={status.defaultModel ?? "未配置"} />
                <InfoItem label="活跃请求" value={`${status.activeStreams}`} />
              </dl>
              {(status.lastError || status.startedAt) && (
                <>
                  <Separator className="my-3" />
                  <dl className="grid gap-2 sm:grid-cols-2">
                    <InfoItem label="最近启动" value={status.startedAt ?? "—"} />
                    <InfoItem label="最近错误" value={status.lastError ?? "无"} />
                  </dl>
                </>
              )}
            </>
          ) : (
            <p className="text-2xs leading-relaxed text-ink-muted">
              {dataSource === "mock"
                ? "当前为本地模拟模式，AI 能力需要桌面端 Rust 后端。切换到 Tauri 后端后这里会显示真实状态。"
                : `AI 服务不可用：${error ?? "未知原因"}`}
            </p>
          )}
        </div>

        {/* 已配置：点击卡片切换到该服务商 */}
        {status && (
          <div className="rounded-md border border-line bg-surface p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <span className="text-[13px] font-medium text-ink">已配置服务商</span>
                <p className="mt-0.5 text-2xs text-ink-muted">
                  点击卡片即可载入配置；对话时也可以随时切换
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void testProvider(status.defaultProvider ?? undefined)}
                  disabled={testing || status.providers.length === 0}
                >
                  {testing ? <Loader2 className="animate-spin" /> : <PlugZap />}
                  测试默认连接
                </Button>
                <Button size="sm" variant="outline" onClick={() => setImportOpen(true)}>
                  <Upload />
                  批量导入
                </Button>
              </div>
            </div>

            {status.providers.length === 0 ? (
              <p className="text-2xs text-ink-muted">
                还没有配置。在下方选一个服务商，填入密钥保存即可。
              </p>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {status.providers.map((provider) => {
                  const active = editing && draft.id === provider.id;
                  return (
                    <div
                      key={provider.id}
                      className={cn(
                        "flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 transition-colors",
                        active
                          ? "border-brand/50 bg-brand-tint"
                          : "border-line bg-sunken/40 hover:border-line-strong",
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => editProvider(provider)}
                        aria-pressed={active}
                        className="min-w-0 flex-1 text-left"
                      >
                        <span className="flex items-center gap-2">
                          <span className="truncate text-[13px] text-ink">
                            {provider.displayName}
                          </span>
                          <span className="font-mono text-2xs text-ink-muted">{provider.id}</span>
                          {status.defaultProvider === provider.id && (
                            <Badge variant="outline">默认</Badge>
                          )}
                          {!provider.enabled && <Badge variant="outline">已停用</Badge>}
                          <Check
                            className={cn(
                              "size-3.5 shrink-0",
                              active ? "text-brand" : "text-transparent",
                            )}
                          />
                        </span>
                        <span className="mt-0.5 block truncate text-2xs text-ink-muted">
                          {PROTOCOL_LABEL[provider.protocol] ?? provider.protocol} ·{" "}
                          {provider.defaultModel ?? "未设置默认模型"} ·{" "}
                          {provider.hasApiKey ? "已配置密钥" : "待填密钥"}
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void testProvider(provider.id)}
                          disabled={testing}
                        >
                          测试
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => void deleteProvider(provider.id)}
                          aria-label={`删除 ${provider.displayName}`}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 服务商目录：点击卡片切换，只填密钥 */}
        <div className="rounded-md border border-line bg-surface p-4">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <div>
              <span className="text-[13px] font-medium text-ink">选择服务商</span>
              <p className="mt-0.5 text-2xs text-ink-muted">
                共 {AI_PROVIDER_CATALOG.length} 家；点击卡片自动带出协议、地址与模型
              </p>
            </div>
            <span className="text-2xs text-ink-muted">找不到时选「自定义」</span>
          </div>

          <div className="relative mb-3">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索服务商，如 minimax、qwen、本地…"
              className="h-8 pl-8 text-[13px]"
              aria-label="搜索 AI 服务商"
            />
          </div>

          <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
            {AI_PROVIDER_GROUPS.map((group) => {
              const items = filtered.filter((item) => item.group === group);
              if (items.length === 0) return null;
              return (
                <div key={group}>
                  <div className="mb-1.5 text-2xs text-ink-muted">{group}</div>
                  <div className="grid gap-2 sm:grid-cols-3">
                    {items.map((item) => {
                      const selected = editing && draft.id === item.id;
                      const configured = status?.providers.some(
                        (provider) => provider.id === item.id,
                      );
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => selectPreset(item)}
                          aria-pressed={selected}
                          className={cn(
                            "flex flex-col rounded-md border p-2.5 text-left transition-colors",
                            selected
                              ? "border-brand/50 bg-brand-tint"
                              : "border-line hover:border-line-strong hover:bg-sunken/50",
                          )}
                        >
                          <span className="flex items-center gap-1.5">
                            <span className="min-w-0 flex-1 truncate text-[13px] text-ink">
                              {item.label}
                            </span>
                            {configured && (
                              <Badge variant="outline" className="shrink-0">
                                已配置
                              </Badge>
                            )}
                            <Check
                              className={cn(
                                "size-3.5 shrink-0",
                                selected ? "text-brand" : "text-transparent",
                              )}
                            />
                          </span>
                          <span className="mt-0.5 block truncate font-mono text-[10px] text-ink-muted">
                            {item.protocol}
                          </span>
                          <span className="mt-0.5 block truncate text-2xs text-ink-muted">
                            {item.models[0] ?? "需填模型"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
            {filtered.length === 0 && (
              <p className="py-6 text-center text-2xs text-ink-muted">
                没有匹配「{query}」的服务商，可以选「自定义」自己的兼容端点。
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={startCustom}
            aria-pressed={editing && !preset}
            className={cn(
              "mt-3 flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed px-3 py-2 text-2xs transition-colors",
              editing && !preset
                ? "border-brand/50 bg-brand-tint text-ink"
                : "border-line text-ink-muted hover:border-line-strong hover:text-ink-soft",
            )}
          >
            <Plus className="size-3.5" />
            自定义服务商（自己填兼容地址）
          </button>

          {/* 选中后的极简配置面板 */}
          {editing && (
            <>
              <Separator className="my-4" />
              <div className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-medium text-ink">
                        {draft.displayName || draft.id || "自定义服务商"}
                      </span>
                      {existing ? (
                        <Badge variant="outline">已保存</Badge>
                      ) : (
                        <Badge variant="outline">新配置</Badge>
                      )}
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[10px] text-ink-muted">
                      {draft.id || "未命名"} · {PROTOCOL_LABEL[draft.protocol] ?? draft.protocol} ·{" "}
                      {draft.baseUrl || "待填地址"}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setEditing(false);
                      setDraft(EMPTY_DRAFT);
                    }}
                  >
                    收起
                  </Button>
                </div>

                <div>
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                    <Label>API Key</Label>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void fetchModels()}
                      disabled={fetchingModels || (!draft.apiKey.trim() && !existing?.hasApiKey)}
                    >
                      {fetchingModels ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                      获取可用模型
                    </Button>
                  </div>
                  <Input
                    type="password"
                    value={draft.apiKey}
                    placeholder={
                      existing?.hasApiKey ? "已保存密钥，留空表示不修改" : (preset?.keyHint ?? "密钥")
                    }
                    onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
                    onBlur={() => {
                      // 填完密钥离开输入框时自动拉一次，失败只提示不打断
                      const key = draft.apiKey.trim();
                      if (key.length < 8 || fetchedKeyRef.current === key) return;
                      fetchedKeyRef.current = key;
                      void fetchModels({ silent: true });
                    }}
                  />
                  <p className="mt-1 text-2xs text-ink-muted">
                    协议已自动识别为 {PROTOCOL_LABEL[draft.protocol] ?? draft.protocol}；密钥写入本机应用数据目录，不会回传页面。
                  </p>
                  {modelError && <p className="mt-1 text-2xs text-danger">{modelError}</p>}
                </div>

                <div>
                  <div className="mb-1.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <Label>
                      使用模型
                      {modelOptions.length > 0 && (
                        <span className="ml-1.5 font-normal text-ink-muted">
                          {modelOptions.length} 个
                        </span>
                      )}
                    </Label>
                    <span className="text-2xs text-ink-muted">
                      选中的是默认模型，对话面板里可随时切换
                    </span>
                  </div>

                  {modelOptions.length > 8 && (
                    <div className="relative mb-2">
                      <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
                      <Input
                        value={modelQuery}
                        onChange={(event) => setModelQuery(event.target.value)}
                        placeholder="过滤模型…"
                        className="h-7 pl-8 text-2xs"
                        aria-label="过滤模型"
                      />
                    </div>
                  )}

                  {modelOptions.length > 0 ? (
                    <div
                      className={cn(
                        "grid gap-2 sm:grid-cols-3",
                        modelOptions.length > 8 && "max-h-44 overflow-y-auto pr-1",
                      )}
                      role="group"
                      aria-label="模型选择"
                    >
                      {modelOptions
                        .filter((model) =>
                          model.toLowerCase().includes(modelQuery.trim().toLowerCase()),
                        )
                        .map((model) => {
                          const selected = draft.defaultModel === model;
                          return (
                            <button
                              key={model}
                              type="button"
                              onClick={() => setDraft({ ...draft, defaultModel: model })}
                              aria-pressed={selected}
                              className={cn(
                                "flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-left transition-colors",
                                selected
                                  ? "border-brand/50 bg-brand-tint"
                                  : "border-line hover:border-line-strong hover:bg-sunken/50",
                              )}
                            >
                              <span className="min-w-0 flex-1 truncate font-mono text-2xs text-ink">
                                {model}
                              </span>
                              <Check
                                className={cn(
                                  "size-3.5 shrink-0",
                                  selected ? "text-brand" : "text-transparent",
                                )}
                              />
                            </button>
                          );
                        })}
                    </div>
                  ) : (
                    <Input
                      value={draft.defaultModel}
                      placeholder="deepseek-chat"
                      onChange={(event) =>
                        setDraft({ ...draft, defaultModel: event.target.value })
                      }
                    />
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setAdvanced((value) => !value)}
                  aria-expanded={advanced}
                  className="flex items-center gap-1 text-2xs text-ink-muted transition-colors hover:text-ink-soft"
                >
                  <ChevronDown
                    className={cn("size-3 transition-transform", advanced && "rotate-180")}
                  />
                  高级设置（地址、协议与模型列表）
                </button>

                {advanced && (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <Label className="mb-1.5 block">Provider ID</Label>
                      <Input
                        value={draft.id}
                        placeholder="deepseek"
                        onChange={(event) => setDraft({ ...draft, id: event.target.value })}
                        disabled={Boolean(preset)}
                      />
                    </div>
                    <div>
                      <Label className="mb-1.5 block">显示名称</Label>
                      <Input
                        value={draft.displayName}
                        placeholder="DeepSeek"
                        onChange={(event) =>
                          setDraft({ ...draft, displayName: event.target.value })
                        }
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <Label className="mb-1.5 block">Base URL</Label>
                      <Input
                        value={draft.baseUrl}
                        placeholder="https://api.deepseek.com"
                        onChange={(event) => updateBaseUrl(event.target.value)}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <Label className="mb-1.5 block">协议</Label>
                      <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="协议选择">
                        {PROTOCOLS.map((option) => {
                          const selected = draft.protocol === option.value;
                          return (
                            <button
                              key={option.value}
                              type="button"
                              onClick={() => setDraft({ ...draft, protocol: option.value })}
                              aria-pressed={selected}
                              className={cn(
                                "flex items-center gap-2 rounded-md border p-2.5 text-left transition-colors",
                                selected
                                  ? "border-brand/50 bg-brand-tint"
                                  : "border-line hover:border-line-strong hover:bg-sunken/50",
                              )}
                            >
                              <span className="min-w-0 flex-1">
                                <span className="block text-[13px] leading-tight text-ink">
                                  {option.label}
                                </span>
                                <span className="mt-0.5 block text-2xs leading-tight text-ink-muted">
                                  {option.hint}
                                </span>
                              </span>
                              <Check
                                className={cn(
                                  "size-3.5 shrink-0",
                                  selected ? "text-brand" : "text-transparent",
                                )}
                              />
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="sm:col-span-2">
                      <Label className="mb-1.5 block">可用模型（逗号分隔）</Label>
                      <Input
                        value={draft.models}
                        placeholder="deepseek-chat, deepseek-reasoner"
                        onChange={(event) => setDraft({ ...draft, models: event.target.value })}
                      />
                    </div>
                    <div className="flex items-center gap-2 sm:col-span-2">
                      <Switch
                        checked={draft.enabled}
                        onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })}
                        aria-label="启用该 Provider"
                      />
                      <span className="text-2xs text-ink-muted">启用该 Provider</span>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {existing && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void testProvider(draft.id)}
                        disabled={testing}
                      >
                        {testing ? <Loader2 className="animate-spin" /> : <PlugZap />}
                        测试
                      </Button>
                    )}
                    {existing && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void deleteProvider(draft.id)}
                      >
                        <Trash2 />
                        删除
                      </Button>
                    )}
                  </div>
                  <Button size="sm" onClick={() => void saveProvider()} disabled={saving}>
                    {saving && <Loader2 className="animate-spin" />}
                    保存配置
                  </Button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <AiImportDialog open={importOpen} onOpenChange={setImportOpen} onImported={() => void load()} />
    </section>
  );
}

function InfoItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-2xs text-ink-muted">{label}</dt>
      <dd className="truncate font-mono text-[12.5px] text-ink" title={value}>
        {value}
      </dd>
    </div>
  );
}

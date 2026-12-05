/**
 * 批量导入 Provider 配置。
 *
 * 支持两种粘贴格式，解析后直接交给 `aiService.upsertProvider`：
 *
 *   1) 文本行：`服务商ID 密钥 [模型]`，一行一个
 *        deepseek sk-xxxx deepseek-chat
 *        minimax 密钥
 *
 *   2) JSON：数组或 `{ providers: [...] }`
 *        [{ "provider": "deepseek", "apiKey": "sk-xxxx", "model": "deepseek-chat" }]
 *
 * 协议、Base URL、可用模型都从服务商目录补齐，导入时不需要手写。
 */
import type { AiProviderInput } from "@/types/ai";
import { detectProtocol, findProviderPreset } from "./catalog";

export interface ImportParseResult {
  entries: AiProviderInput[];
  errors: string[];
}

interface RawEntry {
  id: string;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  protocol?: string;
  models?: string[];
  displayName?: string;
}

export function parseProviderImport(text: string): ImportParseResult {
  const raw = text.trim();
  if (!raw) return { entries: [], errors: ["没有可导入的内容"] };

  const result = raw.startsWith("[") || raw.startsWith("{") ? parseJson(raw) : parseLines(raw);

  // 同一服务商只保留最后一条，避免重复 upsert
  const byId = new Map<string, AiProviderInput>();
  for (const entry of result.entries) byId.set(entry.id, entry);

  return { entries: [...byId.values()], errors: result.errors };
}

function parseLines(text: string): ImportParseResult {
  const entries: AiProviderInput[] = [];
  const errors: string[] = [];

  text.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return;

    // 兼容 `id key [model]` 与 `id=key` 两种写法
    const tokens = trimmed.split(/[\s=]+/).filter(Boolean);
    const [id, apiKey, model] = tokens;
    const outcome = buildInput(
      { id: id ?? "", apiKey: apiKey ?? "", model },
      `第 ${index + 1} 行`,
    );
    if (outcome.error) errors.push(outcome.error);
    else if (outcome.entry) entries.push(outcome.entry);
  });

  if (entries.length === 0 && errors.length === 0) errors.push("没有解析出任何配置");
  return { entries, errors };
}

function parseJson(text: string): ImportParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { entries: [], errors: ["JSON 格式不正确，无法解析"] };
  }

  const list = Array.isArray(parsed)
    ? parsed
    : typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { providers?: unknown }).providers)
      ? ((parsed as { providers: unknown[] }).providers)
      : null;

  if (!list) return { entries: [], errors: ["JSON 需要是数组，或形如 { providers: [...] }"] };

  const entries: AiProviderInput[] = [];
  const errors: string[] = [];

  list.forEach((item, index) => {
    if (typeof item !== "object" || item === null) {
      errors.push(`第 ${index + 1} 项不是对象`);
      return;
    }
    const record = item as Record<string, unknown>;
    const outcome = buildInput(
      {
        id: stringOf(record.provider) || stringOf(record.id),
        apiKey: stringOf(record.apiKey) || stringOf(record.key),
        model: stringOf(record.model) || stringOf(record.defaultModel) || undefined,
        baseUrl: stringOf(record.baseUrl) || undefined,
        protocol: stringOf(record.protocol) || undefined,
        models: Array.isArray(record.models)
          ? record.models.map((value) => stringOf(value)).filter(Boolean)
          : undefined,
        displayName: stringOf(record.displayName) || undefined,
      },
      `第 ${index + 1} 项`,
    );
    if (outcome.error) errors.push(outcome.error);
    else if (outcome.entry) entries.push(outcome.entry);
  });

  return { entries, errors };
}

function buildInput(
  raw: RawEntry,
  scope: string,
): { entry?: AiProviderInput; error?: string } {
  const id = raw.id.trim();
  const apiKey = raw.apiKey.trim();

  if (!id) return { error: `${scope}缺少服务商 ID` };
  if (!apiKey) return { error: `${scope}（${id}）缺少密钥` };

  const preset = findProviderPreset(id);
  const baseUrl = (raw.baseUrl ?? preset?.baseUrl ?? "").trim();
  if (!baseUrl) return { error: `${scope}（${id}）缺少 Base URL，且不在服务商目录中` };

  const models = (raw.models ?? preset?.models ?? []).map((item) => item.trim()).filter(Boolean);
  const model = (raw.model ?? models[0] ?? "").trim();
  if (model && !models.includes(model)) models.push(model);

  return {
    entry: {
      id,
      displayName: raw.displayName ?? preset?.label ?? id,
      protocol: raw.protocol ?? preset?.protocol ?? detectProtocol(baseUrl, apiKey),
      baseUrl,
      defaultModel: model || null,
      models,
      enabled: true,
      apiKey,
    },
  };
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * 市面主流 AI 服务商目录。
 *
 * 目的：用户只需要选服务商 + 填密钥，协议、Base URL 与模型全部自动带出。
 * 这里的数据只影响**表单默认值**，不影响请求链路：
 * 真正生效的配置仍写入 `ai_providers` 表，由 Rust 侧校验。
 *
 * 协议只有两种（与 `AiProviderInput` 契约一致）：
 *   - `openai-compatible`：绝大多数服务商的兼容端点
 *   - `anthropic`：Claude 原生 Messages API
 */
import type { AiProtocol } from "@/types/ai";

export type AiProviderGroup = "国际" | "国内" | "聚合与本地";

export interface AiProviderPreset {
  /** 与 Provider ID 一致，保存后就是 `ai_providers.id` */
  id: string;
  label: string;
  group: AiProviderGroup;
  protocol: AiProtocol;
  baseUrl: string;
  models: string[];
  /** 密钥输入框里的占位提示 */
  keyHint: string;
  /** 需要用户自己填地址（如 Azure 部署） */
  needsBaseUrl?: boolean;
  /** 本地推理服务，密钥可填任意占位值 */
  local?: boolean;
  note?: string;
}

export const AI_PROVIDER_GROUPS: AiProviderGroup[] = ["国际", "国内", "聚合与本地"];

export const AI_PROVIDER_CATALOG: AiProviderPreset[] = [
  /* ---------------------------------- 国际 ---------------------------------- */
  {
    id: "openai",
    label: "OpenAI",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1"],
    keyHint: "sk-...",
  },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    group: "国际",
    protocol: "anthropic",
    // adapter 直接在 base_url 后拼 `messages` / `models`，因此这里必须带 /v1
    baseUrl: "https://api.anthropic.com/v1",
    models: ["claude-sonnet-4", "claude-opus-4", "claude-3-5-haiku-latest"],
    keyHint: "sk-ant-...",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: ["gemini-2.5-pro", "gemini-2.5-flash"],
    keyHint: "AIza...",
    note: "使用 Gemini 的 OpenAI 兼容端点",
  },
  {
    id: "mistral",
    label: "Mistral",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://api.mistral.ai/v1",
    models: ["mistral-large-latest", "mistral-small-latest"],
    keyHint: "密钥",
  },
  {
    id: "xai",
    label: "xAI Grok",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://api.x.ai/v1",
    models: ["grok-4", "grok-3"],
    keyHint: "xai-...",
  },
  {
    id: "groq",
    label: "Groq",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://api.groq.com/openai/v1",
    models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"],
    keyHint: "gsk_...",
  },
  {
    id: "cerebras",
    label: "Cerebras",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://api.cerebras.ai/v1",
    models: ["llama-3.3-70b", "llama3.1-8b"],
    keyHint: "csk-...",
  },
  {
    id: "together",
    label: "Together AI",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://api.together.xyz/v1",
    models: ["meta-llama/Llama-3.3-70B-Instruct-Turbo"],
    keyHint: "密钥",
  },
  {
    id: "fireworks",
    label: "Fireworks",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://api.fireworks.ai/inference/v1",
    models: ["accounts/fireworks/models/llama-v3p3-70b-instruct"],
    keyHint: "密钥",
  },
  {
    id: "perplexity",
    label: "Perplexity",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://api.perplexity.ai",
    models: ["sonar-pro", "sonar"],
    keyHint: "pplx-...",
  },
  {
    id: "cohere",
    label: "Cohere",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://api.cohere.ai/compatibility/v1",
    models: ["command-r-plus", "command-r"],
    keyHint: "密钥",
  },
  {
    id: "nvidia",
    label: "NVIDIA NIM",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    models: ["meta/llama-3.3-70b-instruct"],
    keyHint: "nvapi-...",
  },
  {
    id: "github-models",
    label: "GitHub Models",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "https://models.inference.ai.azure.com",
    models: ["gpt-4o-mini", "gpt-4o"],
    keyHint: "GitHub PAT",
  },
  {
    id: "azure-openai",
    label: "Azure OpenAI",
    group: "国际",
    protocol: "openai-compatible",
    baseUrl: "",
    models: ["gpt-4o-mini"],
    keyHint: "Azure 密钥",
    needsBaseUrl: true,
    note: "地址填 https://<资源名>.openai.azure.com/openai/v1",
  },

  /* ---------------------------------- 国内 ---------------------------------- */
  {
    id: "deepseek",
    label: "DeepSeek",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://api.deepseek.com",
    models: ["deepseek-chat", "deepseek-reasoner"],
    keyHint: "sk-...",
  },
  {
    id: "moonshot",
    label: "Moonshot Kimi",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://api.moonshot.cn/v1",
    models: ["kimi-k2-0905-preview", "kimi-latest"],
    keyHint: "sk-...",
  },
  {
    id: "minimax",
    label: "MiniMax",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://api.minimax.chat/v1",
    models: ["MiniMax-M2", "MiniMax-Text-01"],
    keyHint: "密钥",
  },
  {
    id: "qwen",
    label: "阿里通义千问",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    models: ["qwen-max", "qwen-plus", "qwen-turbo"],
    keyHint: "sk-...",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    models: ["glm-4-plus", "glm-4-air", "glm-4-flash"],
    keyHint: "密钥",
  },
  {
    id: "baichuan",
    label: "百川智能",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://api.baichuan-ai.com/v1",
    models: ["Baichuan4", "Baichuan3-Turbo"],
    keyHint: "sk-...",
  },
  {
    id: "doubao",
    label: "字节豆包（火山方舟）",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    models: ["doubao-pro-32k", "doubao-lite-32k"],
    keyHint: "密钥",
    note: "模型名可填方舟的接入点 ID",
  },
  {
    id: "hunyuan",
    label: "腾讯混元",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://api.hunyuan.cloud.tencent.com/v1",
    models: ["hunyuan-pro", "hunyuan-turbo"],
    keyHint: "密钥",
  },
  {
    id: "ernie",
    label: "百度文心（千帆）",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://qianfan.baidubce.com/v2",
    models: ["ernie-4.5-8k-preview", "ernie-speed-8k"],
    keyHint: "bce-v3/...",
  },
  {
    id: "spark",
    label: "讯飞星火",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://spark-api-open.xf-yun.com/v1",
    models: ["generalv3.5", "4.0Ultra"],
    keyHint: "密钥",
  },
  {
    id: "stepfun",
    label: "阶跃星辰 StepFun",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://api.stepfun.com/v1",
    models: ["step-2-16k", "step-1-8k"],
    keyHint: "密钥",
  },
  {
    id: "sensenova",
    label: "商汤日日新",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://api.sensenova.cn/compatible-mode/v1",
    models: ["SenseChat-5", "SenseChat-Turbo"],
    keyHint: "密钥",
  },
  {
    id: "yi",
    label: "零一万物 Yi",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://api.lingyiwanwu.com/v1",
    models: ["yi-large", "yi-medium"],
    keyHint: "密钥",
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    group: "国内",
    protocol: "openai-compatible",
    baseUrl: "https://api.siliconflow.cn/v1",
    models: ["deepseek-ai/DeepSeek-V3", "Qwen/Qwen2.5-72B-Instruct"],
    keyHint: "sk-...",
  },

  /* -------------------------------- 聚合与本地 ------------------------------- */
  {
    id: "openrouter",
    label: "OpenRouter",
    group: "聚合与本地",
    protocol: "openai-compatible",
    baseUrl: "https://openrouter.ai/api/v1",
    models: ["openai/gpt-4o-mini", "anthropic/claude-sonnet-4", "deepseek/deepseek-chat"],
    keyHint: "sk-or-...",
    note: "一个密钥调用多家模型",
  },
  {
    id: "ollama",
    label: "Ollama 本地",
    group: "聚合与本地",
    protocol: "openai-compatible",
    baseUrl: "http://localhost:11434/v1",
    models: ["qwen2.5", "llama3.2"],
    keyHint: "本地服务任意占位值",
    local: true,
  },
  {
    id: "lmstudio",
    label: "LM Studio 本地",
    group: "聚合与本地",
    protocol: "openai-compatible",
    baseUrl: "http://localhost:1234/v1",
    models: ["local-model"],
    keyHint: "本地服务任意占位值",
    local: true,
  },
  {
    id: "vllm",
    label: "vLLM 自建",
    group: "聚合与本地",
    protocol: "openai-compatible",
    baseUrl: "http://localhost:8000/v1",
    models: ["local-model"],
    keyHint: "自建服务任意占位值",
    local: true,
  },
];

export function findProviderPreset(id: string | null | undefined): AiProviderPreset | undefined {
  if (!id) return undefined;
  return AI_PROVIDER_CATALOG.find((preset) => preset.id === id);
}

/**
 * 协议自动识别：以地址与密钥前缀为准，不发起任何网络请求。
 *
 * 密钥不能离开本机（见 docs/AI_INTEGRATION.md 安全边界），
 * 因此"探测"只能是本地规则判断，最终可用性由 `ai_provider_test` 验证。
 */
export function detectProtocol(baseUrl: string, apiKey = ""): AiProtocol {
  const url = baseUrl.trim().toLowerCase();
  const key = apiKey.trim();

  if (key.startsWith("sk-ant-")) return "anthropic";
  if (url.includes("anthropic") || url.includes("/v1/messages")) return "anthropic";
  return "openai-compatible";
}

/** 目录内按关键字过滤（名称 / id / 模型） */
export function filterProviderCatalog(keyword: string): AiProviderPreset[] {
  const q = keyword.trim().toLowerCase();
  if (!q) return AI_PROVIDER_CATALOG;
  return AI_PROVIDER_CATALOG.filter(
    (preset) =>
      preset.label.toLowerCase().includes(q) ||
      preset.id.toLowerCase().includes(q) ||
      preset.group.includes(q) ||
      preset.models.some((model) => model.toLowerCase().includes(q)),
  );
}

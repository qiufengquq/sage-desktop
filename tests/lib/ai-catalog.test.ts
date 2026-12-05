import { describe, expect, it } from "vitest";

import {
  AI_PROVIDER_CATALOG,
  detectProtocol,
  filterProviderCatalog,
  findProviderPreset,
} from "@/lib/ai/catalog";
import { parseProviderImport } from "@/lib/ai/import";

/**
 * 服务商目录只提供表单默认值，但错误的数据会直接写进 `ai_providers`，
 * 所以目录本身的完整性需要守住。
 */
describe("AI 服务商目录", () => {
  it("每个服务商的 id 唯一且可作 Provider ID", () => {
    const ids = AI_PROVIDER_CATALOG.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[a-z0-9-]+$/);
    }
  });

  it("每家都带模型与密钥提示；只有需要用户自填地址的允许 baseUrl 为空", () => {
    for (const preset of AI_PROVIDER_CATALOG) {
      expect(preset.models.length, `${preset.id} 没有模型`).toBeGreaterThan(0);
      expect(preset.keyHint.length, `${preset.id} 没有密钥提示`).toBeGreaterThan(0);
      if (preset.needsBaseUrl) {
        expect(preset.baseUrl).toBe("");
      } else {
        expect(preset.baseUrl, `${preset.id} 缺少地址`).toMatch(/^https?:\/\//);
      }
    }
  });

  it("Anthropic 地址带 /v1（adapter 直接拼 messages / models）", () => {
    expect(findProviderPreset("anthropic")?.baseUrl).toBe("https://api.anthropic.com/v1");
  });

  it("覆盖主流国内外服务商", () => {
    for (const id of [
      "deepseek",
      "minimax",
      "qwen",
      "moonshot",
      "zhipu",
      "openai",
      "anthropic",
      "gemini",
    ]) {
      expect(findProviderPreset(id), `目录缺少 ${id}`).toBeDefined();
    }
  });

  it("搜索可以按名称、id 与模型命中", () => {
    expect(filterProviderCatalog("minimax").some((preset) => preset.id === "minimax")).toBe(true);
    expect(filterProviderCatalog("qwen2.5").length).toBeGreaterThan(0);
    expect(filterProviderCatalog("不存在的服务商")).toHaveLength(0);
  });
});

describe("协议自动识别", () => {
  it("Claude 密钥与 anthropic 地址走原生协议", () => {
    expect(detectProtocol("https://api.anthropic.com", "sk-ant-xxx")).toBe("anthropic");
    expect(detectProtocol("https://proxy.example.com/v1/messages")).toBe("anthropic");
  });

  it("其余兼容端点默认 OpenAI 协议", () => {
    expect(detectProtocol("https://api.deepseek.com", "sk-xxx")).toBe("openai-compatible");
    expect(detectProtocol("https://api.minimax.chat/v1")).toBe("openai-compatible");
  });
});

describe("批量导入解析", () => {
  it("文本行按服务商目录补齐地址、协议与模型", () => {
    const result = parseProviderImport("deepseek sk-123 deepseek-reasoner\nminimax 密钥");
    expect(result.errors).toEqual([]);
    expect(result.entries).toHaveLength(2);

    const deepseek = result.entries.find((entry) => entry.id === "deepseek");
    expect(deepseek?.baseUrl).toBe("https://api.deepseek.com");
    expect(deepseek?.protocol).toBe("openai-compatible");
    expect(deepseek?.defaultModel).toBe("deepseek-reasoner");

    const minimax = result.entries.find((entry) => entry.id === "minimax");
    expect(minimax?.displayName).toBe("MiniMax");
    expect(minimax?.models).toContain("MiniMax-M2");
  });

  it("JSON 支持 provider/apiKey/model 字段与自定义地址", () => {
    const result = parseProviderImport(
      JSON.stringify([
        { provider: "qwen", apiKey: "sk-1", model: "qwen-plus" },
        { provider: "my-gateway", apiKey: "k", baseUrl: "https://gw.example.com/v1" },
      ]),
    );

    expect(result.errors).toEqual([]);
    const gateway = result.entries.find((entry) => entry.id === "my-gateway");
    expect(gateway?.baseUrl).toBe("https://gw.example.com/v1");
    expect(gateway?.protocol).toBe("openai-compatible");
  });

  it("同一服务商只保留最后一条", () => {
    const result = parseProviderImport("deepseek key-1\ndeepseek key-2");
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]?.apiKey).toBe("key-2");
  });

  it("缺密钥或未知服务商时报错而不是静默丢弃", () => {
    expect(parseProviderImport("deepseek").errors[0]).toContain("缺少密钥");
    expect(parseProviderImport("unknown-provider sk-1").errors[0]).toContain("Base URL");
    expect(parseProviderImport("{ 坏掉的 JSON").errors[0]).toContain("JSON");
  });
});

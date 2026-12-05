import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { COMMANDS, COMMAND_STATUS } from "@/services/api/contracts";
import { isBackendReady } from "@/services/api/transport";

/**
 * 数据源曾经按"是否运行在 Tauri 里"一刀切，导致打包后只要有一条命令没实现，
 * 整个页面就报 `unavailable`。这组测试守住"按命令声明能力"的契约。
 */
describe("命令能力声明", () => {
  it("每条命令都必须登记状态", () => {
    for (const name of Object.values(COMMANDS)) {
      expect(COMMAND_STATUS[name], `命令未登记状态：${name}`).toBeDefined();
    }
  });

  it("planned 集合稳定（未实现命令按 mock 回退）", () => {
    const planned = Object.entries(COMMAND_STATUS)
      .filter(([, status]) => status === "planned")
      .map(([name]) => name)
      .sort();

    expect(planned).toEqual(["sync_trigger"]);
  });

  it("已接线的命令才走后端", () => {
    expect(isBackendReady(COMMANDS.trainingSubmit)).toBe(true);
    expect(isBackendReady(COMMANDS.assessmentSubmit)).toBe(true);
    expect(isBackendReady(COMMANDS.knowledgeList)).toBe(true);
    expect(isBackendReady(COMMANDS.reviewQueue)).toBe(true);

    // 1.0.1：AI 命令已由 Rust 实现（非桌面环境由 service 层返回 unavailable）
    expect(isBackendReady(COMMANDS.aiStatus)).toBe(true);
    expect(isBackendReady(COMMANDS.aiProviderUpsert)).toBe(true);
    expect(isBackendReady(COMMANDS.aiProviderModels)).toBe(true);
    expect(isBackendReady(COMMANDS.aiStreamStart)).toBe(true);

    // 首页与学习规划：改为直接从 SQLite 聚合，不再回退 mock 演示数据
    expect(isBackendReady(COMMANDS.dashboardSnapshot)).toBe(true);
    expect(isBackendReady(COMMANDS.planGet)).toBe(true);
    expect(isBackendReady(COMMANDS.planRegenerate)).toBe(true);
    expect(isBackendReady(COMMANDS.planApplyDifficulty)).toBe(true);
    expect(isBackendReady(COMMANDS.planToggleItem)).toBe(true);
    expect(isBackendReady(COMMANDS.analyticsQuery)).toBe(true);

    expect(isBackendReady("not_a_command")).toBe(false);
  });

  it("前端命令都已在 Rust 侧注册", () => {
    const source = readFileSync(new URL("../../src-tauri/src/lib.rs", import.meta.url), "utf8");
    const handler = source.slice(source.indexOf("generate_handler!["));
    const registered = new Set(
      [...handler.matchAll(/\b\w+::(\w+)\s*,/g)].map((match) => match[1]),
    );

    for (const name of Object.values(COMMANDS)) {
      expect(registered.has(name), `Rust 未注册：${name}`).toBe(true);
    }
  });
});

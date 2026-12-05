import { describe, expect, it } from "vitest";
import { exampleKit, parseEngineKit } from "@/lib/engine/import";

describe("学习引擎导入", () => {
  it("按 kind 解析人设包，并强制标记为非内置", () => {
    const outcome = parseEngineKit(
      JSON.stringify({
        kind: "persona",
        personas: [
          {
            id: "persona_test",
            name: "测试",
            role: "陪练",
            tone: "calm",
            traits: ["耐心"],
            speechStyle: ["短句"],
            avoid: [],
            opening: "开始",
            systemPrompt: "保持克制",
            builtIn: true,
          },
        ],
      }),
    );

    expect(outcome.error).toBeNull();
    expect(outcome.kit?.kind).toBe("persona");
    if (outcome.kit?.kind === "persona") {
      expect(outcome.kit.personas[0].id).toBe("persona_test");
      expect(outcome.kit.personas[0].builtIn).toBe(false);
    }
  });

  it("裸数组按字段推断类型", () => {
    const outcome = parseEngineKit(
      JSON.stringify([
        {
          id: "model_night",
          name: "夜间",
          dailyMinutes: 50,
          focusMinutes: 25,
          newRatio: 0.25,
        },
      ]),
    );

    expect(outcome.error).toBeNull();
    if (outcome.kit?.kind === "model") {
      expect(outcome.kit.models[0].dailyMinutes).toBe(50);
      expect(outcome.kit.models[0].bias).toBe("balanced");
      expect(outcome.kit.models[0].builtIn).toBe(false);
    } else {
      throw new Error("应识别为学习模型");
    }
  });

  it("数值越界会被收敛到合法区间", () => {
    const outcome = parseEngineKit(
      JSON.stringify({
        kind: "model",
        models: [{ id: "model_x", name: "X", newRatio: 0.95, dailyMinutes: 500, focusMinutes: 1 }],
      }),
    );

    if (outcome.kit?.kind !== "model") throw new Error("解析失败");
    const model = outcome.kit.models[0];
    expect(model.newRatio).toBe(0.8);
    expect(model.dailyMinutes).toBe(240);
    expect(model.focusMinutes).toBeLessThanOrEqual(model.dailyMinutes);
  });

  it("缺少步骤的方法会被拒绝", () => {
    const outcome = parseEngineKit(
      JSON.stringify({ kind: "method", methods: [{ id: "method_x", name: "X", steps: [] }] }),
    );
    expect(outcome.kit).toBeNull();
    expect(outcome.error).toContain("steps");
  });

  it("同一批次的重复 id 会被拒绝", () => {
    const outcome = parseEngineKit(
      JSON.stringify({
        kind: "persona",
        personas: [
          { id: "persona_dup", name: "A" },
          { id: "persona_dup", name: "B" },
        ],
      }),
    );
    expect(outcome.kit).toBeNull();
    expect(outcome.error).toContain("重复");
  });

  it("非法 JSON 与空输入都会给出可读错误", () => {
    expect(parseEngineKit("   ").error).toContain("粘贴");
    expect(parseEngineKit("{oops").error).toContain("JSON");
  });

  it("示例本身必须可以解析", () => {
    for (const kind of ["model", "method", "persona"] as const) {
      const outcome = parseEngineKit(exampleKit(kind));
      expect(outcome.error).toBeNull();
      expect(outcome.kit?.kind).toBe(kind);
    }
  });
});

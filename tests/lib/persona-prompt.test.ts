import { describe, expect, it } from "vitest";
import { cadenceSummary, composeChatSystem } from "@/lib/ai/persona";
import type { LearningModel, Persona, StudyMethod } from "@/types/engine";

const persona: Persona = {
  id: "persona_test",
  name: "小满",
  role: "晚间陪练",
  tone: "calm",
  traits: ["不急"],
  speechStyle: ["先复述学习者的话"],
  avoid: ["一次列很多问题"],
  opening: "我们慢慢来。",
  systemPrompt: "每个回答以一个可执行动作结尾。",
  builtIn: false,
};

const model: LearningModel = {
  id: "model_test",
  name: "夜间专注",
  description: "",
  focusMinutes: 30,
  dailyMinutes: 45,
  newRatio: 0.3,
  funWeight: 0.4,
  bias: "review",
  peakHours: [21],
  rules: ["先复习再学新词"],
  builtIn: false,
};

const method: StudyMethod = {
  id: "method_test",
  name: "三遍跟读",
  category: "output",
  summary: "同一句跟读三遍。",
  bestFor: "连读",
  steps: ["跟节奏", "跟重音", "不看文本"],
  minutes: 8,
  intensity: 3,
  fun: 3,
  tags: [],
  builtIn: false,
};

describe("人设提示词组装", () => {
  it("基础规则始终在最前，人设不能覆盖知识边界", () => {
    const prompt = composeChatSystem({
      baseRules: "只能使用知识库条目。",
      persona,
      model,
      method,
    });
    expect(prompt.startsWith("【不可违反的规则】")).toBe(true);
    expect(prompt.indexOf("只能使用知识库条目")).toBeLessThan(prompt.indexOf("小满"));
  });

  it("学习模型的数字进入提示词", () => {
    const prompt = composeChatSystem({ baseRules: "规则", persona, model, method });
    expect(prompt).toContain("单次 30 分钟");
    expect(prompt).toContain("单日 45 分钟");
    expect(prompt).toContain("新内容不超过 30%");
    expect(prompt).toContain("复习优先");
  });

  it("学习方法按步骤列出", () => {
    const prompt = composeChatSystem({ baseRules: "规则", persona, model, method });
    expect(prompt).toContain("1. 跟节奏");
    expect(prompt).toContain("3. 不看文本");
  });

  it("未配置的部分不会留下空段落", () => {
    const prompt = composeChatSystem({ baseRules: "规则" });
    expect(prompt).not.toContain("【当前人设】");
    expect(prompt).not.toContain("【当前学习模型】");
    expect(prompt).toContain("【回答要求】");
  });

  it("节奏摘要与模型字段一致", () => {
    expect(cadenceSummary(model)).toBe("单次 30 分钟 · 单日 45 分钟 · 新内容不超过 30%");
  });
});

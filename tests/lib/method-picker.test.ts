import { describe, expect, it } from "vitest";
import { builtInLearningModels, builtInStudyMethods } from "@/services/mock/engine";
import { pickMethod } from "@/lib/ai/method-picker";

const model = builtInLearningModels[0];

/**
 * 学习方法不再由设置页手动切换：这组测试守住"按需求与场景选择"的行为，
 * 否则删除 UI 入口后，方法选择会退化成不可验证的隐藏逻辑。
 */
describe("AI 学习方法选择", () => {
  it("拼写问题优先词根法", () => {
    const picked = pickMethod({
      text: "长单词总是拼不出来，记不住拼写",
      model,
      candidates: builtInStudyMethods,
    });
    expect(picked?.method.id).toBe("method_word_roots");
    expect(picked?.reason).toContain("拼写");
  });

  it("语音问题优先影子跟读", () => {
    const picked = pickMethod({
      text: "听不懂连读，发音也不准",
      model,
      candidates: builtInStudyMethods,
    });
    expect(picked?.method.id).toBe("method_shadowing");
  });

  it("疲劳时选低负荷方法", () => {
    const picked = pickMethod({
      text: "今天很累，想轻松一点",
      model,
      candidates: builtInStudyMethods,
    });
    expect(picked?.method.intensity).toBeLessThanOrEqual(2);
    expect(picked?.reason).toContain("低负荷");
  });

  it("没有场景关键词时按当前节奏回退到记忆类", () => {
    const picked = pickMethod({ text: "hello world", model, candidates: builtInStudyMethods });
    expect(picked?.method.category).toBe("memory");
  });

  it("空文本沿用上次使用的方法", () => {
    const picked = pickMethod({
      text: "   ",
      model,
      candidates: builtInStudyMethods,
      fallbackId: "method_feynman",
    });
    expect(picked?.method.id).toBe("method_feynman");
    expect(picked?.reason).toContain("沿用");
  });

  it("方法库为空时返回 null，调用方回退到当前选择", () => {
    expect(pickMethod({ text: "帮我练口语", candidates: [] })).toBeNull();
  });

  it("每次选择都带一条可展示的理由", () => {
    const picked = pickMethod({
      text: "语法总是似懂非懂",
      model,
      candidates: builtInStudyMethods,
    });
    expect(picked?.method.id).toBe("method_feynman");
    expect(picked?.reason.length).toBeGreaterThan(0);
  });
});

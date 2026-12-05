import { describe, expect, it } from "vitest";
import { appendVoiceText } from "@/hooks/use-voice-input";

/**
 * 语音分句写入输入框时的拼接规则。
 *
 * 这些边界直接决定"边说边写"的效果：英文句子之间多一个空格会显得脏，
 * 中文与英文之间少一个空格会黏在一起。
 */
describe("appendVoiceText", () => {
  it("拉丁字母之间补一个空格", () => {
    expect(appendVoiceText("I like", "tea")).toBe("I like tea");
    expect(appendVoiceText("2026", "plan")).toBe("2026 plan");
  });

  it("中文直接拼接，不额外插入空格", () => {
    expect(appendVoiceText("苹果", "很甜")).toBe("苹果很甜");
  });

  it("一侧为空时原样返回另一侧", () => {
    expect(appendVoiceText("", "hello")).toBe("hello");
    expect(appendVoiceText("hello", "")).toBe("hello");
    expect(appendVoiceText("   ", "  ")).toBe("");
  });

  it("两侧空白被规范成一个连接符", () => {
    expect(appendVoiceText("I like ", " tea")).toBe("I like tea");
    // 只规范相接的一侧，已有文本的首尾保持原样
    expect(appendVoiceText("  apple  ", "  pie  ")).toBe("  apple pie  ");
  });

  it("以标点结尾时不补空格", () => {
    expect(appendVoiceText("Hello,", "world")).toBe("Hello,world");
  });
});

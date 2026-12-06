import { describe, expect, it } from "vitest";
import { cleanSpeech, hasCjk, langTagOf, splitByLanguage, splitSentences } from "@/lib/tts/split";

/**
 * 朗读文本处理是"读得顺不顺"的核心：
 * 这些用例锁住清洗规则、切句边界与中英路由，避免后续改动把
 * markdown 符号读出来，或把中文讲解送到英文模型。
 */
describe("朗读文本处理", () => {
  it("清洗 markdown、链接与代码块", () => {
    expect(cleanSpeech("**resilient** 的意思是「有韧性的」")).toBe(
      "resilient 的意思是「有韧性的」",
    );
    expect(cleanSpeech("看这个 [链接](https://example.com) 和 `code`")).toBe("看这个 链接 和 code");
    expect(cleanSpeech("```js\nconst a = 1;\n```\n正文")).toBe("正文");
  });

  it("按中英文句末标点切句", () => {
    expect(splitSentences("第一句。第二句！")).toEqual(["第一句。", "第二句！"]);
    expect(splitSentences("This is one. This is two!")).toEqual(["This is one.", "This is two!"]);
  });

  it("完整短句保持独立，不被粘到下一句", () => {
    const sentences = splitSentences("好。今天我们来练习 resilience 这个词。");
    expect(sentences).toHaveLength(2);
    expect(sentences[1]).toContain("resilience");
  });

  it("超长句按逗号与长度上限切分", () => {
    const long = `${"这是一个很长的句子，".repeat(20)}结束。`;
    const sentences = splitSentences(long, 60);
    expect(sentences.length).toBeGreaterThan(1);
    expect(sentences.every((sentence) => sentence.length <= 60)).toBe(true);
  });

  it("中英混排按语言分段，标点跟随当前语言", () => {
    const segments = splitByLanguage("这个单词读作 resilient，重音在第二个音节。");
    expect(segments.map((segment) => segment.lang)).toEqual(["zh", "en", "zh"]);
    expect(segments[1].text).toContain("resilient");
  });

  it("纯英文与纯中文只产生一段", () => {
    expect(splitByLanguage("This is a test.").map((segment) => segment.lang)).toEqual(["en"]);
    expect(splitByLanguage("这是一个测试。").map((segment) => segment.lang)).toEqual(["zh"]);
  });

  it("空文本不产生任何句子", () => {
    expect(splitSentences("   ")).toEqual([]);
    expect(splitByLanguage("")).toEqual([]);
  });

  it("语言判断与系统语音标签", () => {
    expect(hasCjk("resilient")).toBe(false);
    expect(hasCjk("韧性")).toBe(true);
    expect(langTagOf("hello")).toBe("en-US");
    expect(langTagOf("你好")).toBe("zh-CN");
  });
});

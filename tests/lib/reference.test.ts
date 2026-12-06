import { describe, expect, it } from "vitest";
import { ENGLISH_LEVELS } from "@/types/reference";
import {
  queryReference,
  referenceGrammar,
  referenceOverview,
  referenceWordList,
  validateReference,
} from "@/data/reference";

describe("英语规范库", () => {
  it("结构完整、id 唯一，且每级达到最低条目数", () => {
    expect(validateReference()).toEqual([]);
  });

  it("覆盖 A1–C2 六个等级，每级语法与词汇各 8 条", () => {
    const overview = referenceOverview();
    expect(overview.levels.map((item) => item.level)).toEqual(ENGLISH_LEVELS);
    for (const level of overview.levels) {
      expect(level.grammarCount).toBeGreaterThanOrEqual(8);
      expect(level.wordCount).toBeGreaterThanOrEqual(8);
    }
    expect(overview.grammarTotal).toBe(referenceGrammar.length);
    expect(overview.wordTotal).toBe(referenceWordList.length);
  });

  it("语法分类统计覆盖多个类别", () => {
    const overview = referenceOverview();
    expect(overview.categories.length).toBeGreaterThanOrEqual(6);
    expect(overview.categories.reduce((sum, item) => sum + item.count, 0)).toBe(
      overview.grammarTotal,
    );
  });

  it("按等级查询只返回该等级条目", () => {
    const result = queryReference({ level: "B1", limit: 100 });
    expect(result.grammar.length).toBeGreaterThan(0);
    expect(result.words.length).toBeGreaterThan(0);
    expect(result.grammar.every((item) => item.level === "B1")).toBe(true);
    expect(result.words.every((item) => item.level === "B1")).toBe(true);
  });

  it("关键词同时搜索语法与词汇，并可按类型收窄", () => {
    const all = queryReference({ keyword: "passive", limit: 100 });
    expect(all.grammar.some((item) => item.id.includes("passive"))).toBe(true);

    const onlyWords = queryReference({ keyword: "passive", kind: "word", limit: 100 });
    expect(onlyWords.grammar).toEqual([]);
  });

  it("limit 收敛到 1–200", () => {
    expect(
      queryReference({ limit: 0 }).grammar.length + queryReference({ limit: 0 }).words.length,
    ).toBeLessThanOrEqual(2);
    expect(queryReference({ limit: 500 }).grammar.length).toBeLessThanOrEqual(200);
  });

  it("每个语法条目都带结构、例句与常见错误", () => {
    for (const item of referenceGrammar) {
      expect(item.structure.length).toBeGreaterThan(0);
      expect(item.examples.length).toBeGreaterThan(0);
      expect(item.pitfalls.length).toBeGreaterThan(0);
      expect(item.titleEn.length).toBeGreaterThan(0);
    }
  });

  it("每个词汇条目都带音标、词性与中英例句", () => {
    for (const item of referenceWordList) {
      expect(item.phonetic.startsWith("/")).toBe(true);
      expect(item.pos.length).toBeGreaterThan(0);
      expect(item.example.length).toBeGreaterThan(0);
      expect(item.exampleZh.length).toBeGreaterThan(0);
    }
  });
});

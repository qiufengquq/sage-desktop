import type {
  ReferenceGrammar,
  ReferenceOverview,
  ReferenceQuery,
  ReferenceQueryResult,
  ReferenceWord,
} from "@/types/reference";
import { ENGLISH_LEVELS } from "@/types/reference";
import { grammarA } from "./grammar-a";
import { grammarB } from "./grammar-b";
import { grammarC } from "./grammar-c";
import { referenceWords } from "./vocabulary";

/**
 * 英语规范库入口。
 *
 * 数据按等级分片维护（A1–A2 / B1–B2 / C1–C2 各一个文件 + 词表），
 * 这里只做聚合、统计与查询，避免调用方关心文件划分。
 */

export const REFERENCE_VERSION = "ref-v1";

export const referenceGrammar: ReferenceGrammar[] = [...grammarA, ...grammarB, ...grammarC];

export const referenceWordList: ReferenceWord[] = referenceWords;

/** 每个等级的条目数，用于设置页展示与完整性校验 */
export function referenceOverview(): ReferenceOverview {
  const levels = ENGLISH_LEVELS.map((level) => ({
    level,
    grammarCount: referenceGrammar.filter((item) => item.level === level).length,
    wordCount: referenceWordList.filter((item) => item.level === level).length,
  }));

  const categories = [...new Set(referenceGrammar.map((item) => item.category))]
    .map((category) => ({
      category,
      count: referenceGrammar.filter((item) => item.category === category).length,
    }))
    .sort((left, right) => right.count - left.count);

  return {
    version: REFERENCE_VERSION,
    levels,
    grammarTotal: referenceGrammar.length,
    wordTotal: referenceWordList.length,
    categories,
  };
}

/** 按等级 / 类型 / 关键词查询；limit 用于界面按需展开 */
export function queryReference(input: ReferenceQuery = {}): ReferenceQueryResult {
  const keyword = input.keyword?.trim().toLowerCase() ?? "";
  const limit = Math.min(Math.max(input.limit ?? 50, 1), 200);
  const matches = (text: string) => keyword === "" || text.toLowerCase().includes(keyword);

  const grammar =
    input.kind === "word"
      ? []
      : referenceGrammar
          .filter(
            (item) =>
              (!input.level || item.level === input.level) &&
              matches(`${item.title} ${item.titleEn} ${item.summary} ${item.structure}`),
          )
          .slice(0, limit);

  const words =
    input.kind === "grammar"
      ? []
      : referenceWordList
          .filter(
            (item) =>
              (!input.level || item.level === input.level) &&
              matches(`${item.term} ${item.meaning} ${item.pos}`),
          )
          .slice(0, limit);

  return { grammar, words };
}

export interface ReferenceIssue {
  id: string;
  message: string;
}

/**
 * 结构完整性校验：id 唯一、必填字段齐全、等级合法、每级最低条目数。
 * 数据增补后跑一次，避免"看起来有内容、实际缺字段"。
 */
export function validateReference(): ReferenceIssue[] {
  const issues: ReferenceIssue[] = [];
  const seen = new Set<string>();

  const checkId = (id: string, kind: string) => {
    if (seen.has(id)) issues.push({ id, message: "id 重复" });
    seen.add(id);
    if (!/^ref_[gw]_[a-z0-9]+_[a-z0-9_]+$/.test(id)) {
      issues.push({ id, message: `${kind} id 不符合 ref_g_/ref_w_ + 等级 + 名称` });
    }
  };

  for (const item of referenceGrammar) {
    checkId(item.id, "语法");
    if (!item.title.trim() || !item.titleEn.trim()) issues.push({ id: item.id, message: "缺少标题" });
    if (!item.structure.trim()) issues.push({ id: item.id, message: "缺少结构" });
    if (!item.summary.trim()) issues.push({ id: item.id, message: "缺少说明" });
    if (item.examples.length === 0) issues.push({ id: item.id, message: "至少需要一个例句" });
    if (item.pitfalls.length === 0) issues.push({ id: item.id, message: "至少需要一条常见错误" });
  }

  for (const item of referenceWordList) {
    checkId(item.id, "词汇");
    if (!item.term.trim() || !item.meaning.trim()) issues.push({ id: item.id, message: "缺少词形或释义" });
    if (!item.example.trim() || !item.exampleZh.trim()) {
      issues.push({ id: item.id, message: "缺少例句或译文" });
    }
  }

  for (const level of ENGLISH_LEVELS) {
    const grammarCount = referenceGrammar.filter((item) => item.level === level).length;
    const wordCount = referenceWordList.filter((item) => item.level === level).length;
    if (grammarCount < 8) issues.push({ id: level, message: `语法条目不足 8 条（当前 ${grammarCount}）` });
    if (wordCount < 8) issues.push({ id: level, message: `词汇条目不足 8 个（当前 ${wordCount}）` });
  }

  return issues;
}

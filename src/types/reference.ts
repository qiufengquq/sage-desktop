/**
 * 英语规范库（Reference）。
 *
 * 与"学习内容"（`services/mock/*` 的词条/题库）不同，这里描述的是
 * **语言本身的规范模型**：每个等级（CEFR A1–C2）下应该掌握哪些语法点、
 * 哪些核心词，以及它们的结构、例句与常见错误。
 *
 * 用途：
 * - 作为知识库与题库扩充时的对照基准（新增内容不得偏离等级）；
 * - 作为 AI 讲解时的"分级参考"；
 * - 作为导入/校验的模板（同一套字段可以持续补充条目）。
 *
 * 数据事实源在 `src/data/reference/*`，经 `export-content.mjs` 同步进 SQLite。
 */

export type EnglishLevel = "A1" | "A2" | "B1" | "B2" | "C1" | "C2";

export const ENGLISH_LEVELS: EnglishLevel[] = ["A1", "A2", "B1", "B2", "C1", "C2"];

/** 语法分类，覆盖从词法到语篇的常见切分 */
export type ReferenceGrammarCategory =
  | "句子成分"
  | "时态"
  | "语态"
  | "情态"
  | "从句"
  | "非谓语"
  | "条件"
  | "语序"
  | "连接"
  | "名词"
  | "冠词"
  | "代词"
  | "形容词副词"
  | "介词"
  | "语篇";

export interface ReferenceGrammar {
  /** 稳定 id：`ref_g_<等级>_<英文名>` */
  id: string;
  level: EnglishLevel;
  category: ReferenceGrammarCategory;
  title: string;
  titleEn: string;
  /** 结构公式，例如 `主语 + be + 表语` */
  structure: string;
  summary: string;
  examples: string[];
  /** 学习者最容易犯的错，讲清"错在哪" */
  pitfalls: string[];
}

export interface ReferenceWord {
  /** 稳定 id：`ref_w_<等级>_<term>` */
  id: string;
  level: EnglishLevel;
  term: string;
  phonetic: string;
  /** 词性缩写：n. / v. / adj. / adv. / prep. / conj. */
  pos: string;
  meaning: string;
  example: string;
  exampleZh: string;
  /** 词根 / 词缀，便于词根法教学 */
  roots?: string[];
}

export interface ReferenceLevelStat {
  level: EnglishLevel;
  grammarCount: number;
  wordCount: number;
}

export interface ReferenceOverview {
  version: string;
  levels: ReferenceLevelStat[];
  grammarTotal: number;
  wordTotal: number;
  categories: { category: string; count: number }[];
}

export interface ReferenceQuery {
  level?: EnglishLevel;
  kind?: "grammar" | "word";
  keyword?: string;
  limit?: number;
}

export interface ReferenceQueryResult {
  grammar: ReferenceGrammar[];
  words: ReferenceWord[];
}

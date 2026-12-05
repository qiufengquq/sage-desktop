import type { ExerciseKind } from "./exercise";

/**
 * AI 练习草案（对应 Rust `models/ai_practice.rs`）。
 *
 * 约束：草案里的每一条来源都必须来自知识库，题型与入口只复用既有的
 * 训练 / 复习闭环，不生成题库里不存在的内容。
 */

/** 完成这段练习的入口：已有的复习队列或训练入口 */
export type PracticeEntry = "review" | "training";

/** 复习段落没有题型，固定为 "review"；其余与 ExerciseKind 一致 */
export type PracticeKind = ExerciseKind | "review";

export interface PracticeSourceItem {
  /** 知识库实体 id */
  entityId: string;
  /** 主展示文本：单词 / 语法标题 / 英文句子 */
  label: string;
  /** 副展示文本：释义 / 英文名 / 中文翻译 */
  secondary: string;
  /** 为什么选中它：到期复习 / 新词 / 掌握度偏低 / 语法薄弱 / 句子跟读 */
  reason: string;
}

export interface PracticeSection {
  id: string;
  kind: PracticeKind;
  track: string;
  entry: PracticeEntry;
  title: string;
  description: string;
  minutes: number;
  count: number;
  items: PracticeSourceItem[];
}

export interface PracticeDraft {
  generatedAt: string;
  /** 参与生成的知识库条目数 */
  sourceCount: number;
  /** 新词占比（0–100），词汇段落目标约 30% */
  newWordShare: number;
  totalItems: number;
  sections: PracticeSection[];
}

import type { KnowledgeKind } from "./knowledge";

/**
 * 学习画像：AI 模块内置的"学情分析"结果。
 *
 * 它不是新的事实源：所有字段都由已有数据（首页快照、最近记录、知识库摘要）
 * 现算得出，不落库；AI 对话会把它压缩成一段简报注入 system prompt。
 * 关注点带 entityId，因此可以直接路由到知识库的详情抽屉。
 */

export type LearnerLoad = "light" | "steady" | "full";
export type LearnerMomentum = "up" | "flat" | "down";

export interface LearnerTrait {
  id: string;
  label: string;
  /** 支撑这个判断的证据，例如"连续 5 天" */
  evidence: string;
  /** 0–1，用于排序与展示强度 */
  score: number;
}

export interface LearnerState {
  streakDays: number;
  todayMinutes: number;
  goalMinutes: number;
  accuracy: number;
  /** 今日负荷：低于目标一半 / 接近目标 / 达标 */
  load: LearnerLoad;
  /** 最近几次训练的正确率走向 */
  momentum: LearnerMomentum;
  overdueCount: number;
  /** 已掌握实体占比 0–1 */
  masteredRatio: number;
  /** 最近记录里输出型（口语/翻译/改写）的占比 0–1 */
  outputRatio: number;
}

export interface LearnerFocus {
  entityId: string;
  label: string;
  kind: KnowledgeKind;
  mastery: number;
  dueAt: string | null;
  /** 为什么值得关注 */
  reason: string;
  /** 排序分：越高越优先 */
  urgency: number;
}

export interface LearnerSuggestion {
  title: string;
  detail: string;
}

export interface LearnerProfile {
  traits: LearnerTrait[];
  state: LearnerState;
  focus: LearnerFocus[];
  suggestions: LearnerSuggestion[];
  /** 给 AI 的一段简报，不包含逐条明细 */
  summary: string;
  generatedAt: string;
}

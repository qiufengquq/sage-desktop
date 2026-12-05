import type { LearningModel, StudyMethod } from "@/types/engine";

/**
 * 学习方法选择器（AI 模块内部使用，不再由用户在设置页手动切换）。
 *
 * 为什么用确定性规则而不是让模型自由发挥：
 * - 用户说"我总记不住拼写"时，需要的是词根法还是主动回忆，可以由关键词判断；
 * - 规则可解释、可测试，回答里能说明"为什么这次用这个方法"；
 * - 无匹配时按当前学习模型的节奏回退，不会出现"没有方法"的空状态。
 *
 * 选择结果只影响本次对话的 system prompt 与提示文案，不落库、不改设置。
 */

export interface MethodPickInput {
  /** 用户当前这句话，用来识别需求与场景 */
  text: string;
  /** 当前学习模型：提供节奏偏好、趣味权重与单次时长 */
  model?: LearningModel | null;
  /** 候选方法（内置 + 用户导入过的） */
  candidates: StudyMethod[];
  /** 用户上次启用的方法，作为无匹配时的回退 */
  fallbackId?: string | null;
}

export interface MethodPick {
  method: StudyMethod;
  score: number;
  /** 一句话说明为什么选它，直接展示给用户 */
  reason: string;
}

interface ScenarioRule {
  methodId: string;
  keywords: string[];
  reason: string;
  /** 规则权重：越具体的问题（拼写、语音）越应该压过泛化的"记不住" */
  weight?: number;
}

/** 关键词 → 方法。命中越多、越具体，得分越高 */
const SCENARIO_RULES: ScenarioRule[] = [
  {
    methodId: "method_word_roots",
    keywords: ["词根", "词缀", "前缀", "后缀", "拼写", "拼不出", "长词", "构词"],
    reason: "你提到拼写或构词的问题",
    weight: 1.2,
  },
  {
    methodId: "method_spaced",
    keywords: ["忘", "背了就忘", "记不住", "复习", "间隔", "保持"],
    reason: "记忆保持需要安排回访",
  },
  {
    methodId: "method_recall",
    keywords: ["想不起来", "用不出来", "看懂了", "自测", "提取"],
    reason: "能看懂但提取不出来，适合主动回忆",
  },
  {
    methodId: "method_shadowing",
    keywords: ["听不懂", "连读", "发音", "口语", "跟读", "语速", "口音"],
    reason: "问题在语音和节奏上",
    weight: 1.2,
  },
  {
    methodId: "method_sentence",
    keywords: ["造句", "写作", "输出", "搭配", "用法", "不会用", "表达"],
    reason: "需要把词放进自己的句子里",
  },
  {
    methodId: "method_error_log",
    keywords: ["错题", "总是错", "反复错", "复盘", "老错"],
    reason: "同类错误需要先归因",
  },
  {
    methodId: "method_mindmap",
    keywords: ["零散", "串不起来", "体系", "整理", "关系", "框架"],
    reason: "知识点需要结构化",
  },
  {
    methodId: "method_feynman",
    keywords: ["语法", "讲不清", "似懂非懂", "原理", "为什么"],
    reason: "讲一遍能暴露没懂的地方",
  },
  {
    methodId: "method_bedtime",
    keywords: ["睡前", "晚上", "累", "困", "没精力"],
    reason: "当前状态适合低负荷巩固",
  },
  {
    methodId: "method_pomodoro",
    keywords: ["专注", "分心", "坐不住", "没时间", "时间少", "拖延"],
    reason: "先把注意力分段",
  },
];

const TIRED_WORDS = ["累", "困", "没时间", "忙", "简单点", "轻一点", "不想动"];
const FOCUS_WORDS = ["专注", "整块", "认真", "深入", "冲刺", "有半小时", "有时间"];

function includesAny(text: string, words: string[]): string[] {
  return words.filter((word) => text.includes(word));
}

function reasonOf(
  hitRules: { rule: ScenarioRule; hits: string[] }[],
  tired: boolean,
  focused: boolean,
  model: LearningModel | null | undefined,
): string {
  if (hitRules.length > 0) {
    const [first] = [...hitRules].sort((left, right) => right.hits.length - left.hits.length);
    return first.rule.reason;
  }
  if (tired) return "当前状态适合低负荷的方法";
  if (focused) return "有整块时间，适合需要专注的方法";
  if (model?.bias === "review") return "按当前节奏，复习优先";
  if (model?.bias === "new") return "按当前节奏，先建立新记忆";
  return "按当前节奏与趣味权重选择";
}

/**
 * 选一个最贴合当前场景的方法。
 * 没有候选时返回 null；文本为空时优先回退到上次使用的方法。
 */
export function pickMethod({
  text,
  model,
  candidates,
  fallbackId,
}: MethodPickInput): MethodPick | null {
  if (candidates.length === 0) return null;

  const source = text.trim();
  const tired = includesAny(source, TIRED_WORDS).length > 0;
  const focused = includesAny(source, FOCUS_WORDS).length > 0;

  if (!source) {
    const fallback = candidates.find((item) => item.id === fallbackId) ?? candidates[0];
    return { method: fallback, score: 0, reason: "沿用上次的方法" };
  }

  let best: { method: StudyMethod; score: number; hitRules: { rule: ScenarioRule; hits: string[] }[] } | null =
    null;

  for (const method of candidates) {
    const rule = SCENARIO_RULES.find((item) => item.methodId === method.id);
    const hits = rule ? includesAny(source, rule.keywords) : [];
    const hitRules = rule && hits.length > 0 ? [{ rule, hits }] : [];

    let score = 0;
    if (hits.length > 0) score += (3 + hits.length) * (rule?.weight ?? 1);

    if (tired && method.intensity <= 2) score += 2;
    if (focused && method.intensity >= 4) score += 1.5;

    if (model) {
      if (model.bias === "review" && method.category === "memory") score += 3;
      if (model.bias === "new" && (method.category === "input" || method.category === "output")) {
        score += 2;
      }
      // 均衡节奏时把记忆类方法作为通用默认，避免无场景关键词时选中偏门方法
      if (model.bias === "balanced" && method.category === "memory") score += 1.5;
      score += model.funWeight * (method.fun / 5) * 1.5;
      if (method.minutes <= model.focusMinutes) score += 0.5;
    }

    if (method.id === fallbackId) score += 0.5;

    if (!best || score > best.score) {
      best = { method, score, hitRules };
    }
  }

  if (!best) return null;

  return {
    method: best.method,
    score: Math.round(best.score * 10) / 10,
    reason: reasonOf(best.hitRules, tired, focused, model),
  };
}

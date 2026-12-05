/**
 * 学习引擎：把"怎么学"和"谁陪你学"变成可切换、可导入的配置。
 *
 * 三个部分共用一套"内置 + 用户导入"的模型：
 * - 学习模型（LearningModel）：一天的节奏与配比，影响计划、建议与 AI 提示词；
 * - 学习方法（StudyMethod）：词根、主动回忆等可执行的方法卡；
 * - AI 人设（Persona）：对话时的语气、习惯与解释方式。
 *
 * 内置内容写在 `src/services/mock/engine.ts`，由内容包同步进 Rust，
 * 因此 mock 与 SQLite 两种数据源看到的是同一套默认项。
 */

export type EngineKind = "model" | "method" | "persona";

export const ENGINE_KIND_LABEL: Record<EngineKind, string> = {
  model: "学习模型",
  method: "学习方法",
  persona: "AI 人设",
};

/** 学习模型的节奏偏好 */
export type LearningBias = "review" | "balanced" | "new";

/** 学习方法的分组 */
export type MethodCategory = "memory" | "input" | "output" | "analysis" | "habit";

export const METHOD_CATEGORY_LABEL: Record<MethodCategory, string> = {
  memory: "记忆",
  input: "输入",
  output: "输出",
  analysis: "分析",
  habit: "习惯",
};

/**
 * 学习模型：一天怎么分配时间、新内容占多少、什么时候学最省力。
 *
 * 数值不是从模型里"猜"出来的：聚焦时长、单日上限与新词比例会被
 * 计划生成（planner）与 AI 提示词直接读取，因此都保留可解释的字段。
 */
export interface LearningModel {
  id: string;
  name: string;
  description: string;
  /** 建议的单次专注时长（分钟），用于番茄式分段 */
  focusMinutes: number;
  /** 单日建议总学习时长（分钟） */
  dailyMinutes: number;
  /** 单日新内容比例上限 0–1 */
  newRatio: number;
  /** 趣味性权重 0–1：越高越偏向游戏化/情境化任务 */
  funWeight: number;
  /** 复习优先 / 均衡 / 新学优先 */
  bias: LearningBias;
  /** 建议时段（本地小时，0–23） */
  peakHours: number[];
  /** 给计划与 AI 的可执行规则 */
  rules: string[];
  /** 内置项不可删除；导入项为 false */
  builtIn: boolean;
}

/** 学习方法卡：一句摘要 + 可执行步骤 + 适用场景 */
export interface StudyMethod {
  id: string;
  name: string;
  category: MethodCategory;
  summary: string;
  /** 适合解决的问题，例如"记不住拼写" */
  bestFor: string;
  steps: string[];
  /** 单次建议时长（分钟） */
  minutes: number;
  /** 认知负荷 1–5：越高越需要完整专注块 */
  intensity: number;
  /** 趣味性 1–5：供"今天累了"时选择低负荷选项 */
  fun: number;
  tags: string[];
  builtIn: boolean;
}

/** 人设的语气基调；导入时可自定义 */
export type PersonaTone = "strict" | "warm" | "playful" | "calm" | "custom";

export const PERSONA_TONE_LABEL: Record<PersonaTone, string> = {
  strict: "严格要求",
  warm: "温和陪伴",
  playful: "轻松幽默",
  calm: "沉稳克制",
  custom: "自定义",
};

/**
 * AI 人设：对话时"谁在说话"。
 *
 * 只描述说话方式与教学习惯，不携带任何知识内容；
 * 知识边界仍由对话页的基础规则约束。
 */
export interface Persona {
  id: string;
  name: string;
  /** 身份，例如"英语教练""留学回来的朋友" */
  role: string;
  tone: PersonaTone;
  /** 性格关键词 */
  traits: string[];
  /** 表达习惯：句式、口头禅、举例方式 */
  speechStyle: string[];
  /** 明确不要做的事，避免模型过度表演 */
  avoid: string[];
  /** 一句稳定的开场，帮助模型进入状态 */
  opening: string;
  /** 额外设定（导入时可直接给整段提示词） */
  systemPrompt: string;
  builtIn: boolean;
}

/** 当前启用的三项；同一时刻各只有一个生效 */
export interface EngineSelection {
  modelId: string;
  methodId: string;
  personaId: string;
}

/** 设置页与 AI 对话共用的一次性快照 */
export interface EngineSnapshot {
  models: LearningModel[];
  methods: StudyMethod[];
  personas: Persona[];
  selection: EngineSelection;
}

/**
 * 导入包：统一格式，顶层必须带 kind，便于一份对话框处理三类内容。
 *
 * ```json
 * { "kind": "persona", "personas": [{ "id": "...", "name": "...", ... }] }
 * ```
 */
export type EngineKit =
  | { kind: "model"; models: LearningModel[] }
  | { kind: "method"; methods: StudyMethod[] }
  | { kind: "persona"; personas: Persona[] };

/** mock 侧持久化的引擎状态（与 SQLite 三张表 + selection 对应） */
export interface EngineState extends EngineSnapshot {}

/** 遗忘预测：由实体学习态派生，不落库 */
export interface ForgettingForecast {
  /** 当前记忆稳定度（天），即保留率降到 50% 的时间 */
  stabilityDays: number;
  /** 当前保留率 0–1 */
  retention: number;
  /** 预计多少天后保留率低于 20%（"基本忘了"） */
  forgottenInDays: number;
  /** 建议复习时间（ISO） */
  nextReviewAt: string;
  /** 按"认识"复习一次后的稳定度（天） */
  afterReviewDays: number;
  /** 7 天保留率曲线，供迷你图 */
  curve: { day: number; retention: number }[];
  risk: "low" | "medium" | "high";
}

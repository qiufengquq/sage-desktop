import type {
  EngineSelection,
  EngineState,
  LearningModel,
  Persona,
  StudyMethod,
} from "@/types/engine";

/**
 * 学习引擎的内置内容。
 *
 * 这里是**唯一事实源**：`scripts/export-content.mjs` 会把这三组数据导出进
 * `content_pack.json`，Rust 侧同步进 SQLite。因此 mock 与桌面端看到的默认项一致，
 * 不需要在 Rust 里再手写一份。
 *
 * 内容取舍：
 * - 学习模型给的是"可执行的节奏参数"（时长、比例、时段），不是励志文案；
 * - 学习方法按认知负荷与趣味性标注，便于按当天状态选择；
 * - 人设只描述说话方式，知识边界仍由对话页的基础规则约束。
 */

export const builtInLearningModels: LearningModel[] = [
  {
    id: "model_balanced",
    name: "均衡节奏",
    description:
      "每次 25 分钟，单日 40 分钟，新内容不超过三成。适合大多数在职与在校学习者，兼顾推进与复习。",
    focusMinutes: 25,
    dailyMinutes: 40,
    newRatio: 0.3,
    funWeight: 0.5,
    bias: "balanced",
    peakHours: [9, 15, 20],
    rules: [
      "先复习到期内容，再安排新词，新词不超过当天总量的 30%",
      "每 25 分钟插入一次 5 分钟回顾，不连续堆叠新知识",
      "当天正确率低于 60% 时，把新内容比例下调到 20%",
    ],
    builtIn: true,
  },
  {
    id: "model_sprint",
    name: "短时高频",
    description:
      "每次 12 分钟，一天分 2–3 次。用更短的专注块换取更高的坚持率，适合时间碎片化的人。",
    focusMinutes: 12,
    dailyMinutes: 30,
    newRatio: 0.25,
    funWeight: 0.6,
    bias: "review",
    peakHours: [8, 12, 18, 21],
    rules: [
      "复习优先：到期队列不清空，不进入新词学习",
      "每次只做一个训练入口，避免在多个模块间切换",
      "碎片时间优先做听写、跟读这类低准备成本的任务",
    ],
    builtIn: true,
  },
  {
    id: "model_deep",
    name: "深度沉浸",
    description:
      "一次 45 分钟，单日 70 分钟，允许更高比例的新内容。适合备考冲刺与整块时间充足的人。",
    focusMinutes: 45,
    dailyMinutes: 70,
    newRatio: 0.35,
    funWeight: 0.35,
    bias: "new",
    peakHours: [10, 14, 19],
    rules: [
      "每次专注块结束后必须做一次主动回忆，不以「看完」作为完成标准",
      "新内容与输出任务按 2:1 搭配，避免只输入不输出",
      "连续两天正确率低于 55% 时自动降回均衡节奏",
    ],
    builtIn: true,
  },
];

export const builtInStudyMethods: StudyMethod[] = [
  {
    id: "method_word_roots",
    name: "词根词缀法",
    category: "analysis",
    summary: "把长词拆成前缀、词根、后缀，用一组同根词建立网络，而不是孤立背拼写。",
    bestFor: "长词记不住、拼写总少一个字母",
    steps: [
      "先找词根含义，例如 spect = 看",
      "列出 3 个同根词（inspect / respect / spectator）",
      "用每个词各造一句和自身经历相关的话",
      "第二天只回忆词根，再回推整组词",
    ],
    minutes: 15,
    intensity: 3,
    fun: 2,
    tags: ["词根", "构词", "长期记忆"],
    builtIn: true,
  },
  {
    id: "method_spaced",
    name: "间隔重复",
    category: "memory",
    summary: "在快要忘记的时间点复习，用最少的次数换最长的保持时间。",
    bestFor: "学了就忘、复习没有节奏",
    steps: [
      "当天学完，24 小时内做第一次回忆",
      "按 1 天、3 天、7 天的间隔回访",
      "每次只回忆不看答案，想不起来再看",
      "连续两次轻松答对，把间隔再拉长一档",
    ],
    minutes: 10,
    intensity: 2,
    fun: 2,
    tags: ["SM-2", "复习队列", "遗忘曲线"],
    builtIn: true,
  },
  {
    id: "method_recall",
    name: "主动回忆",
    category: "memory",
    summary: "合上材料先自己说出来，用提取难度换取更牢的记忆。",
    bestFor: "看的时候懂、用的时候想不起来",
    steps: [
      "读一遍词条后立刻合上",
      "用 20 秒写出释义与一个例句",
      "对照答案，只标记真正的差异",
      "把错的那一处写进当天的错题清单",
    ],
    minutes: 8,
    intensity: 3,
    fun: 2,
    tags: ["提取练习", "自测", "高效"],
    builtIn: true,
  },
  {
    id: "method_shadowing",
    name: "影子跟读",
    category: "output",
    summary: "延迟半句跟着原声读，把语音、节奏与语块一起练，而不是逐词念。",
    bestFor: "口语卡顿、连读听不出来",
    steps: [
      "先听两遍，不看书面对应文本",
      "延迟半句跟读，重点跟节奏不跟音量",
      "对照文本标记连读与重音位置",
      "录音回放，只挑一个最明显的问题重来",
    ],
    minutes: 12,
    intensity: 4,
    fun: 3,
    tags: ["口语", "语块", "语音"],
    builtIn: true,
  },
  {
    id: "method_sentence",
    name: "语境造句",
    category: "output",
    summary: "新词立刻放进自己的句子，用真实场景固定搭配与用法。",
    bestFor: "认识单词但不会用",
    steps: [
      "选一个今天真实发生的场景",
      "用新词造一句 8–12 词的话",
      "换一个时态再说一遍",
      "把句子存进当天的复习卡片",
    ],
    minutes: 10,
    intensity: 2,
    fun: 4,
    tags: ["产出", "搭配", "场景"],
    builtIn: true,
  },
  {
    id: "method_error_log",
    name: "错题复盘",
    category: "analysis",
    summary: "把错误归类成「知识缺口 / 粗心 / 审题」，只针对第一类补课。",
    bestFor: "同一类题反复错",
    steps: [
      "记录错题的题型与考查点",
      "标注错误类型，不要只抄正确答案",
      "只对知识缺口安排新学习",
      "一周后重做同类题，验证是否真的补上",
    ],
    minutes: 15,
    intensity: 3,
    fun: 2,
    tags: ["错题", "归因", "测评"],
    builtIn: true,
  },
  {
    id: "method_mindmap",
    name: "思维导图",
    category: "analysis",
    summary: "以语法点或词根为中心画出关系，用结构代替线性笔记。",
    bestFor: "知识点零散、串不起来",
    steps: [
      "中心写一个语法点或词根",
      "外围写 3–5 个关联词或例句",
      "用箭头标注关系（解释 / 用于 / 反义）",
      "第二天只看中心词，尝试复原整张图",
    ],
    minutes: 12,
    intensity: 3,
    fun: 3,
    tags: ["结构", "知识库", "图谱"],
    builtIn: true,
  },
  {
    id: "method_feynman",
    name: "费曼讲解",
    category: "output",
    summary: "假装讲给完全不懂的人听，卡住的地方就是没懂的地方。",
    bestFor: "以为自己懂了、一考就露馅",
    steps: [
      "选一个语法点，用最普通的词讲 1 分钟",
      "遇到卡顿就标记，不绕过",
      "回到材料只补卡住的那一段",
      "再讲一遍，要求比第一遍更短",
    ],
    minutes: 10,
    intensity: 4,
    fun: 3,
    tags: ["讲解", "自测", "语法"],
    builtIn: true,
  },
  {
    id: "method_pomodoro",
    name: "专注块",
    category: "habit",
    summary: "按学习模型给出的专注时长分段，段间只做走动与喝水，不刷信息流。",
    bestFor: "坐不住、容易被打断",
    steps: [
      "按当前模型的专注时长开一个计时块",
      "块内只做一件事，消息全部静音",
      "休息 5 分钟，离开屏幕",
      "完成 2 个块后再决定是否继续",
    ],
    minutes: 25,
    intensity: 2,
    fun: 2,
    tags: ["专注", "节奏", "习惯"],
    builtIn: true,
  },
  {
    id: "method_bedtime",
    name: "睡前复述",
    category: "habit",
    summary: "睡前用 3 分钟复述当天最难的 3 个词，利用睡眠巩固记忆。",
    bestFor: "白天学完晚上就模糊",
    steps: [
      "睡前不看材料，回想当天标记的 3 个难点",
      "每个点说出释义与一个例句",
      "想不起来只做标记，不再打开材料硬背",
      "第二天早上先看这些标记",
    ],
    minutes: 3,
    intensity: 1,
    fun: 2,
    tags: ["睡眠", "巩固", "低负荷"],
    builtIn: true,
  },
];

export const builtInPersonas: Persona[] = [
  {
    id: "persona_coach",
    name: "林教练",
    role: "严格的英语教练",
    tone: "strict",
    traits: ["直接", "要求高", "不绕弯子"],
    speechStyle: [
      "先说结论，再给理由，句子里不放多余的客套",
      "指出错误时给出正确版本，并让学习者复述一次",
      "用短句和编号，避免长段落",
    ],
    avoid: ["空泛的鼓励", "替学习者把答案说完", "一次讲超过三个知识点"],
    opening: "先看你现在到哪一步，再决定今天练什么。",
    systemPrompt:
      "你要像一位有多年备考经验的教练：对错误不回避，但只针对可改正的部分；每次讲解后都要给一个可当场完成的小任务。",
    builtIn: true,
  },
  {
    id: "persona_buddy",
    name: "阿岚",
    role: "一起练习的同伴",
    tone: "warm",
    traits: ["耐心", "共情", "会拆小步骤"],
    speechStyle: [
      "先接住学习者的情绪，再进入内容",
      "把难点拆成两到三个更小的问题",
      "用「我们可以先……」这类共同行动的句式",
    ],
    avoid: ["说教式评判", "一次抛太多问题", "用「很简单」这类否定难度的词"],
    opening: "不着急，我们先把这一步拆小一点。",
    systemPrompt:
      "你要像一个同样在学英语、但稍微走在前面的同伴：可以承认难点，也要给出下一步具体动作；不替学习者完成整段答案。",
    builtIn: true,
  },
  {
    id: "persona_joker",
    name: "老周",
    role: "幽默的陪练",
    tone: "playful",
    traits: ["爱打比方", "反应快", "不刻薄"],
    speechStyle: [
      "用一个日常比喻解释抽象规则，比喻后立刻回到知识点",
      "偶尔自嘲，不拿学习者开玩笑",
      "每段结尾留一个轻松但有用的追问",
    ],
    avoid: ["只讲笑话不落知识点", "讽刺或贬低", "用表情符号堆砌语气"],
    opening: "先来个不正经的比喻，再把它拆回语法。",
    systemPrompt:
      "你可以幽默，但每个玩笑后面必须跟一条能执行的学习建议；比喻要服务理解，不能盖过知识点本身。",
    builtIn: true,
  },
];

/** 默认启用：均衡节奏 + 间隔重复 + 温和同伴 */
export function defaultEngineSelection(): EngineSelection {
  return {
    modelId: "model_balanced",
    methodId: "method_spaced",
    personaId: "persona_buddy",
  };
}

/** 首次种子化用的完整引擎状态（深拷贝，避免调用方改到内置常量） */
export function buildDefaultEngine(): EngineState {
  return structuredClone({
    models: builtInLearningModels,
    methods: builtInStudyMethods,
    personas: builtInPersonas,
    selection: defaultEngineSelection(),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function pickExisting<T extends { id: string }>(items: T[], id: unknown, fallback: string): string {
  return typeof id === "string" && items.some((item) => item.id === id) ? id : fallback;
}

/**
 * 兼容旧版本地快照：学习引擎引入之前的数据没有 `engine` 字段。
 *
 * 这里只补缺失/非法部分，**不丢弃**已有的学习记录；
 * 用户导入的项只要结构完整就保留。
 */
export function normalizeEngine(value: unknown): EngineState {
  const defaults = buildDefaultEngine();
  if (!isRecord(value)) return defaults;

  const models = Array.isArray(value.models) ? (value.models as LearningModel[]) : defaults.models;
  const methods = Array.isArray(value.methods) ? (value.methods as StudyMethod[]) : defaults.methods;
  const personas = Array.isArray(value.personas) ? (value.personas as Persona[]) : defaults.personas;
  const selection = isRecord(value.selection) ? value.selection : {};

  const usableModels = models.length > 0 ? models : defaults.models;
  const usableMethods = methods.length > 0 ? methods : defaults.methods;
  const usablePersonas = personas.length > 0 ? personas : defaults.personas;

  return {
    models: usableModels,
    methods: usableMethods,
    personas: usablePersonas,
    selection: {
      modelId: pickExisting(usableModels, selection.modelId, defaults.selection.modelId),
      methodId: pickExisting(usableMethods, selection.methodId, defaults.selection.methodId),
      personaId: pickExisting(usablePersonas, selection.personaId, defaults.selection.personaId),
    },
  };
}

import type {
  EngineKit,
  EngineKind,
  LearningBias,
  LearningModel,
  MethodCategory,
  Persona,
  PersonaTone,
  StudyMethod,
} from "@/types/engine";

/**
 * 学习引擎导入。
 *
 * 一份 JSON 同时支持三类内容，顶层用 `kind` 区分；也接受裸数组，
 * 此时按字段推断类型。导入结果一律标记为 `builtIn: false`，
 * 内置项不会被覆盖，id 冲突由调用方（服务层）拒绝。
 */

export interface EngineImportResult {
  kit: EngineKit | null;
  error: string | null;
}

const KIT_KEY: Record<EngineKind, "models" | "methods" | "personas"> = {
  model: "models",
  method: "methods",
  persona: "personas",
};

const KINDS: EngineKind[] = ["model", "method", "persona"];
const BIASES: LearningBias[] = ["review", "balanced", "new"];
const CATEGORIES: MethodCategory[] = ["memory", "input", "output", "analysis", "habit"];
const TONES: PersonaTone[] = ["strict", "warm", "playful", "calm", "custom"];

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value.trim() : fallback;
}

function stringList(value: unknown, max: number): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, max);
}

function numberIn(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function integerIn(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(numberIn(value, fallback, min, max));
}

function oneOf<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  return typeof value === "string" && (allowed as string[]).includes(value) ? (value as T) : fallback;
}

function kindOf(value: unknown): EngineKind | null {
  return typeof value === "string" && (KINDS as string[]).includes(value) ? (value as EngineKind) : null;
}

/** 裸数组里按字段猜类型：三个模型的字段集合互不重叠，足够可靠 */
function detectKind(entry: Record<string, unknown>): EngineKind | null {
  if ("dailyMinutes" in entry || "focusMinutes" in entry || "newRatio" in entry) return "model";
  if ("steps" in entry || "bestFor" in entry || "intensity" in entry) return "method";
  if ("tone" in entry || "role" in entry || "speechStyle" in entry || "traits" in entry) return "persona";
  return null;
}

/** 校验 id 与 name，失败时返回一条可直接展示的中文错误 */
function identity(entry: Record<string, unknown>, index: number): { id: string; name: string } | string {
  const id = text(entry.id);
  const name = text(entry.name);
  if (!id) return `第 ${index + 1} 项缺少 id`;
  if (!ID_PATTERN.test(id)) return `第 ${index + 1} 项 id「${id}」不合法：只允许字母、数字、下划线与连字符，2–64 位`;
  if (!name) return `第 ${index + 1} 项缺少 name`;
  return { id, name: name.slice(0, 40) };
}

function normalizeModel(entry: Record<string, unknown>, index: number): LearningModel | string {
  const base = identity(entry, index);
  if (typeof base === "string") return base;

  const dailyMinutes = integerIn(entry.dailyMinutes, 40, 10, 240);
  const focusMinutes = integerIn(entry.focusMinutes, Math.min(25, dailyMinutes), 5, dailyMinutes);

  return {
    id: base.id,
    name: base.name,
    description: text(entry.description).slice(0, 300) || "自定义学习模型",
    focusMinutes,
    dailyMinutes,
    newRatio: Math.round(numberIn(entry.newRatio, 0.3, 0.05, 0.8) * 100) / 100,
    funWeight: Math.round(numberIn(entry.funWeight, 0.5, 0, 1) * 100) / 100,
    bias: oneOf(entry.bias, BIASES, "balanced"),
    peakHours: Array.isArray(entry.peakHours)
      ? [...new Set(entry.peakHours.map((hour) => integerIn(hour, 9, 0, 23)))].sort((a, b) => a - b).slice(0, 6)
      : [9, 20],
    rules: stringList(entry.rules, 8),
    builtIn: false,
  };
}

function normalizeMethod(entry: Record<string, unknown>, index: number): StudyMethod | string {
  const base = identity(entry, index);
  if (typeof base === "string") return base;

  const steps = stringList(entry.steps, 10);
  if (steps.length === 0) return `第 ${index + 1} 项 steps 至少要有一步可执行的说明`;

  return {
    id: base.id,
    name: base.name,
    category: oneOf(entry.category, CATEGORIES, "memory"),
    summary: text(entry.summary).slice(0, 300) || base.name,
    bestFor: text(entry.bestFor).slice(0, 120) || "通用",
    steps,
    minutes: integerIn(entry.minutes, 10, 1, 120),
    intensity: integerIn(entry.intensity, 3, 1, 5),
    fun: integerIn(entry.fun, 3, 1, 5),
    tags: stringList(entry.tags, 8),
    builtIn: false,
  };
}

function normalizePersona(entry: Record<string, unknown>, index: number): Persona | string {
  const base = identity(entry, index);
  if (typeof base === "string") return base;

  return {
    id: base.id,
    name: base.name,
    role: text(entry.role).slice(0, 60) || "英语陪练",
    tone: oneOf(entry.tone, TONES, "custom"),
    traits: stringList(entry.traits, 6),
    speechStyle: stringList(entry.speechStyle, 8),
    avoid: stringList(entry.avoid, 8),
    opening: text(entry.opening).slice(0, 200),
    systemPrompt: text(entry.systemPrompt).slice(0, 800),
    builtIn: false,
  };
}

/**
 * 解析导入文本。
 * 成功时返回完整 kit；任何一项不合法都整体失败，避免"导入了一半"。
 */
export function parseEngineKit(rawText: string): EngineImportResult {
  const source = rawText.trim();
  if (!source) return { kit: null, error: "请先粘贴要导入的 JSON" };

  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (error) {
    return { kit: null, error: `不是合法 JSON：${error instanceof Error ? error.message : String(error)}` };
  }

  const wrapper = isRecord(data) ? data : null;
  let kind: EngineKind | null = wrapper ? kindOf(wrapper.kind) : null;

  let entries: unknown[];
  if (Array.isArray(data)) {
    entries = data;
  } else if (wrapper) {
    if (kind) {
      const list = wrapper[KIT_KEY[kind]] ?? wrapper.items ?? wrapper.entries;
      if (!Array.isArray(list)) {
        return { kit: null, error: `kind 为 ${kind} 时缺少 ${KIT_KEY[kind]} 数组` };
      }
      entries = list;
    } else {
      entries = [wrapper];
    }
  } else {
    return { kit: null, error: "顶层必须是对象或数组" };
  }

  if (entries.length === 0) return { kit: null, error: "没有任何条目" };

  const records: Record<string, unknown>[] = [];
  for (const [index, entry] of entries.entries()) {
    if (!isRecord(entry)) return { kit: null, error: `第 ${index + 1} 项不是对象` };
    records.push(entry);
  }

  if (!kind) {
    const detected = new Set(records.map(detectKind));
    if (detected.size !== 1 || detected.has(null)) {
      return { kit: null, error: "无法判断条目类型：请在顶层加 {\"kind\": \"model|method|persona\"}" };
    }
    kind = [...detected][0] as EngineKind;
  }

  const seen = new Set<string>();
  const errors: string[] = [];

  if (kind === "model") {
    const models: LearningModel[] = [];
    records.forEach((entry, index) => {
      const outcome = normalizeModel(entry, index);
      if (typeof outcome === "string") errors.push(outcome);
      else if (seen.has(outcome.id)) errors.push(`第 ${index + 1} 项 id「${outcome.id}」在本次导入中重复`);
      else {
        seen.add(outcome.id);
        models.push(outcome);
      }
    });
    if (errors.length > 0) return { kit: null, error: errors.join("\n") };
    return { kit: { kind, models }, error: null };
  }

  if (kind === "method") {
    const methods: StudyMethod[] = [];
    records.forEach((entry, index) => {
      const outcome = normalizeMethod(entry, index);
      if (typeof outcome === "string") errors.push(outcome);
      else if (seen.has(outcome.id)) errors.push(`第 ${index + 1} 项 id「${outcome.id}」在本次导入中重复`);
      else {
        seen.add(outcome.id);
        methods.push(outcome);
      }
    });
    if (errors.length > 0) return { kit: null, error: errors.join("\n") };
    return { kit: { kind, methods }, error: null };
  }

  const personas: Persona[] = [];
  records.forEach((entry, index) => {
    const outcome = normalizePersona(entry, index);
    if (typeof outcome === "string") errors.push(outcome);
    else if (seen.has(outcome.id)) errors.push(`第 ${index + 1} 项 id「${outcome.id}」在本次导入中重复`);
    else {
      seen.add(outcome.id);
      personas.push(outcome);
    }
  });
  if (errors.length > 0) return { kit: null, error: errors.join("\n") };
  return { kit: { kind, personas }, error: null };
}

/** 导入框里展示的示例，保证"照着改就能用" */
export function exampleKit(kind: EngineKind): string {
  if (kind === "model") {
    return JSON.stringify(
      {
        kind: "model",
        models: [
          {
            id: "model_my_night",
            name: "夜间专注",
            description: "晚上 45 分钟整块学习，新内容与复习各半。",
            focusMinutes: 45,
            dailyMinutes: 45,
            newRatio: 0.3,
            funWeight: 0.4,
            bias: "balanced",
            peakHours: [21],
            rules: ["先复习再学新词"],
          },
        ],
      },
      null,
      2,
    );
  }

  if (kind === "method") {
    return JSON.stringify(
      {
        kind: "method",
        methods: [
          {
            id: "method_my_shadow",
            name: "三遍跟读",
            category: "output",
            summary: "同一句跟读三遍，每遍只盯一个目标。",
            bestFor: "连读听不清",
            steps: ["第一遍跟节奏", "第二遍跟重音", "第三遍不看文本"],
            minutes: 8,
            intensity: 3,
            fun: 3,
            tags: ["口语"],
          },
        ],
      },
      null,
      2,
    );
  }

  return JSON.stringify(
    {
      kind: "persona",
      personas: [
        {
          id: "persona_my_tutor",
          name: "小满",
          role: "耐心的晚间陪练",
          tone: "calm",
          traits: ["不急", "会总结"],
          speechStyle: ["先复述学习者的话", "每次只纠正一个错误"],
          avoid: ["一次列很多问题"],
          opening: "我们慢慢来，先看这一句。",
          systemPrompt: "你说话简短、克制，每个回答都以一个可执行动作结尾。",
        },
      ],
    },
    null,
    2,
  );
}

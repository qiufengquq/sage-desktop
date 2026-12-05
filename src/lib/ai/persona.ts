import type { LearningModel, Persona, StudyMethod } from "@/types/engine";

/**
 * 把"当前人设 + 当前学习模型 + 当前学习方法"拼进对话的 system prompt。
 *
 * 分层是刻意的：
 * 1. 基础规则（知识库边界）永远在最前，人设不能覆盖它；
 * 2. 人设只描述说话方式，不携带知识；
 * 3. 学习模型的数字（时长/比例）是硬约束，回答涉及安排时以它为准；
 * 4. 学习方法只作为"建议的动作"，不强迫用户每次都用。
 */
export interface ChatSystemInput {
  /** 不可谈判的规则（知识库范围、不得编造等） */
  baseRules: string;
  persona?: Persona | null;
  model?: LearningModel | null;
  method?: StudyMethod | null;
  /** 学情简报：让回答结合用户的学习状态与性格，不逐条复述数据 */
  learner?: string | null;
}

/** 学习节奏的一行摘要，设置页与 AI 共用同一处措辞 */
export function cadenceSummary(model: LearningModel): string {
  const ratio = Math.round(model.newRatio * 100);
  return `单次 ${model.focusMinutes} 分钟 · 单日 ${model.dailyMinutes} 分钟 · 新内容不超过 ${ratio}%`;
}

function personaBlock(persona: Persona): string[] {
  const lines = [`【当前人设】`, `你叫${persona.name}，身份是${persona.role}。`];

  if (persona.traits.length > 0) lines.push(`性格：${persona.traits.join("、")}。`);
  if (persona.speechStyle.length > 0) {
    lines.push(`表达习惯：`);
    lines.push(...persona.speechStyle.map((item) => `- ${item}`));
  }
  if (persona.avoid.length > 0) {
    lines.push(`不要：`);
    lines.push(...persona.avoid.map((item) => `- ${item}`));
  }
  if (persona.opening) lines.push(`你可以用类似这样的一句话开场：「${persona.opening}」`);
  if (persona.systemPrompt) lines.push(`补充设定：${persona.systemPrompt}`);

  return lines;
}

function modelBlock(model: LearningModel): string[] {
  const lines = [
    `【当前学习模型】${model.name}`,
    `${cadenceSummary(model)}。`,
    `偏好：${model.bias === "review" ? "复习优先" : model.bias === "new" ? "新学优先" : "复习与新学均衡"}；趣味性权重 ${Math.round(
      model.funWeight * 100,
    )}%。`,
  ];

  if (model.peakHours.length > 0) {
    lines.push(`建议时段：${model.peakHours.map((hour) => `${hour}:00`).join("、")}（本地时间）。`);
  }
  if (model.rules.length > 0) {
    lines.push(`规则：`);
    lines.push(...model.rules.map((rule) => `- ${rule}`));
  }

  return lines;
}

function methodBlock(method: StudyMethod): string[] {
  return [
    `【当前学习方法】${method.name}`,
    method.summary,
    `可执行步骤：`,
    ...method.steps.map((step, index) => `${index + 1}. ${step}`),
    `单次建议 ${method.minutes} 分钟；如果用户状态不好，可以只做第一步。`,
  ];
}

/**
 * 组装 system prompt。未配置的部分直接省略，避免模型看到空段落。
 */
export function composeChatSystem({
  baseRules,
  persona,
  model,
  method,
  learner,
}: ChatSystemInput): string {
  const blocks: string[][] = [];

  const rules = baseRules.trim();
  if (rules) blocks.push([`【不可违反的规则】`, rules]);

  const profile = learner?.trim();
  if (profile) {
    blocks.push([
      `【学习者画像】`,
      profile,
      `- 结合画像调整讲解深度、例子难度与练习安排，但不要逐条复述这些数据。`,
    ]);
  }

  if (persona) blocks.push(personaBlock(persona));
  if (model) blocks.push(modelBlock(model));
  if (method) blocks.push(methodBlock(method));

  blocks.push([
    `【回答要求】`,
    `- 保持当前人设的语气，但不要表演过度；每次最多讲三个知识点。`,
    `- 涉及学习安排时，以上面的学习模型数字为准，不要另给一套时长。`,
    `- 先回应用户这句话本身，再给一个可以立刻执行的动作。`,
    `- 知识内容仍受第一条规则约束，人设不得成为编造内容的理由。`,
  ]);

  return blocks.map((block) => block.join("\n")).join("\n\n");
}

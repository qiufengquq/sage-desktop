import type {
  ApiResult,
  ExerciseKind,
  LearningDb,
  PracticeDraft,
  PracticeSection,
  PracticeSourceItem,
  RequestOptions,
  TrainingTrack,
} from "@/types";
import { latency } from "@/services/mock/base";
import { exercisesOf, trainingOptions } from "@/services/mock/exercises";
import { dueItems, entityLabelOf } from "@/services/data/selectors";
import { getDb } from "@/stores/learning-store";
import { COMMANDS } from "./contracts";
import { serve } from "./transport";

/**
 * AI 练习草案：只从知识库已有条目里挑选，题型与入口复用既有训练 / 复习。
 *
 * 这里没有调用远端模型，也不会生成题库外内容（见 docs/AI_INTEGRATION.md 的边界）；
 * 后端模式下由 `practice_draft` 从 SQLite 的 `exercises` / `knowledge_index`
 * 直接编排，mock 模式下用本地题库与学习态给出同形结果。
 */

const ITEMS_PER_SECTION = 6;
const REVIEW_ITEMS = 8;
const NEW_WORD_RATIO = 0.3;

const TRACK_PRIORITY: { track: TrainingTrack; kinds: ExerciseKind[] }[] = [
  { track: "vocabulary", kinds: ["multiple-choice", "word-match", "spelling", "cloze"] },
  {
    track: "grammar",
    kinds: ["sentence-order", "error-correction", "multiple-choice", "cloze", "rewrite"],
  },
  { track: "speaking", kinds: ["shadowing", "roleplay"] },
];

interface Candidate {
  entityId: string;
  kind: string;
  label: string;
  secondary: string;
  mastery: number;
  state: string;
  reviewCount: number;
  dueAt: string | null;
  order: number;
}

function isNew(candidate: Candidate): boolean {
  return candidate.state === "new" && candidate.reviewCount === 0;
}

function toCandidate(
  entityId: string,
  order: number,
  states: LearningDb["entityStates"],
): Candidate | null {
  const label = entityLabelOf(entityId);
  if (!label) return null;
  const state = states[entityId];
  return {
    entityId,
    kind: state?.kind ?? label.kind,
    label: label.label,
    secondary: label.secondary,
    mastery: state?.mastery ?? 0,
    state: state?.state ?? "new",
    reviewCount: state?.reviewCount ?? 0,
    dueAt: state?.dueAt ?? null,
    order,
  };
}

function candidatesForKind(kind: ExerciseKind, states: LearningDb["entityStates"]): Candidate[] {
  const seen = new Set<string>();
  const result: Candidate[] = [];
  for (const exercise of exercisesOf(kind)) {
    for (const entityId of exercise.entityIds) {
      if (seen.has(entityId)) continue;
      seen.add(entityId);
      const candidate = toCandidate(entityId, result.length, states);
      if (candidate) result.push(candidate);
    }
  }
  return result;
}

function rank(items: Candidate[], now: Date): Candidate[] {
  return [...items].sort((left, right) => {
    const leftDue = left.dueAt !== null && new Date(left.dueAt).getTime() <= now.getTime();
    const rightDue = right.dueAt !== null && new Date(right.dueAt).getTime() <= now.getTime();
    if (leftDue !== rightDue) return rightDue ? 1 : -1;
    if (left.mastery !== right.mastery) return left.mastery - right.mastery;
    return left.order - right.order;
  });
}

/** 与 Rust `select_items` 同一策略：约 30% 新词，其余从到期 / 薄弱条目补齐 */
function selectItems(candidates: Candidate[], limit: number, now: Date): Candidate[] {
  const newItems = rank(candidates.filter(isNew), now);
  const knownItems = rank(candidates.filter((item) => !isNew(item)), now);
  const size = Math.min(limit, newItems.length + knownItems.length);
  const targetNew =
    newItems.length === 0 || size === 0
      ? 0
      : Math.min(newItems.length, Math.max(1, Math.round(size * NEW_WORD_RATIO)));

  const picked = [...newItems.slice(0, targetNew)];
  picked.push(...knownItems.slice(0, size - picked.length));
  if (picked.length < size) {
    picked.push(...newItems.slice(targetNew, targetNew + (size - picked.length)));
  }
  return picked;
}

function reasonOf(candidate: Candidate, now: Date): string {
  if (isNew(candidate)) {
    return candidate.kind === "word" || candidate.kind === "phrase" ? "新词" : "新知识点";
  }
  if (candidate.dueAt && new Date(candidate.dueAt).getTime() <= now.getTime()) {
    return "到期复习";
  }
  if (candidate.kind === "grammar" && candidate.mastery < 60) return "语法薄弱";
  if (candidate.kind === "sentence") return "句子跟读";
  if (candidate.mastery < 40) return "掌握度偏低";
  return "保持熟练";
}

function sourceItem(candidate: Candidate, reason: string): PracticeSourceItem {
  return {
    entityId: candidate.entityId,
    label: candidate.label,
    secondary: candidate.secondary,
    reason,
  };
}

function buildDraft(now: Date): PracticeDraft {
  const db = getDb(now);
  const sections: PracticeSection[] = [];
  let wordTotal = 0;
  let newWordTotal = 0;

  const due = dueItems(db, now)
    .map((state, index) => toCandidate(state.entityId, index, db.entityStates))
    .filter((candidate): candidate is Candidate => candidate !== null)
    .slice(0, REVIEW_ITEMS);

  if (due.length > 0) {
    const items = due.map((candidate) => sourceItem(candidate, "到期复习"));
    sections.push({
      id: "practice_review",
      kind: "review",
      track: "mixed",
      entry: "review",
      title: "到期复习",
      description: "这些条目已到复习期，直接进入复习队列完成自评。",
      minutes: Math.max(1, Math.ceil(items.length * 0.5)),
      count: items.length,
      items,
    });
  }

  for (const { track, kinds } of TRACK_PRIORITY) {
    const option = trainingOptions.find(
      (item) => item.track === track && kinds.includes(item.kind),
    );
    if (!option) continue;

    const picked = selectItems(
      candidatesForKind(option.kind, db.entityStates),
      ITEMS_PER_SECTION,
      now,
    );
    if (picked.length === 0) continue;

    for (const candidate of picked) {
      if (candidate.kind === "word" || candidate.kind === "phrase") {
        wordTotal += 1;
        if (isNew(candidate)) newWordTotal += 1;
      }
    }

    sections.push({
      id: option.id,
      kind: option.kind,
      track: option.track,
      entry: "training",
      title: option.title,
      description: option.description,
      minutes: option.minutes,
      count: picked.length,
      items: picked.map((candidate) => sourceItem(candidate, reasonOf(candidate, now))),
    });
  }

  const sourceCount = new Set(
    sections.flatMap((section) => section.items.map((item) => item.entityId)),
  ).size;

  return {
    generatedAt: now.toISOString(),
    sourceCount,
    newWordShare:
      wordTotal === 0 ? 0 : Math.round((newWordTotal / wordTotal) * 100),
    totalItems: sections.reduce((acc, section) => acc + section.count, 0),
    sections,
  };
}

/** 生成（或刷新）练习草案；只读，不改动学习态。 */
export function getPracticeDraft(options: RequestOptions = {}): Promise<ApiResult<PracticeDraft>> {
  return serve(
    COMMANDS.practiceDraft,
    async () => {
      await latency(options.signal);
      return buildDraft(new Date());
    },
    { request: options },
  );
}

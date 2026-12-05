import type { EntityState, ForgettingForecast } from "@/types";
import { scheduleNext, type SchedulerState } from "./srs";

/**
 * 遗忘预测。
 *
 * 用一条可解释的指数衰减曲线描述"还记得多少"：
 *
 *     retention(t) = exp(-ln2 · t / S)
 *
 * `S` 是记忆稳定度（天），恰好也是保留率降到 50% 的时间。S 由
 * 当前间隔、记忆强度、掌握度、难度因子与遗忘次数共同决定：
 * - 间隔越长、强度越高，S 越大（间隔重复的直接体现）；
 * - 遗忘次数越多，S 越小（每次遗忘都会实质性削弱记忆）；
 * - 复习次数带来温和的正向累积，避免"刚学完"被估得过高。
 *
 * 这不是实验室里拟合出的精确曲线，而是与项目现有 SM-2 调度同源、
 * 能被用户听懂、也能被单元测试锁住的近似模型：它回答的问题是
 * "还有多久会明显忘"，而不是"精确到小时的记忆强度"。
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const LN2 = Math.log(2);
/** 保留率低于该值视为"基本忘了" */
const FORGOTTEN_RETENTION = 0.2;
/** 保留率低于该值视为高风险 */
const HIGH_RISK_RETENTION = 0.5;
const MEDIUM_RISK_RETENTION = 0.75;

/** 预测只依赖学习态里的这些字段，便于在详情页与测试里构造 */
export interface ForgettingInput {
  mastery: number;
  strength: number;
  ease: number;
  intervalDays: number;
  repetition: number;
  reviewCount: number;
  lapseCount: number;
  dueAt: string | null;
  lastReviewedAt: string | null;
}

export function toForgettingInput(state: EntityState): ForgettingInput {
  return {
    mastery: state.mastery,
    strength: state.strength,
    ease: state.ease,
    intervalDays: state.intervalDays,
    repetition: state.repetition,
    reviewCount: state.reviewCount,
    lapseCount: state.lapseCount,
    dueAt: state.dueAt,
    lastReviewedAt: state.lastReviewedAt,
  };
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function parseTime(value: string | null): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** 记忆稳定度（天），也是保留率降到 50% 所需时间 */
export function stabilityDaysOf(state: ForgettingInput): number {
  const mastery = clamp(state.mastery / 100, 0, 1);
  const strength = clamp(state.strength, 0, 1);
  const ease = clamp(state.ease || 2.5, 1.3, 2.8);
  const lapses = Math.min(Math.max(0, state.lapseCount), 8);
  const reviews = Math.min(Math.max(0, state.reviewCount), 12);

  const base = 0.6 + Math.max(0, state.intervalDays) * (0.35 + 0.65 * strength);
  const masteryTerm = 0.5 + mastery * 1.5;
  const easeTerm = 0.85 + ease / 12;
  const lapseTerm = 1 / (1 + 0.22 * lapses);
  const reviewTerm = 1 + reviews * 0.03;

  return Math.max(0.5, base * masteryTerm * easeTerm * lapseTerm * reviewTerm);
}

/**
 * 上次复习的时间点。
 *
 * 老数据可能只有 `dueAt`，没有 `lastReviewedAt`：
 * 用 `dueAt - intervalDays` 反推，避免把"很久没碰"的条目当成刚复习。
 */
function referenceTime(state: ForgettingInput): number | null {
  const lastReviewed = parseTime(state.lastReviewedAt);
  if (lastReviewed !== null) return lastReviewed;

  const due = parseTime(state.dueAt);
  if (due === null) return null;
  return due - Math.max(0, state.intervalDays) * DAY_MS;
}

/** 距上次复习已经过了多少天（不会为负） */
export function elapsedDaysOf(state: ForgettingInput, now: Date): number {
  const reference = referenceTime(state);
  if (reference === null) return 0;
  return Math.max(0, (now.getTime() - reference) / DAY_MS);
}

/** 当前保留率 0–1 */
export function retentionAt(state: ForgettingInput, now: Date): number {
  const stability = stabilityDaysOf(state);
  const elapsed = elapsedDaysOf(state, now);
  return clamp(Math.exp((-LN2 * elapsed) / stability), 0, 1);
}

function schedulerStateOf(state: ForgettingInput): SchedulerState {
  return {
    ease: state.ease,
    intervalDays: state.intervalDays,
    repetition: state.repetition,
    lapseCount: state.lapseCount,
  };
}

/**
 * 预测一次"认识"复习后的稳定度。
 *
 * 完整复用 SRS 的 `scheduleNext`，保证"复习后能撑多久"与复习队列里
 * 真正排出来的间隔同源，不会出现两套互相矛盾的预测。
 */
export function stabilityAfterGoodReview(state: ForgettingInput, now: Date): number {
  const current = stabilityDaysOf(state);
  const next = scheduleNext(schedulerStateOf(state), "good", now);

  const after: ForgettingInput = {
    ...state,
    intervalDays: next.intervalDays,
    repetition: next.repetition,
    lapseCount: next.lapseCount,
    strength: clamp(state.strength + 0.15, 0, 1),
    mastery: clamp(state.mastery + 6, 0, 100),
    reviewCount: state.reviewCount + 1,
    lastReviewedAt: now.toISOString(),
    dueAt: next.dueAt,
  };

  // 复习只会让记忆更稳：即使间隔被上限截断，也不返回比现在更小的值
  return Math.max(current, stabilityDaysOf(after));
}

function riskOf(retention: number, dueAt: string | null, now: Date): ForgettingForecast["risk"] {
  const due = parseTime(dueAt);
  const overdue = due !== null && due <= now.getTime();
  if (retention < HIGH_RISK_RETENTION && overdue) return "high";
  if (retention < HIGH_RISK_RETENTION) return "high";
  if (retention < MEDIUM_RISK_RETENTION || overdue) return "medium";
  return "low";
}

/**
 * 生成遗忘预测。
 * @param state 实体学习态
 * @param now 当前时间（显式传入，测试可固定）
 */
export function forecastForgetting(
  state: ForgettingInput,
  now: Date = new Date(),
): ForgettingForecast {
  const stability = stabilityDaysOf(state);
  const elapsed = elapsedDaysOf(state, now);
  const retention = retentionAt(state, now);

  // 保留率降到 20% 的时间点（从上次复习算），换算成"从今天起还有几天"
  const forgottenInDays = Math.max(
    0,
    (Math.log(1 / FORGOTTEN_RETENTION) / LN2) * stability - elapsed,
  );

  // 建议复习时间：优先尊重已有到期时间；逾期则回到今天
  const due = parseTime(state.dueAt);
  const reference = referenceTime(state);
  const suggested =
    reference === null ? now.getTime() + stability * DAY_MS : reference + stability * DAY_MS;
  const nextReviewMs =
    due !== null && due > now.getTime() ? due : Math.max(now.getTime(), suggested);

  const curve = Array.from({ length: 8 }, (_, day) => ({
    day,
    retention: clamp(Math.exp((-LN2 * (elapsed + day)) / stability), 0, 1),
  }));

  return {
    stabilityDays: round1(stability),
    retention: Math.round(retention * 100) / 100,
    forgottenInDays: round1(forgottenInDays),
    nextReviewAt: new Date(nextReviewMs).toISOString(),
    afterReviewDays: round1(stabilityAfterGoodReview(state, now)),
    curve,
    risk: riskOf(retention, state.dueAt, now),
  };
}

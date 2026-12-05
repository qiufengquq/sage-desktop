/**
 * 生成双端一致性用例：用 TS 实现（对照基准）产出期望值，
 * 供 vitest 与 cargo test 同时消费。
 *
 *   node scripts/gen-parity.mjs
 *
 * 只要 TS 侧行为变化，重新生成即可；Rust 侧若与其不一致，cargo test 会失败。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { register } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const OUT = resolve(ROOT, "tests/fixtures/parity/algorithms.json");

globalThis.__SAGE_ENV__ = {};
register("./alias-loader.mjs", pathToFileURL(`${HERE}/`));

const { scoreAnswer } = await import(pathToFileURL(resolve(ROOT, "src/lib/grading.ts")).href);
const { updateMastery } = await import(pathToFileURL(resolve(ROOT, "src/lib/algorithms/mastery.ts")).href);
const { scheduleNext } = await import(pathToFileURL(resolve(ROOT, "src/lib/algorithms/srs.ts")).href);
const { levelFromXp, xpForReview } = await import(pathToFileURL(resolve(ROOT, "src/lib/algorithms/xp.ts")).href);
const { selectExercises } = await import(pathToFileURL(resolve(ROOT, "src/lib/algorithms/selection.ts")).href);

/* -------------------------------- 判分用例 -------------------------------- */

const gradingCases = [
  {
    kind: "word-match",
    payload: { pairs: [{ id: "p1", left: "apple", right: "苹果" }, { id: "p2", left: "banana", right: "香蕉" }] },
    value: { apple: "苹果", banana: "香蕉" },
  },
  {
    kind: "word-match",
    payload: { pairs: [{ id: "p1", left: "apple", right: "苹果" }, { id: "p2", left: "banana", right: "香蕉" }] },
    value: { apple: "苹果", banana: "苹果" },
  },
  {
    kind: "multiple-choice",
    payload: { stem: "选一个", options: [{ id: "a", label: "苹果", correct: true }, { id: "b", label: "香蕉", correct: false }] },
    value: "b",
  },
  {
    kind: "multiple-choice",
    payload: { stem: "选一个", options: [{ id: "a", label: "苹果", correct: true }] },
    value: "苹果",
  },
  {
    kind: "cloze",
    payload: { sentence: "I ___ tea", options: [{ id: "a", label: "drink", correct: true }], answer: "drink" },
    value: "drink",
  },
  { kind: "spelling", payload: { definition: "苹果", answer: "apple", hint: "a____" }, value: "Apple" },
  { kind: "spelling", payload: { definition: "苹果", answer: "apple", hint: "a____" }, value: "appl" },
  { kind: "dictation", payload: { audioText: "good morning", answer: "good morning", hint: "" }, value: "good mornin" },
  {
    kind: "translate",
    payload: { source: "我喜欢茶", sourceLang: "zh", targetLang: "en", answer: "I like tea", references: ["I love tea"] },
    value: "I like tea",
  },
  {
    kind: "translate",
    payload: { source: "我喜欢茶", sourceLang: "zh", targetLang: "en", answer: "I like tea", references: ["I love tea"] },
    value: "I like coffee",
  },
  {
    kind: "sentence-order",
    payload: { tokens: ["tea", "I", "like"], answer: ["I", "like", "tea"] },
    value: ["I", "like", "tea"],
  },
  {
    kind: "sentence-order",
    payload: { tokens: ["tea", "I", "like"], answer: ["I", "like", "tea"] },
    value: ["I", "tea", "like"],
  },
  {
    kind: "error-correction",
    payload: { wrong: "He go to school", answer: "He goes to school", errorTag: "subject-verb-agreement" },
    value: "He goes to school",
  },
  {
    kind: "rewrite",
    payload: { source: "The book was read by me", instruction: "改成主动语态", answer: "I read the book", references: [] },
    value: "I read the book",
  },
  {
    kind: "shadowing",
    payload: { text: "I would like a cup of tea", translation: "我想要一杯茶", chunks: [], targetSeconds: 4 },
    value: "I would like a cup of tea",
  },
  {
    kind: "shadowing",
    payload: { text: "I would like a cup of tea", translation: "我想要一杯茶", chunks: [], targetSeconds: 4 },
    value: "",
  },
  {
    kind: "roleplay",
    payload: {
      scenario: "点单",
      turns: [
        { id: "t1", speaker: "ai", en: "Hi", zh: "嗨" },
        { id: "t2", speaker: "user", en: "A tea please", zh: "一杯茶", expected: ["tea"] },
        { id: "t3", speaker: "user", en: "Thanks", zh: "谢谢", expected: ["thank"] },
      ],
    },
    value: { t2: "A tea please", t3: "Thanks" },
  },
];

const grading = gradingCases.map((item) => {
  // scoreAnswer 读的是"摊平后的题目"，payload 需要展开到顶层
  const outcome = scoreAnswer({ ...item.payload, kind: item.kind }, item.value);
  return { ...item, expect: { correct: outcome.correct, partial: outcome.partial } };
});

/* ------------------------------- 掌握度用例 ------------------------------- */

const masterySnapshots = [
  { mastery: 0, strength: 0, state: "new", reviewCount: 0, lapseCount: 0, lastReviewedAt: "2026-11-13T00:00:00.000Z" },
  { mastery: 42.5, strength: 0.35, state: "reviewing", reviewCount: 4, lapseCount: 1, lastReviewedAt: "2026-11-13T00:00:00.000Z" },
  { mastery: 85, strength: 0.8, state: "mastered", reviewCount: 9, lapseCount: 0, lastReviewedAt: "2026-09-01T00:00:00.000Z" },
  { mastery: 60, strength: 0.5, state: "learning", reviewCount: 2, lapseCount: 0, lastReviewedAt: null },
];

const masteryInputs = [
  { partial: 1, difficulty: 3, now: "2026-11-14T00:00:00.000Z" },
  { partial: 0.75, difficulty: 5, now: "2026-11-14T00:00:00.000Z" },
  { partial: 0.4, difficulty: 2, now: "2026-12-20T00:00:00.000Z" },
  { partial: 0, difficulty: 3, now: "2026-11-14T00:00:00.000Z" },
];

const mastery = [];
for (const snapshot of masterySnapshots) {
  for (const input of masteryInputs) {
    const update = updateMastery({
      snapshot,
      partialScore: input.partial,
      difficulty: input.difficulty,
      now: new Date(input.now),
    });
    mastery.push({
      snapshot,
      partialScore: input.partial,
      difficulty: input.difficulty,
      now: input.now,
      expect: {
        previous: update.previous,
        next: update.next,
        delta: update.delta,
        strength: update.strength,
        state: update.state,
        reviewCount: update.reviewCount,
        lapseCount: update.lapseCount,
        lapsed: update.lapsed,
      },
    });
  }
}

/* ------------------------------- 调度用例 -------------------------------- */

const srsStates = [
  { ease: 2.5, intervalDays: 0, repetition: 0, lapseCount: 0 },
  { ease: 2.5, intervalDays: 1, repetition: 1, lapseCount: 0 },
  { ease: 2.5, intervalDays: 10, repetition: 3, lapseCount: 1 },
  { ease: 2.8, intervalDays: 170, repetition: 6, lapseCount: 0 },
];

const srs = [];
for (const state of srsStates) {
  for (const rating of ["again", "hard", "good", "easy"]) {
    const outcome = scheduleNext(state, rating, new Date("2026-11-14T08:30:00.000Z"));
    srs.push({
      state,
      rating,
      now: "2026-11-14T08:30:00.000Z",
      expect: {
        ease: outcome.ease,
        intervalDays: outcome.intervalDays,
        repetition: outcome.repetition,
        lapseCount: outcome.lapseCount,
        dueAt: outcome.dueAt,
      },
    });
  }
}

/* --------------------------------- 经验 ---------------------------------- */

const xp = [0, 120, 499, 500, 1059, 1060, 5000].map((total) => ({
  total,
  expect: levelFromXp(total),
}));

const reviewXp = ["again", "hard", "good", "easy"].map((rating) => ({
  rating,
  expect: xpForReview(rating),
}));

/* --------------------------------- 取题 ---------------------------------- */

const selectionPool = [
  { id: "ex_1", kind: "spelling", difficulty: 1, prompt: { instruction: "a" }, entityIds: [], explanation: "", xp: 5, tags: [], answer: "a" },
  { id: "ex_2", kind: "spelling", difficulty: 3, prompt: { instruction: "b" }, entityIds: [], explanation: "", xp: 5, tags: [], answer: "b" },
  { id: "ex_3", kind: "spelling", difficulty: 3, prompt: { instruction: "c" }, entityIds: [], explanation: "", xp: 5, tags: [], answer: "c" },
  { id: "ex_4", kind: "spelling", difficulty: 5, prompt: { instruction: "d" }, entityIds: [], explanation: "", xp: 5, tags: [], answer: "d" },
];

const selectionCases = [
  { targetDifficulty: 3, count: 2, seenAt: {} },
  { targetDifficulty: 3, count: 2, seenAt: { ex_2: new Date("2026-11-13T12:00:00.000Z").getTime() } },
  { targetDifficulty: 5, count: 4, seenAt: { ex_4: new Date("2026-11-01T12:00:00.000Z").getTime() } },
];

const selection = selectionCases.map((item) => {
  const seenAt = new Map(Object.entries(item.seenAt));
  const picked = selectExercises({
    pool: selectionPool,
    count: item.count,
    targetDifficulty: item.targetDifficulty,
    seenAt,
    now: new Date("2026-11-14T12:00:00.000Z"),
  });
  return {
    pool: selectionPool.map((exercise) => ({ id: exercise.id, difficulty: exercise.difficulty })),
    targetDifficulty: item.targetDifficulty,
    count: item.count,
    seenAt: item.seenAt,
    now: "2026-11-14T12:00:00.000Z",
    expectIds: picked.map((exercise) => exercise.id),
  };
});

const { buildAbilityProfile } = await import(
  pathToFileURL(resolve(ROOT, "src/lib/algorithms/ability.ts")).href
);
const { generatePlan } = await import(
  pathToFileURL(resolve(ROOT, "src/lib/algorithms/planner.ts")).href
);
const {
  buildDailyStats,
  computeStreak,
  totalsFrom,
  weeklyFrom,
  timeBuckets,
  masteryTrendOf,
  forgettingCurveOf,
  masteryBreakdown,
} = await import(pathToFileURL(resolve(ROOT, "src/lib/algorithms/stats.ts")).href);

/* -------------------------------- 能力画像 -------------------------------- */

function entityState(entityId, kind, mastery, extra = {}) {
  return {
    entityId,
    kind,
    mastery,
    strength: extra.strength ?? 0.4,
    state: extra.state ?? "reviewing",
    reviewCount: 2,
    lapseCount: 0,
    ease: 2.5,
    repetition: 1,
    intervalDays: 1,
    dueAt: null,
    lastReviewedAt: null,
    updatedAt: "2026-11-14T00:00:00.000Z",
  };
}

const abilityCaseInputs = [
  {
    targetLevel: "B2",
    assessments: [],
    training: [],
    states: [],
    now: "2026-11-14T08:00:00.000Z",
  },
  {
    targetLevel: "B2",
    assessments: [
      { id: "aa_vocab", moduleId: "vocabulary", score: 80, finishedAt: "2026-11-10T08:00:00.000Z" },
      { id: "aa_vocab_old", moduleId: "vocabulary", score: 60, finishedAt: "2026-11-01T08:00:00.000Z" },
      { id: "aa_grammar", moduleId: "grammar", score: 74, finishedAt: "2026-11-12T08:00:00.000Z" },
      { id: "aa_speaking", moduleId: "speaking", score: 68, finishedAt: "2026-11-13T08:00:00.000Z" },
    ],
    training: [
      { kind: "dictation", correct: 12, total: 14 },
      { kind: "shadowing", correct: 8, total: 10 },
      { kind: "cloze", correct: 9, total: 12 },
      { kind: "translate", correct: 6, total: 8 },
      { kind: "rewrite", correct: 7, total: 10 },
      { kind: "roleplay", correct: 5, total: 6 },
    ],
    states: [
      entityState("w_1", "word", 60, { strength: 0.6 }),
      entityState("p_1", "phrase", 80, { strength: 0.6 }),
      entityState("g_1", "grammar", 55, { strength: 0.4, state: "lapsed" }),
    ],
    now: "2026-11-14T08:00:00.000Z",
  },
  {
    targetLevel: "C1",
    assessments: [],
    training: [{ kind: "dictation", correct: 2, total: 2 }],
    states: [entityState("w_2", "word", 30)],
    now: "2026-11-14T08:00:00.000Z",
  },
];

const ability = abilityCaseInputs.map((item) => {
  const trainingAttempts = item.training.map((bucket) => ({
    perKind: [bucket],
  }));
  const states = Object.fromEntries(item.states.map((state) => [state.entityId, state]));
  const profile = buildAbilityProfile({
    profile: { targetLevel: item.targetLevel },
    assessmentAttempts: item.assessments,
    trainingAttempts,
    states,
    now: new Date(item.now),
  });
  return { input: item, expect: profile };
});

const fullAbility = ability[1].expect;

/* --------------------------------- 统计 ---------------------------------- */

const statsAttempt = (startedAt, finishedAt, track, minutes, xp, correct, total) => ({
  id: `s_${finishedAt}`,
  submissionId: `sub_${finishedAt}`,
  sessionId: `s_${finishedAt}`,
  kind: "multiple-choice",
  track,
  title: "训练",
  difficulty: 3,
  minutes,
  durationMs: minutes * 60_000,
  score: correct,
  maxScore: total,
  accuracy: Math.round((correct / total) * 100),
  xp,
  perKind: [],
  answers: Array.from({ length: total }, (_, index) => ({ correct: index < correct })),
  entityIds: [],
  startedAt,
  finishedAt,
});

const statsAttempts = [
  statsAttempt("2026-11-10T08:10:00.000Z", "2026-11-10T08:30:00.000Z", "vocabulary", 12, 30, 6, 7),
  statsAttempt("2026-11-12T19:40:00.000Z", "2026-11-12T20:00:00.000Z", "grammar", 20, 45, 8, 10),
  statsAttempt("2026-11-13T22:05:00.000Z", "2026-11-13T22:13:00.000Z", "speaking", 8, 20, 3, 4),
  statsAttempt("2026-11-14T07:15:00.000Z", "2026-11-14T07:21:00.000Z", "speaking", 6, 15, 5, 5),
];

const statsReviews = [
  { id: "r_1", entityId: "w_1", rating: "good", prevDueAt: null, nextDueAt: "2026-11-15T00:00:00.000Z", prevIntervalDays: 1, nextIntervalDays: 2, ease: 2.5, masteryBefore: 60, masteryAfter: 66, xp: 8, at: "2026-11-11T09:05:00.000Z" },
  { id: "r_2", entityId: "g_1", rating: "again", prevDueAt: null, nextDueAt: "2026-11-12T10:00:00.000Z", prevIntervalDays: 1, nextIntervalDays: 1, ease: 2.3, masteryBefore: 55, masteryAfter: 52, xp: 2, at: "2026-11-12T10:00:00.000Z" },
  { id: "r_3", entityId: "w_2", rating: "easy", prevDueAt: null, nextDueAt: "2026-11-20T00:00:00.000Z", prevIntervalDays: 2, nextIntervalDays: 4, ease: 2.7, masteryBefore: 66, masteryAfter: 70, xp: 10, at: "2026-11-14T21:30:00.000Z" },
];

const statsStates = [
  entityState("w_1", "word", 70, { strength: 0.6 }),
  entityState("p_1", "phrase", 40, { strength: 0.2, state: "learning" }),
  entityState("g_1", "grammar", 55, { strength: 0.4, state: "lapsed" }),
  entityState("g_2", "grammar", 80, { strength: 0.7, state: "mastered" }),
];

const statsEvents = [
  { id: "e_1", entityId: "p_1", kind: "phrase", before: 40, after: 38, source: "training", refId: "s_1", at: "2026-11-12T12:00:00.000Z" },
  { id: "e_2", entityId: "w_1", kind: "word", before: 60, after: 66, source: "training", refId: "s_2", at: "2026-11-13T12:00:00.000Z" },
  { id: "e_3", entityId: "g_1", kind: "grammar", before: 55, after: 60, source: "review", refId: "r_2", at: "2026-11-14T12:00:00.000Z" },
  { id: "e_4", entityId: "w_1", kind: "word", before: 66, after: 70, source: "review", refId: "r_3", at: "2026-11-14T12:00:00.000Z" },
];

const statsNow = new Date("2026-11-14T12:00:00.000Z");
const statsToday = "2026-11-14";
const statsOffset = 0;
const statsStateMap = Object.fromEntries(statsStates.map((state) => [state.entityId, state]));
const daily = buildDailyStats({
  attempts: statsAttempts,
  reviewLogs: statsReviews,
  days: 7,
  now: statsNow,
  offsetMinutes: statsOffset,
});
const trendOf = (kind) =>
  masteryTrendOf({
    kind,
    states: statsStateMap,
    events: statsEvents,
    attempts: statsAttempts,
    days: 7,
    now: statsNow,
    offsetMinutes: statsOffset,
  });

const statsCases = [
  {
    today: statsToday,
    offsetMinutes: statsOffset,
    days: 7,
    attempts: statsAttempts.map(({ startedAt, finishedAt, track, minutes, xp, score, maxScore }) => ({
      startedAt,
      finishedAt,
      track,
      minutes,
      xp,
      correct: score,
      items: maxScore,
    })),
    reviews: statsReviews.map(({ at, xp, entityId, rating }) => ({
      at,
      xp,
      entityId,
      rating,
      entityKind: entityId.startsWith("g_") ? "grammar" : "word",
    })),
    states: statsStates,
    events: statsEvents,
    expect: {
      daily,
      streak: computeStreak(daily),
      totals: totalsFrom(daily),
      weekly: weeklyFrom(daily, statsNow, statsOffset),
      timeBuckets: timeBuckets(statsAttempts, statsReviews, statsOffset),
      trends: {
        vocabulary: trendOf("vocabulary"),
        grammar: trendOf("grammar"),
        speaking: trendOf("speaking"),
      },
      forgettingCurve: forgettingCurveOf(statsStates),
      masteryBreakdown: masteryBreakdown(statsStates),
    },
  },
];

/* --------------------------------- 计划 ---------------------------------- */

function planCase({ level, dailyMinutes, weeklyDays, dueCount, recentAccuracy, difficultyOverride }) {
  const now = new Date("2026-11-14T09:00:00.000Z");
  const profile = {
    id: "u_local_01",
    displayName: "学习者",
    handle: "@local",
    joinedAt: "2026-01-01T00:00:00.000Z",
    level,
    targetLevel: "B2",
    goal: "exam",
    dailyMinutes,
    weeklyDays,
    timezone: "Asia/Shanghai",
  };
  const input = {
    level,
    dailyMinutes,
    weeklyDays,
    ability: fullAbility,
    dueCount,
    recentAccuracy,
    weeklyMinutes: 120,
    weeklyActiveDays: 4,
    weeklyNewMastered: 6,
    weeklyGrammarCorrect: 22,
    difficultyOverride,
  };
  const plan = generatePlan({
    profile,
    ability: fullAbility,
    states: statsStateMap,
    dueCount,
    recentAccuracy,
    weeklyMinutes: 120,
    weeklyActiveDays: 4,
    weeklyNewMastered: 6,
    weeklyGrammarCorrect: 22,
    difficultyOverride,
    generatedBy: "regenerate",
    now,
  });
  const expect = {
    items: plan.today.items.map((item) => ({
      title: item.title,
      activity: item.activity,
      minutes: item.minutes,
      xp: item.xp,
      reason: item.reason,
      action:
        item.action.type === "training"
          ? { type: "training", kind: item.action.kind, track: item.action.track }
          : { type: item.action.type },
    })),
    weeklyGoals: plan.weeklyGoals.map(({ label, target, current, unit }) => ({ label, target, current, unit })),
    difficulty: plan.difficulty,
    focus: plan.today.focus,
    todayMinutes: plan.today.minutes,
    completion: plan.completion,
  };
  return { input, expect };
}

const planner = [
  planCase({ level: "B1", dailyMinutes: 40, weeklyDays: 6, dueCount: 3, recentAccuracy: 78, difficultyOverride: null }),
  planCase({ level: "B2", dailyMinutes: 90, weeklyDays: 5, dueCount: 0, recentAccuracy: 90, difficultyOverride: null }),
  planCase({ level: "B1", dailyMinutes: 30, weeklyDays: 4, dueCount: 20, recentAccuracy: 60, difficultyOverride: 3.7 }),
];

const fixture = { grading, mastery, srs, xp, reviewXp, selection, ability, stats: statsCases, planner };


mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(fixture, null, 2)}\n`, "utf8");

console.log(
  `[parity] 已生成 ${OUT}\n[parity] grading=${grading.length} mastery=${mastery.length} srs=${srs.length} xp=${xp.length} selection=${selection.length} ability=${ability.length} stats=${statsCases.length} planner=${planner.length}`,
);

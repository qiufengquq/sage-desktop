import { describe, expect, it } from "vitest";
import type { DashboardData, KnowledgeSummary, LearningRecord, LearnerProfile } from "@/types";
import { buildLearnerProfile } from "@/lib/ai/learner-profile";
import { builtInLearningModels } from "@/services/mock/engine";

const NOW = new Date("2026-12-06T12:00:00.000Z");
const DAY = 86_400_000;

function record(overrides: Partial<LearningRecord>): LearningRecord {
  return {
    id: "r1",
    activity: "vocabulary",
    title: "单词复习",
    minutes: 8,
    items: 10,
    correct: 7,
    xp: 12,
    occurredAt: "2026-12-05T10:00:00.000Z",
    entityIds: [],
    ...overrides,
  };
}

function dashboard(overrides: Partial<DashboardData> = {}): DashboardData {
  return {
    snapshot: {
      today: { minutes: 25, goalMinutes: 40, items: 12, accuracy: 72, xp: 30 },
      streak: { current: 5, longest: 9, recent: [] },
      totals: {
        minutes: 300,
        words: 18,
        masteredWords: 6,
        grammarPoints: 10,
        masteredGrammar: 3,
        days: 12,
      },
      mastery: {
        vocabulary: { mastered: 6, reviewing: 5, learning: 4, new: 3, lapsed: 1 },
        grammar: { mastered: 3, reviewing: 4, learning: 2, new: 1, lapsed: 2 },
      },
      vocabularyAccuracy: 72,
      grammarAccuracy: 64,
    },
    tasks: [],
    reviewTasks: [],
    recentRecords: [
      record({ id: "a", activity: "vocabulary", title: "单词连线", items: 10, correct: 7 }),
      record({ id: "b", activity: "vocabulary", title: "拼写训练", items: 8, correct: 6 }),
      record({ id: "c", activity: "grammar", title: "语法填空", items: 10, correct: 7 }),
      record({ id: "d", activity: "vocabulary", title: "例句填空", items: 8, correct: 5 }),
      record({ id: "e", activity: "vocabulary", title: "释义选择", items: 10, correct: 6 }),
    ],
    recommendation: null,
    quickStart: [],
    planCompletion: 50,
    nowProgress: 0.5,
    ...overrides,
  };
}

function summary(overrides: Partial<KnowledgeSummary>): KnowledgeSummary {
  return {
    id: "w_1",
    kind: "word",
    primary: "apple",
    secondary: "苹果",
    difficulty: 1,
    mastery: 70,
    state: "reviewing",
    tags: [],
    dueAt: null,
    ...overrides,
  };
}

const knowledge: KnowledgeSummary[] = [
  summary({
    id: "w_overdue",
    primary: "resilient",
    mastery: 30,
    state: "reviewing",
    dueAt: new Date(NOW.getTime() - 5 * DAY).toISOString(),
  }),
  summary({
    id: "g_lapsed",
    primary: "虚拟语气",
    kind: "grammar",
    mastery: 40,
    state: "lapsed",
  }),
  summary({ id: "w_mastered", primary: "apple", mastery: 92, state: "mastered" }),
  summary({ id: "w_new", primary: "fragile", mastery: 0, state: "new" }),
];

describe("学习画像", () => {
  it("连续学习会生成稳定复习者标签", () => {
    const profile = buildLearnerProfile({ dashboard: dashboard(), knowledge, now: NOW });
    expect(profile.traits.some((trait) => trait.label === "稳定复习者")).toBe(true);
    expect(profile.state.streakDays).toBe(5);
  });

  it("逾期与遗忘条目排在关注点前面，并给出原因", () => {
    const profile = buildLearnerProfile({ dashboard: dashboard(), knowledge, now: NOW });
    expect(profile.focus.length).toBeGreaterThanOrEqual(2);
    expect(profile.focus[0].entityId).toBe("w_overdue");
    expect(profile.focus[0].reason).toContain("逾期");
    expect(profile.focus.some((item) => item.entityId === "g_lapsed")).toBe(true);
  });

  it("今日未达目标时建议补缺口，并复用模型的专注时长", () => {
    const profile = buildLearnerProfile({
      dashboard: dashboard(),
      knowledge,
      model: builtInLearningModels[0],
      now: NOW,
    });
    const hint = profile.suggestions.find((item) => item.title === "补上今天的缺口");
    expect(hint?.detail).toContain("还差 15 分钟");
    expect(hint?.detail).toContain("25 分钟");
  });

  it("近期没有输出型练习时会建议增加输出", () => {
    const profile = buildLearnerProfile({ dashboard: dashboard(), knowledge, now: NOW });
    expect(profile.state.outputRatio).toBe(0);
    expect(profile.suggestions.some((item) => item.title === "增加一点输出")).toBe(true);
  });

  it("输出型占比高时打上偏输出标签", () => {
    const records = [
      record({ id: "s1", activity: "speaking", title: "影子跟读", items: 5, correct: 4 }),
      record({ id: "s2", activity: "speaking", title: "情景对话", items: 5, correct: 4 }),
      record({ id: "s3", activity: "vocabulary", title: "单词复习", items: 5, correct: 3 }),
    ];
    const profile = buildLearnerProfile({
      dashboard: dashboard({ recentRecords: records }),
      knowledge,
      now: NOW,
    });
    expect(profile.state.outputRatio).toBeGreaterThanOrEqual(0.6);
    expect(profile.traits.some((trait) => trait.label === "偏输出")).toBe(true);
  });

  it("空数据也能给出兜底画像，不会抛错", () => {
    const empty = dashboard({
      recentRecords: [],
      snapshot: {
        ...dashboard().snapshot,
        today: { minutes: 0, goalMinutes: 40, items: 0, accuracy: 0, xp: 0 },
        streak: { current: 0, longest: 0, recent: [] },
      },
    });

    const profile: LearnerProfile = buildLearnerProfile({
      dashboard: empty,
      knowledge: [],
      now: NOW,
    });
    expect(profile.traits.length).toBeGreaterThan(0);
    expect(profile.focus).toEqual([]);
    expect(profile.suggestions.length).toBeGreaterThan(0);
    expect(profile.summary.length).toBeGreaterThan(0);
  });

  it("简报包含 AI 回答所需的关键数字", () => {
    const profile = buildLearnerProfile({ dashboard: dashboard(), knowledge, now: NOW });
    expect(profile.summary).toContain("连续 5 天");
    expect(profile.summary).toContain("25/40 分钟");
    expect(profile.summary).toContain("resilient");
  });
});

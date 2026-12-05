import type {
  DashboardData,
  KnowledgeSummary,
  LearningModel,
  LearningRecord,
  LearnerFocus,
  LearnerLoad,
  LearnerMomentum,
  LearnerProfile,
  LearnerSuggestion,
  LearnerTrait,
} from "@/types";

/**
 * 学情分析：把"已经发生的学习事实"压成一份可解释的画像。
 *
 * 三个约束：
 * 1. 不新增数据源：只读首页快照、最近记录与知识库摘要；
 * 2. 不落库：画像随数据实时变化，避免与训练/复习事件双写；
 * 3. 每个判断都带证据（连续天数、占比、逾期天数），便于用户核对。
 *
 * 关注点带 entityId，界面可以直接路由到知识库详情。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 输出型练习的关键词：训练记录只带 activity，标题里才有题型 */
const OUTPUT_HINTS = ["口语", "跟读", "翻译", "改写", "情景", "对话", "复述"];

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function accuracyOf(record: LearningRecord): number {
  return record.items > 0 ? record.correct / record.items : 0;
}

function isOutput(record: LearningRecord): boolean {
  return record.activity === "speaking" || OUTPUT_HINTS.some((hint) => record.title.includes(hint));
}

export interface LearnerProfileInput {
  dashboard: DashboardData;
  knowledge: KnowledgeSummary[];
  /** 当前学习模型：用于把"缺口分钟数"换算成专注块 */
  model?: LearningModel | null;
  now?: Date;
}

export function buildLearnerProfile({
  dashboard,
  knowledge,
  model,
  now = new Date(),
}: LearnerProfileInput): LearnerProfile {
  const today = dashboard.snapshot.today;
  const goalMinutes = Math.max(1, today.goalMinutes);
  const ratio = today.minutes / goalMinutes;
  const load: LearnerLoad = ratio < 0.5 ? "light" : ratio < 1 ? "steady" : "full";

  const dueItems = knowledge.filter(
    (item) => item.dueAt !== null && Date.parse(item.dueAt) <= now.getTime(),
  );
  const overdueItems = knowledge.filter(
    (item) => item.dueAt !== null && now.getTime() - Date.parse(item.dueAt) > DAY_MS,
  );
  const mastered = knowledge.filter((item) => item.state === "mastered");
  const lapsed = knowledge.filter((item) => item.state === "lapsed");

  const recent = dashboard.recentRecords.slice(0, 6);
  const half = Math.floor(recent.length / 2);
  const newer = recent.slice(0, half).map(accuracyOf);
  const older = recent.slice(half, half * 2).map(accuracyOf);
  const momentum: LearnerMomentum =
    older.length === 0
      ? "flat"
      : average(newer) > average(older) + 0.03
        ? "up"
        : average(newer) < average(older) - 0.03
          ? "down"
          : "flat";

  const outputRatio =
    dashboard.recentRecords.length === 0
      ? 0
      : dashboard.recentRecords.filter(isOutput).length / dashboard.recentRecords.length;
  const masteredRatio = knowledge.length === 0 ? 0 : mastered.length / knowledge.length;

  const streakDays = dashboard.snapshot.streak.current;

  /* ------------------------------- 性格标签 ------------------------------- */

  const traits: LearnerTrait[] = [];
  if (streakDays >= 3) {
    traits.push({
      id: "steady",
      label: "稳定复习者",
      evidence: `连续 ${streakDays} 天有学习记录`,
      score: Math.min(1, 0.55 + streakDays / 40),
    });
  }
  if (ratio >= 1 && today.items >= 8) {
    traits.push({
      id: "sprint",
      label: "冲刺型",
      evidence: `今日 ${today.minutes} 分钟 / ${today.items} 题，已超出目标`,
      score: 0.78,
    });
  }
  if (today.minutes > 0 && ratio < 0.5) {
    traits.push({
      id: "fragment",
      label: "碎片时间型",
      evidence: `今日 ${today.minutes} 分钟，靠短时段推进`,
      score: 0.66,
    });
  }
  if (outputRatio >= 0.4) {
    traits.push({
      id: "output",
      label: "偏输出",
      evidence: `近期 ${Math.round(outputRatio * 100)}% 的练习是口语/翻译类`,
      score: 0.8,
    });
  } else if (dashboard.recentRecords.length >= 3 && outputRatio <= 0.1) {
    traits.push({
      id: "input",
      label: "偏输入",
      evidence: "近期以词汇与语法输入为主",
      score: 0.72,
    });
  }
  if (masteredRatio >= 0.4) {
    traits.push({
      id: "solid",
      label: "基础扎实",
      evidence: `${mastered.length} 个条目已掌握`,
      score: 0.62,
    });
  }
  if (lapsed.length >= 3) {
    traits.push({
      id: "atRisk",
      label: "需要降载",
      evidence: `${lapsed.length} 个条目处于遗忘状态`,
      score: 0.85,
    });
  }
  if (momentum === "down") {
    traits.push({
      id: "declining",
      label: "近期波动",
      evidence: "最近几次正确率低于此前",
      score: 0.6,
    });
  }
  if (traits.length === 0) {
    traits.push({
      id: "balance",
      label: "节奏均衡",
      evidence: "暂时没有突出的偏向",
      score: 0.4,
    });
  }
  traits.sort((left, right) => right.score - left.score);

  /* ------------------------------- 关注点 -------------------------------- */

  const focus: LearnerFocus[] = knowledge
    .map((item): LearnerFocus | null => {
      const dueMs = item.dueAt === null ? null : Date.parse(item.dueAt);
      const overdueDays =
        dueMs !== null && dueMs <= now.getTime()
          ? Math.floor((now.getTime() - dueMs) / DAY_MS)
          : 0;
      const isLapsed = item.state === "lapsed";
      const weak = item.state !== "new" && item.mastery < 45;
      if (overdueDays === 0 && !isLapsed && !weak) return null;

      const reason = isLapsed
        ? "上次复习标记为遗忘"
        : overdueDays > 0
          ? `已逾期 ${overdueDays} 天`
          : `掌握度 ${Math.round(item.mastery)} 分`;
      const urgency =
        overdueDays * 2 +
        (isLapsed ? 12 : 0) +
        Math.max(0, 45 - item.mastery) * 0.4 +
        (item.kind === "grammar" ? 1.5 : 0);

      return {
        entityId: item.id,
        label: item.primary,
        kind: item.kind,
        mastery: item.mastery,
        dueAt: item.dueAt,
        reason,
        urgency: Math.round(urgency * 10) / 10,
      };
    })
    .filter((item): item is LearnerFocus => item !== null)
    .sort((left, right) => right.urgency - left.urgency)
    .slice(0, 4);

  /* -------------------------------- 建议 --------------------------------- */

  const suggestions: LearnerSuggestion[] = [];
  if (dueItems.length > 0) {
    suggestions.push({
      title: "先清到期队列",
      detail: `${dueItems.length} 条已到期，其中 ${overdueItems.length} 条逾期；先复习，再加新词。`,
    });
  }
  if (ratio < 1 && today.minutes > 0) {
    suggestions.push({
      title: "补上今天的缺口",
      detail: `还差 ${Math.max(0, goalMinutes - today.minutes)} 分钟，用一个 ${
        model?.focusMinutes ?? 15
      } 分钟的专注块即可。`,
    });
  }
  if (outputRatio < 0.2) {
    suggestions.push({
      title: "增加一点输出",
      detail: "近期几乎没有口语或翻译练习，安排一次短输出能把被动词变成主动词。",
    });
  }
  if (lapsed.length >= 3) {
    suggestions.push({
      title: "下调新词比例",
      detail: `${lapsed.length} 条处于遗忘状态，先把复习做稳，再增加新内容。`,
    });
  }
  if (suggestions.length === 0) {
    suggestions.push({
      title: "保持当前节奏",
      detail: "状态平稳，按计划推进即可；把最容易忘的几条放进今天的复习队列。",
    });
  }

  /* -------------------------------- 简报 --------------------------------- */

  const traitText = traits
    .slice(0, 3)
    .map((trait) => trait.label)
    .join("、");
  const focusText =
    focus
      .slice(0, 3)
      .map((item) => `${item.label}（${item.reason}）`)
      .join("；") || "暂无明显风险条目";
  const momentumText =
    momentum === "up" ? "上升" : momentum === "down" ? "下降" : "持平";

  const summary = `学习画像：${traitText}。连续 ${streakDays} 天，今日 ${today.minutes}/${goalMinutes} 分钟，今日正确率 ${today.accuracy}%，近几次正确率${momentumText}。待关注：${focusText}。建议：${suggestions
    .slice(0, 3)
    .map((item) => item.title)
    .join("、")}。`;

  return {
    traits: traits.slice(0, 3),
    state: {
      streakDays,
      todayMinutes: today.minutes,
      goalMinutes,
      accuracy: today.accuracy,
      load,
      momentum,
      overdueCount: overdueItems.length,
      masteredRatio: Math.round(masteredRatio * 100) / 100,
      outputRatio: Math.round(outputRatio * 100) / 100,
    },
    focus,
    suggestions: suggestions.slice(0, 3),
    summary,
    generatedAt: now.toISOString(),
  };
}

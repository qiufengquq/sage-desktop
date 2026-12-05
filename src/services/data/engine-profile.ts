import type { LearningDb, UserProfile } from "@/types";

/**
 * 每日学习时长的唯一入口在"学习模型"，不在个人资料里。
 *
 * 设置页已移除独立的"学习节奏"区块：切换学习模型就等于换节奏。
 * `profile.dailyMinutes` 仍保留，作为模型缺失时的回退值（老数据、空内容包），
 * 计划生成与首页目标都通过这里取值，避免两套真相。
 */
export function effectiveProfile(db: LearningDb): UserProfile {
  const model = db.engine?.models.find((item) => item.id === db.engine.selection.modelId);
  if (!model) return db.profile;
  return { ...db.profile, dailyMinutes: model.dailyMinutes };
}

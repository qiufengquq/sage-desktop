import { useState } from "react";
import { ArrowUpRight, ChevronDown, LineChart } from "lucide-react";
import type { LearnerProfile } from "@/types";
import { KNOWLEDGE_KIND_LABEL } from "@/types/knowledge";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

const LOAD_LABEL = {
  light: "负荷偏轻",
  steady: "节奏正常",
  full: "今日达标",
} as const;

const MOMENTUM_LABEL = {
  up: "正确率上升",
  flat: "正确率持平",
  down: "正确率下滑",
} as const;

/**
 * 学情分析卡（AI 模块内置）。
 *
 * 默认收起，只露性格标签；展开后给出状态、关注点与建议。
 * 关注点可点击跳转到知识库详情，这是"分析结果直接路由到知识库"的入口。
 */
export function LearnerInsightCard({
  profile,
  onOpenKnowledge,
}: {
  profile: LearnerProfile;
  onOpenKnowledge: (entityId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const { state } = profile;

  return (
    <section aria-label="学习画像" className="rounded-md border border-line bg-surface">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 p-3 text-left"
      >
        <LineChart className="size-4 shrink-0 text-brand" />
        <span className="shrink-0 text-[13px] font-medium text-ink">学习画像</span>
        <span className="flex min-w-0 flex-wrap items-center gap-1">
          {profile.traits.slice(0, 2).map((trait) => (
            <Badge key={trait.id} variant="outline" className="font-normal">
              {trait.label}
            </Badge>
          ))}
        </span>
        <span className="ml-auto shrink-0 text-2xs text-ink-muted">{open ? "收起" : "查看"}</span>
        <ChevronDown
          className={cn("size-3.5 shrink-0 text-ink-muted transition-transform", open && "rotate-180")}
        />
      </button>

      {open && (
        <div className="space-y-3 border-t border-line p-3">
          <p className="text-2xs leading-relaxed text-ink-muted">{profile.summary}</p>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="连续" value={`${state.streakDays} 天`} />
            <Stat label="今日" value={`${state.todayMinutes}/${state.goalMinutes} 分钟`} />
            <Stat label="正确率" value={`${state.accuracy}%`} />
            <Stat label="状态" value={LOAD_LABEL[state.load]} />
          </div>

          <div>
            <p className="mb-1 text-2xs text-ink-muted">性格倾向</p>
            <ul className="space-y-1">
              {profile.traits.map((trait) => (
                <li key={trait.id} className="text-2xs leading-relaxed text-ink-soft">
                  <span className="text-ink">{trait.label}</span> · {trait.evidence}
                </li>
              ))}
            </ul>
          </div>

          {profile.focus.length > 0 && (
            <div>
              <p className="mb-1 text-2xs text-ink-muted">需要关注（点击进入知识库）</p>
              <div className="space-y-1">
                {profile.focus.map((item) => (
                  <button
                    key={item.entityId}
                    type="button"
                    onClick={() => onOpenKnowledge(item.entityId)}
                    className="flex w-full items-center gap-2 rounded-sm border border-line px-2 py-1.5 text-left transition-colors hover:border-brand/40 hover:bg-brand-tint/20"
                  >
                    <span className="truncate text-[12px] text-ink">{item.label}</span>
                    <span className="shrink-0 text-[10px] text-ink-muted">
                      {KNOWLEDGE_KIND_LABEL[item.kind]}
                    </span>
                    <span className="ml-auto shrink-0 text-2xs text-ink-muted">{item.reason}</span>
                    <ArrowUpRight className="size-3 shrink-0 text-ink-muted" />
                  </button>
                ))}
              </div>
            </div>
          )}

          <div>
            <p className="mb-1 text-2xs text-ink-muted">建议</p>
            <ul className="space-y-1">
              {profile.suggestions.map((item) => (
                <li key={item.title} className="text-2xs leading-relaxed text-ink-soft">
                  <span className="text-ink">{item.title}</span>：{item.detail}
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="font-mono">
              {MOMENTUM_LABEL[state.momentum]}
            </Badge>
            <Badge variant="outline" className="font-mono">
              已掌握 {Math.round(state.masteredRatio * 100)}%
            </Badge>
            <Badge variant="outline" className="font-mono">
              逾期 {state.overdueCount} 条
            </Badge>
          </div>
        </div>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-sm border border-line bg-sunken/30 px-2 py-1.5">
      <div className="text-[10px] text-ink-muted">{label}</div>
      <div className="mt-0.5 font-mono text-2xs text-ink-soft">{value}</div>
    </div>
  );
}

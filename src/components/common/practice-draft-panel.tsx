import { ArrowRight, Clock, Sparkles } from "lucide-react";
import type { ExerciseKind, PracticeDraft, TrainingTrack } from "@/types";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

interface PracticeDraftPanelProps {
  draft: PracticeDraft;
  /** 复用既有训练入口 */
  onStartTraining: (kind: ExerciseKind, track: TrainingTrack) => void;
  /** 复用既有复习队列 */
  onReview: () => void;
  disabled?: boolean;
  /** 单列显示：对话页等窄容器使用，避免两列被截断 */
  compact?: boolean;
}

/**
 * AI 练习草案面板。
 *
 * 只展示"从知识库挑出来的条目 + 该走哪个已有入口"，不提供任何新题目；
 * 点击"开始"后仍走 `training_start` / `review_queue`，判分与写回逻辑不变。
 */
export function PracticeDraftPanel({
  draft,
  onStartTraining,
  onReview,
  disabled = false,
  compact = false,
}: PracticeDraftPanelProps) {
  if (draft.sections.length === 0) {
    return (
      <div className="rounded-md border border-line bg-surface px-4 py-3 text-2xs text-ink-muted">
        知识库还没有可编排的内容，先添加单词、语法或句子后这里会自动生成练习草案。
      </div>
    );
  }

  return (
    <section className="rounded-md border border-line bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-ink-muted" />
          <h2 className="text-[13.5px] font-medium text-ink">AI 练习草案</h2>
          <Badge variant="outline">内容全部来自知识库</Badge>
        </div>
        <div className="flex items-center gap-1.5 text-2xs text-ink-muted">
          <span>{draft.sourceCount} 条知识</span>
          <span>·</span>
          <span>{draft.totalItems} 项练习</span>
          {draft.newWordShare > 0 && (
            <>
              <span>·</span>
              <span>新词约 {draft.newWordShare}%</span>
            </>
          )}
        </div>
      </div>

      <div className={cn("mt-3 grid grid-cols-1 gap-3", !compact && "lg:grid-cols-2")}>
        {draft.sections.map((section) => {
          const isTraining = section.entry === "training" && section.kind !== "review";
          return (
            <div key={section.id} className="rounded-md border border-line/70 bg-sunken/30 p-3">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="truncate text-[13px] font-medium text-ink">{section.title}</h3>
                    <Badge variant="brand">
                      {section.entry === "review" ? "复习" : "训练"}
                    </Badge>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-2xs leading-relaxed text-ink-muted">
                    {section.description}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="subtle"
                  disabled={disabled}
                  onClick={() => {
                    if (isTraining) {
                      onStartTraining(section.kind as ExerciseKind, section.track as TrainingTrack);
                    } else {
                      onReview();
                    }
                  }}
                >
                  {isTraining ? "开始" : "去复习"}
                  <ArrowRight />
                </Button>
              </div>

              <ul className="mt-2 space-y-1">
                {section.items.map((item) => (
                  <li key={item.entityId} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate text-2xs text-ink-soft">
                      <span className="font-medium text-ink">{item.label}</span>
                      {item.secondary && (
                        <span className="text-ink-muted"> · {item.secondary}</span>
                      )}
                    </span>
                    <Badge variant="outline" className="shrink-0">
                      {item.reason}
                    </Badge>
                  </li>
                ))}
              </ul>

              <p className="mt-2 flex items-center gap-1 text-2xs text-ink-muted">
                <Clock className="size-3" />
                {section.count} 项 · 约 {section.minutes} 分钟
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

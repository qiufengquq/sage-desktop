import { useState } from "react";
import { BookOpen } from "lucide-react";
import type { EnglishLevel } from "@/types";
import { ENGLISH_LEVELS } from "@/types/reference";
import { referenceService } from "@/services/api";
import { useQuery } from "@/hooks/use-query";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

/**
 * 英语规范库：按 CEFR 等级查看语法与核心词。
 *
 * 这是"规范模型"的可视入口：知识库扩充题目、AI 解释语法时，
 * 都以这里的等级、结构与常见错误为对照，而不是凭感觉加内容。
 */
export function ReferenceSection() {
  const overviewQuery = useQuery((options) => referenceService.getOverview(options), []);
  const entriesQuery = useQuery(
    (options) => referenceService.query({ limit: 200 }, options),
    [],
  );
  const [level, setLevel] = useState<EnglishLevel>("B1");

  const overview = overviewQuery.data;
  const grammar = (entriesQuery.data?.grammar ?? []).filter((item) => item.level === level);
  const words = (entriesQuery.data?.words ?? []).filter((item) => item.level === level);

  return (
    <section id="reference" className="scroll-mt-4">
      <div className="mb-3 flex items-start gap-2.5">
        <BookOpen className="mt-0.5 size-4 shrink-0 text-ink-muted" />
        <div>
          <h2 className="type-section-title text-ink">英语规范库</h2>
          <p className="mt-0.5 text-2xs text-ink-muted">
            按 CEFR A1–C2 分级的语法与核心词基准，知识库与 AI 讲解都以此对照。
          </p>
        </div>
      </div>

      {!overview && (
        <div className="rounded-md border border-line bg-surface p-4 text-2xs text-ink-muted">
          {overviewQuery.error ? "读取规范库失败，请重试。" : "正在读取规范库…"}
        </div>
      )}

      {overview && (
        <div className="rounded-md border border-line bg-surface p-4">
          <div className="flex flex-wrap items-center gap-2 text-2xs text-ink-muted">
            <span>
              共 <span className="font-mono text-ink-soft">{overview.grammarTotal}</span> 条语法 ·{" "}
              <span className="font-mono text-ink-soft">{overview.wordTotal}</span> 个核心词
            </span>
            <span className="text-line">|</span>
            <span className="font-mono">{overview.version}</span>
          </div>

          <div className="mt-2 flex flex-wrap gap-1">
            {overview.categories.slice(0, 8).map((item) => (
              <span
                key={item.category}
                className="rounded-full border border-line px-1.5 py-px text-[10px] text-ink-muted"
              >
                {item.category} {item.count}
              </span>
            ))}
          </div>

          <div className="mt-3 flex flex-wrap gap-1.5">
            {ENGLISH_LEVELS.map((lv) => {
              const stat = overview.levels.find((item) => item.level === lv);
              const active = level === lv;
              return (
                <button
                  key={lv}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLevel(lv)}
                  className={cn(
                    "rounded-sm border px-2 py-1 text-[11px] transition-colors",
                    active
                      ? "border-brand bg-brand-tint/25 text-brand"
                      : "border-line text-ink-muted hover:border-brand/40",
                  )}
                >
                  <span className="font-medium">{lv}</span>
                  <span className="ml-1 font-mono text-[10px]">
                    {stat?.grammarCount ?? 0}/{stat?.wordCount ?? 0}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <div>
              <h3 className="text-2xs font-medium text-ink-muted">语法 · {level}</h3>
              <ul className="mt-1.5 space-y-1.5">
                {grammar.map((item) => (
                  <li key={item.id} className="rounded-sm border border-line px-2 py-1.5">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="text-[12px] text-ink">{item.title}</span>
                      <span className="text-[10px] text-ink-muted">{item.titleEn}</span>
                      <Badge variant="outline" className="ml-auto text-[10px]">
                        {item.category}
                      </Badge>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-brand">{item.structure}</p>
                    <p className="mt-0.5 text-2xs leading-relaxed text-ink-muted">{item.summary}</p>
                    <p className="mt-0.5 text-[10px] leading-relaxed text-ink-muted">
                      常见错误：{item.pitfalls[0]}
                    </p>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <h3 className="text-2xs font-medium text-ink-muted">核心词 · {level}</h3>
              <ul className="mt-1.5 space-y-1.5">
                {words.map((item) => (
                  <li key={item.id} className="rounded-sm border border-line px-2 py-1.5">
                    <div className="flex flex-wrap items-baseline gap-2">
                      <span className="text-[12px] text-ink">{item.term}</span>
                      <span className="font-mono text-[10px] text-ink-muted">{item.phonetic}</span>
                      <Badge variant="outline" className="ml-auto text-[10px]">
                        {item.pos}
                      </Badge>
                    </div>
                    <p className="mt-0.5 text-2xs text-ink-soft">{item.meaning}</p>
                    <p className="mt-0.5 text-[10px] leading-relaxed text-ink-muted">
                      {item.example} {item.exampleZh}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

import { Link } from "react-router";
import { ArrowUpRight } from "lucide-react";
import type { NavItem } from "@/components/layout/nav-config";
import { cn } from "@/lib/utils";

/**
 * 页面内的模块入口卡片。
 * 主导航只保留四个主入口，归档进首页 / 知识库的页面通过它在页面内部进入。
 */
export function ModuleLinks({
  title,
  description,
  modules,
  columns = 3,
}: {
  title: string;
  description?: string;
  modules: NavItem[];
  columns?: 2 | 3;
}) {
  return (
    <section>
      <div className="mb-3.5">
        <h2 className="type-section-title text-ink">{title}</h2>
        {description && <p className="mt-0.5 text-[12.5px] text-ink-muted">{description}</p>}
      </div>
      <div className={cn("grid gap-3", columns === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3")}>
        {modules.map((module) => {
          const Icon = module.icon;
          return (
            <Link
              key={module.id}
              to={module.path}
              className="group flex items-start gap-3 rounded-md border border-line bg-surface p-4 transition-colors hover:border-line-strong hover:bg-raised"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-brand-tint text-brand">
                <Icon className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1 text-[13.5px] font-medium text-ink">
                  {module.label}
                  <ArrowUpRight className="size-3.5 text-ink-muted transition-transform duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </span>
                <span className="mt-0.5 block text-2xs text-ink-muted">{module.description}</span>
              </span>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

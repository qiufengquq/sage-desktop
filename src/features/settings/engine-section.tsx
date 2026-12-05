import { useState } from "react";
import { Brain, Check, Loader2, Trash2, UserRound } from "lucide-react";
import { toast } from "sonner";
import type { EngineKind, LearningModel, Persona } from "@/types";
import { PERSONA_TONE_LABEL } from "@/types/engine";
import { engineService } from "@/services/api";
import { cadenceSummary } from "@/lib/ai/persona";
import { useQuery } from "@/hooks/use-query";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { EngineImportDialog } from "./engine-import-dialog";

/**
 * 学习引擎设置：学习模型 / AI 人设。
 *
 * 学习方法不在这里配置：它由 AI 按用户当前的需求与场景自动选择
 * （见 `src/lib/ai/method-picker.ts`），界面上只展示"本次用了什么方法"。
 *
 * 交互刻意保持"点卡片就是切换"：不弹二级菜单，也不需要点保存。
 * 内置项标记"系统默认"，导入项可以删除；删除当前选中项时服务层会自动
 * 回退到系统默认，界面不会出现空选择。
 */
export function EngineSection() {
  const query = useQuery((options) => engineService.getSnapshot(options), []);
  const engine = query.data;

  const [busy, setBusy] = useState<EngineKind | null>(null);
  const [importKind, setImportKind] = useState<EngineKind | null>(null);

  const activate = async (kind: EngineKind, id: string) => {
    setBusy(kind);
    const response = await engineService.activate(kind, id);
    setBusy(null);
    if (!response.ok) {
      toast.error("切换没有完成", { description: response.error.message });
    }
  };

  const remove = async (kind: EngineKind, id: string) => {
    setBusy(kind);
    const response = await engineService.removeEntry(kind, id);
    setBusy(null);
    if (response.ok) {
      toast.success("已移除自定义项");
    } else {
      toast.error("无法移除", { description: response.error.message });
    }
  };

  const selection = engine?.selection;

  return (
    <>
      <section id="engine" className="scroll-mt-4">
        <div className="mb-3 flex items-start gap-2.5">
          <Brain className="mt-0.5 size-4 shrink-0 text-ink-muted" />
          <div>
            <h2 className="type-section-title text-ink">学习引擎</h2>
            <p className="mt-0.5 text-2xs text-ink-muted">
              模型控制节奏与配比，人设决定 AI 的语气；具体的学习方法由 AI 在对话中按你的需求自动选择。
            </p>
          </div>
        </div>

        {!engine && (
          <div className="rounded-md border border-line bg-surface p-4 text-2xs text-ink-muted">
            {query.error ? "读取学习引擎失败，请重试。" : "正在读取学习引擎…"}
          </div>
        )}

        {engine && (
          <div className="space-y-5 rounded-md border border-line bg-surface p-4">
            {/* 学习模型 */}
            <div>
              <GroupHeader
                title="学习模型"
                description="模型里的时长与比例会成为计划与 AI 建议的依据"
                onImport={() => setImportKind("model")}
              />
              <div className="grid gap-2 sm:grid-cols-3">
                {engine.models.map((model) => (
                  <ModelCard
                    key={model.id}
                    model={model}
                    active={selection?.modelId === model.id}
                    busy={busy === "model"}
                    onSelect={() => void activate("model", model.id)}
                    onRemove={() => void remove("model", model.id)}
                  />
                ))}
              </div>
            </div>

            <Separator />

            {/* AI 人设 */}
            <div>
              <GroupHeader
                title="AI 人设"
                description="系统默认三套性格；导入的自定义人设同样可以一键切换"
                onImport={() => setImportKind("persona")}
              />
              <div className="grid gap-2 sm:grid-cols-3">
                {engine.personas.map((persona) => (
                  <PersonaCard
                    key={persona.id}
                    persona={persona}
                    active={selection?.personaId === persona.id}
                    busy={busy === "persona"}
                    onSelect={() => void activate("persona", persona.id)}
                    onRemove={() => void remove("persona", persona.id)}
                  />
                ))}
              </div>
            </div>

            <p className="text-2xs leading-relaxed text-ink-muted">
              学习模型与人设都支持统一 JSON 导入（
              <code className="font-mono">{`{"kind":"model|persona", ...}`}</code>
              ）；学习方法由 AI 内置管理，会在对话里按你的需求自动挑一个，不需要手动配置。
            </p>
          </div>
        )}
      </section>

      {importKind && (
        <EngineImportDialog
          open
          kind={importKind}
          onOpenChange={(open) => {
            if (!open) setImportKind(null);
          }}
          onImported={() => query.reload()}
        />
      )}
    </>
  );
}

function GroupHeader({
  title,
  description,
  onImport,
}: {
  title: string;
  description: string;
  onImport: () => void;
}) {
  return (
    <div className="mb-2.5 flex items-end justify-between gap-3">
      <div className="min-w-0">
        <h3 className="text-[13px] font-medium text-ink">{title}</h3>
        <p className="mt-0.5 text-2xs text-ink-muted">{description}</p>
      </div>
      <Button variant="outline" size="sm" className="shrink-0" onClick={onImport}>
        导入
      </Button>
    </div>
  );
}

function chipClass(active: boolean) {
  return cn(
    "rounded-full border px-1.5 py-px text-[10px]",
    active ? "border-brand/30 text-brand" : "border-line text-ink-muted",
  );
}

function ModelCard({
  model,
  active,
  busy,
  onSelect,
  onRemove,
}: {
  model: LearningModel;
  active: boolean;
  busy: boolean;
  onSelect: () => void;
  onRemove: () => void;
}) {
  return (
    <div
      className={cn(
        "relative rounded-md border transition-colors",
        active ? "border-brand bg-brand-tint/25 ring-1 ring-brand/15" : "border-line hover:border-brand/40",
      )}
    >
      <button
        type="button"
        aria-pressed={active}
        disabled={busy}
        onClick={onSelect}
        className="block w-full p-3 pr-8 text-left disabled:opacity-60"
      >
        <div className="flex items-center gap-1.5">
          <span className="truncate text-[13px] font-medium text-ink">{model.name}</span>
          {active && <Check className="size-3.5 shrink-0 text-brand" />}
          {busy && <Loader2 className="size-3 animate-spin text-ink-muted" />}
        </div>
        <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-ink-muted">{model.description}</p>
        <div className="mt-2 flex flex-wrap gap-1">
          <span className={chipClass(active)}>{cadenceSummary(model)}</span>
        </div>
        {active && model.rules.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-[11px] leading-relaxed text-ink-soft">
            {model.rules.slice(0, 2).map((rule) => (
              <li key={rule}>· {rule}</li>
            ))}
          </ul>
        )}
        <div className="mt-2 text-[10px] text-ink-muted">{model.builtIn ? "系统默认" : "自定义"}</div>
      </button>
      {!model.builtIn && <RemoveButton busy={busy} onRemove={onRemove} label={`移除 ${model.name}`} />}
    </div>
  );
}

function PersonaCard({
  persona,
  active,
  busy,
  onSelect,
  onRemove,
}: {
  persona: Persona;
  active: boolean;
  busy: boolean;
  onSelect: () => void;
  onRemove: () => void;
}) {
  return (
    <div
      className={cn(
        "relative rounded-md border transition-colors",
        active ? "border-brand bg-brand-tint/25 ring-1 ring-brand/15" : "border-line hover:border-brand/40",
      )}
    >
      <button
        type="button"
        aria-pressed={active}
        disabled={busy}
        onClick={onSelect}
        className="block w-full p-3 pr-8 text-left disabled:opacity-60"
      >
        <div className="flex items-center gap-1.5">
          <UserRound className="size-3.5 shrink-0 text-ink-muted" />
          <span className="truncate text-[13px] font-medium text-ink">{persona.name}</span>
          {active && <Check className="size-3.5 shrink-0 text-brand" />}
          {busy && <Loader2 className="size-3 animate-spin text-ink-muted" />}
        </div>
        <p className="mt-0.5 truncate text-2xs text-ink-muted">{persona.role}</p>
        <div className="mt-2 flex flex-wrap gap-1">
          <span className={chipClass(active)}>{PERSONA_TONE_LABEL[persona.tone]}</span>
          {persona.traits.slice(0, 2).map((trait) => (
            <span key={trait} className={chipClass(active)}>
              {trait}
            </span>
          ))}
        </div>
        {active && persona.opening && (
          <p className="mt-2 line-clamp-2 text-[11px] leading-relaxed text-ink-soft">
            「{persona.opening}」
          </p>
        )}
        <div className="mt-2 text-[10px] text-ink-muted">{persona.builtIn ? "系统默认" : "自定义"}</div>
      </button>
      {!persona.builtIn && <RemoveButton busy={busy} onRemove={onRemove} label={`移除 ${persona.name}`} />}
    </div>
  );
}

function RemoveButton({
  busy,
  onRemove,
  label,
}: {
  busy: boolean;
  onRemove: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={busy}
      onClick={(event) => {
        event.stopPropagation();
        onRemove();
      }}
      className="absolute top-2 right-2 rounded-sm p-1 text-ink-muted transition-colors hover:bg-danger/10 hover:text-danger disabled:opacity-40"
    >
      <Trash2 className="size-3" />
    </button>
  );
}

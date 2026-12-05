import { useState } from "react";
import { Loader2, Upload, Wand2 } from "lucide-react";
import { toast } from "sonner";
import type { EngineKind } from "@/types";
import { ENGINE_KIND_LABEL } from "@/types/engine";
import { engineService } from "@/services/api";
import { exampleKit, parseEngineKit } from "@/lib/engine/import";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface EngineImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: EngineKind;
  /** 导入成功后刷新快照 */
  onImported: () => void;
}

const HINT: Record<EngineKind, string> = {
  model: "顶层写 {\"kind\":\"model\",\"models\":[...]}；字段：id / name / description / focusMinutes / dailyMinutes / newRatio / bias / peakHours / rules。",
  method: "顶层写 {\"kind\":\"method\",\"methods\":[...]}；字段：id / name / category / summary / bestFor / steps / minutes / intensity / fun / tags。",
  persona: "顶层写 {\"kind\":\"persona\",\"personas\":[...]}；字段：id / name / role / tone / traits / speechStyle / avoid / opening / systemPrompt。",
};

/**
 * 学习引擎导入：三类内容共用一套格式，靠顶层的 kind 区分。
 *
 * 解析与校验都在 `parseEngineKit` 里（纯函数、可单测），这里只负责
 * 展示预览与错误，不重复规则。
 */
export function EngineImportDialog({ open, onOpenChange, kind, onImported }: EngineImportDialogProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  const preview = parseEngineKit(text);
  const errors = preview.error ? preview.error.split("\n") : [];
  const count = preview.kit
    ? preview.kit.kind === "model"
      ? preview.kit.models.length
      : preview.kit.kind === "method"
        ? preview.kit.methods.length
        : preview.kit.personas.length
    : 0;

  const close = (next: boolean) => {
    if (!next) {
      setText("");
    }
    onOpenChange(next);
  };

  const runImport = async () => {
    if (!preview.kit) {
      toast.error("还有格式问题没有修正", { description: errors[0] });
      return;
    }

    setBusy(true);
    const response = await engineService.importKit(preview.kit);
    setBusy(false);

    if (!response.ok) {
      toast.error("导入没有完成", {
        description: response.error.detail ?? response.error.message,
      });
      return;
    }

    toast.success(`已导入 ${count} 项${ENGINE_KIND_LABEL[kind]}`, {
      description: "新条目已出现在列表里，点击卡片即可切换。",
    });
    setText("");
    onImported();
    close(false);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>导入{ENGINE_KIND_LABEL[kind]}</DialogTitle>
          <DialogDescription>
            粘贴 JSON 即可，支持一次导入多项。内置项不会被覆盖：id 重复时会整体拒绝，改个 id 再试。
          </DialogDescription>
        </DialogHeader>

        <textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={12}
          spellCheck={false}
          aria-label={`导入${ENGINE_KIND_LABEL[kind]}的 JSON`}
          placeholder={exampleKit(kind)}
          className="w-full resize-y rounded-md border border-line bg-sunken/40 p-3 font-mono text-[12px] leading-relaxed text-ink outline-none placeholder:text-ink-muted/50 focus-visible:ring-1 focus-visible:ring-brand/40"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="max-w-[42ch] text-2xs leading-relaxed text-ink-muted">{HINT[kind]}</p>
          <Button variant="ghost" size="sm" onClick={() => setText(exampleKit(kind))}>
            <Wand2 />
            填入示例
          </Button>
        </div>

        {errors.length > 0 && text.trim().length > 0 && (
          <ul className="max-h-24 space-y-1 overflow-y-auto text-2xs text-danger">
            {errors.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}

        <DialogFooter>
          <span className="mr-auto text-2xs text-ink-muted">
            {count > 0 ? `可导入 ${count} 项` : "解析成功后这里会显示条目数"}
          </span>
          <Button variant="ghost" onClick={() => close(false)}>
            取消
          </Button>
          <Button onClick={() => void runImport()} disabled={busy || !preview.kit}>
            {busy ? <Loader2 className="animate-spin" /> : <Upload />}
            导入
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

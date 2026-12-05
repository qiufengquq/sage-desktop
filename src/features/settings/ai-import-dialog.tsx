import { useState } from "react";
import { Loader2, Upload } from "lucide-react";
import { toast } from "sonner";
import { aiService } from "@/services/api";
import { parseProviderImport } from "@/lib/ai/import";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const SAMPLE = `deepseek sk-xxxxxxxx deepseek-chat
minimax 你的密钥
moonshot sk-xxxxxxxx`;

interface AiImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 导入结束后刷新状态 */
  onImported: () => void;
}

/**
 * 批量导入：一次粘贴多家服务商的密钥，协议与地址自动补齐。
 */
export function AiImportDialog({ open, onOpenChange, onImported }: AiImportDialogProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const preview = parseProviderImport(text);

  const runImport = async () => {
    const { entries, errors: parseErrors } = parseProviderImport(text);
    setErrors(parseErrors);
    if (entries.length === 0) {
      toast.error("没有可导入的配置", { description: parseErrors[0] });
      return;
    }

    setBusy(true);
    let success = 0;
    const failures: string[] = [];
    for (const entry of entries) {
      const response = await aiService.upsertProvider(entry);
      if (response.ok) success += 1;
      else failures.push(`${entry.id}：${response.error.detail ?? response.error.message}`);
    }
    setBusy(false);

    if (success > 0) {
      toast.success(`已导入 ${success} 个服务商配置`);
      onImported();
    }
    if (failures.length > 0) {
      setErrors((prev) => [...prev, ...failures]);
      toast.error(`${failures.length} 个配置没有导入成功`, { description: failures[0] });
    }
    if (success > 0 && failures.length === 0) {
      setText("");
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>批量导入</DialogTitle>
          <DialogDescription>
            一行一个服务商，或粘贴 JSON 数组。协议、地址与模型会按服务商自动补齐，只保留同一服务商的最后一条。
          </DialogDescription>
        </DialogHeader>

        <textarea
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setErrors([]);
          }}
          rows={10}
          spellCheck={false}
          placeholder={SAMPLE}
          aria-label="批量导入内容"
          className="w-full resize-y rounded-md border border-line bg-sunken/40 p-3 font-mono text-[12.5px] leading-relaxed text-ink outline-none placeholder:text-ink-muted/70 focus-visible:ring-1 focus-visible:ring-brand/40"
        />

        <p className="mt-1.5 text-2xs leading-relaxed text-ink-muted">
          文本格式：<code className="font-mono">{`服务商ID 密钥 [模型]`}</code>；JSON 字段：
          <code className="font-mono"> provider / apiKey / model</code>。服务商 ID 见下方卡片（如 deepseek、minimax、qwen）。
        </p>

        {errors.length > 0 && (
          <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto text-2xs text-danger">
            {errors.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}

        <DialogFooter>
          <span className="mr-auto text-2xs text-ink-muted">
            解析到 {preview.entries.length} 条，{preview.errors.length} 条待修正
          </span>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={() => void runImport()} disabled={busy || text.trim().length === 0}>
            {busy ? <Loader2 className="animate-spin" /> : <Upload />}
            导入
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

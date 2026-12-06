import { useEffect, useState } from "react";
import { Check, Loader2, Square, Volume2, VolumeX } from "lucide-react";
import type { TtsStatus, TtsVoiceInfo } from "@/types/tts";
import { ttsService } from "@/services/api";
import { speakText, stopSpeech } from "@/lib/tts/speaker";
import { systemVoices, waitForVoices } from "@/lib/tts/system-engine";
import { useQuery } from "@/hooks/use-query";
import { useUiStore } from "@/app/store/ui-store";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** Radix Select 不接受空字符串，用保留值表示"跟随系统" */
const AUTO = "__auto__";
const PREVIEW_EN = "Resilient. Able to recover quickly.";
const PREVIEW_ZH = "这个词的意思是：有韧性的，能很快恢复。";

/**
 * 语音朗读设置。
 *
 * 音色是成对的：同一个 pair 下英文与中文各一个，听感尽量一致；
 * 点「配对」会同时选中两种语言，点单侧只换该语言。
 */
export function TtsSection() {
  const statusQuery = useQuery<TtsStatus>((options) => ttsService.getStatus(options), []);
  const status: TtsStatus | null = statusQuery.data ?? null;

  const tts = useUiStore((state) => state.tts);
  const setTts = useUiStore((state) => state.setTts);

  const [systemVoicesList, setSystemVoicesList] = useState<
    { id: string; name: string; lang: string }[]
  >([]);
  const [speaking, setSpeaking] = useState(false);
  /** 正在试听的音色 id（用于按钮上的加载态与再次点击停止） */
  const [previewing, setPreviewing] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void waitForVoices().then(() => {
      if (alive) setSystemVoicesList(systemVoices());
    });
    return () => {
      alive = false;
    };
  }, []);

  const voices = status?.voices ?? [];
  const pairs = Array.from(new Set(voices.map((voice) => voice.pair)))
    .map((pair) => ({
      pair,
      en: voices.find((voice) => voice.pair === pair && voice.lang === "en") ?? null,
      zh: voices.find((voice) => voice.pair === pair && voice.lang === "zh") ?? null,
    }))
    .filter((item) => item.en || item.zh);

  const systemZh = systemVoicesList.filter((voice) => voice.lang.toLowerCase().startsWith("zh"));
  const systemEn = systemVoicesList.filter((voice) => voice.lang.toLowerCase().startsWith("en"));

  const preview = (voice: TtsVoiceInfo, lang: "en" | "zh") => {
    stopSpeech();
    setSpeaking(true);
    setPreviewing(voice.id);
    void speakText({
      text: lang === "en" ? PREVIEW_EN : PREVIEW_ZH,
      settings:
        lang === "en" ? { ...tts, voiceEn: voice.id } : { ...tts, voiceZh: voice.id },
      status,
    }).finally(() => {
      setSpeaking(false);
      setPreviewing((current) => (current === voice.id ? null : current));
    });
  };

  /** 预设音色：点一下就切换成它，并立刻试听这一句 */
  const choose = (voice: TtsVoiceInfo) => {
    setTts(
      voice.lang === "en" ? { voiceEn: voice.id } : { voiceZh: voice.id },
    );
    if (previewing === voice.id) {
      stop();
      return;
    }
    preview(voice, voice.lang);
  };

  /** 成对切换：中英一起换，用英文例句试听 */
  const choosePair = (en: TtsVoiceInfo, zh: TtsVoiceInfo) => {
    setTts({ voiceEn: en.id, voiceZh: zh.id });
    preview(en, "en");
  };

  const stop = () => {
    stopSpeech();
    setSpeaking(false);
    setPreviewing(null);
  };

  return (
    <section id="tts" className="scroll-mt-4">
      <div className="mb-3 flex items-start gap-2.5">
        <Volume2 className="mt-0.5 size-4 shrink-0 text-ink-muted" />
        <div>
          <h2 className="type-section-title text-ink">语音朗读</h2>
          <p className="mt-0.5 text-2xs text-ink-muted">
            AI 回复可以朗读出来；英文发音示范与中文讲解使用同一套成对音色。
          </p>
        </div>
      </div>

      <div className="space-y-4 rounded-md border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px] text-ink">自动朗读 AI 回复</div>
            <p className="text-2xs text-ink-muted">
              生成完成后按句朗读；也可以在对话输入框旁用音量图标随时开关。
            </p>
          </div>
          <Button
            variant={tts.autoSpeak ? "default" : "outline"}
            size="sm"
            onClick={() => {
              const next = !tts.autoSpeak;
              setTts({ autoSpeak: next });
              if (!next) stop();
            }}
            aria-pressed={tts.autoSpeak}
          >
            {tts.autoSpeak ? <Volume2 /> : <VolumeX />}
            {tts.autoSpeak ? "已开启" : "已关闭"}
          </Button>
        </div>

        <Separator />

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={status?.available ? "brand" : "outline"}>
            {status?.available ? "内置语音模型已就绪" : "内置语音模型未安装"}
          </Badge>
          {!status?.available && (
            <span className="text-2xs text-ink-muted">
              {status?.reason ?? "当前使用系统语音"}
            </span>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="发声方式">
            <Select
              value={tts.engine}
              onValueChange={(value) => setTts({ engine: value as typeof tts.engine })}
            >
              <SelectTrigger aria-label="发声方式">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">自动（本地优先）</SelectItem>
                <SelectItem value="local" disabled={!status?.available}>
                  内置语音模型
                </SelectItem>
                <SelectItem value="system">系统语音</SelectItem>
              </SelectContent>
            </Select>
          </Field>

          <Field label={`语速 ${Math.round(tts.rate * 100)}%`}>
            <Slider
              className="mt-2.5"
              value={[tts.rate]}
              min={0.6}
              max={1.2}
              step={0.02}
              onValueChange={(next) => setTts({ rate: next[0] ?? tts.rate })}
              aria-label="朗读语速"
            />
          </Field>
        </div>

        <div>
          <span className="mb-1.5 block text-2xs text-ink-muted">
            预设音色（点一下即切换并试听；点「配对」中英音色一起换）
          </span>

          {pairs.length === 0 && (
            <p className="rounded-sm border border-line px-2.5 py-2 text-2xs text-ink-muted">
              还没有可用音色：确认 `resources/models/tts/manifest.json` 存在。
            </p>
          )}

          <div className="space-y-1.5">
            {pairs.map((item) => {
              const name = item.en?.name ?? item.zh?.name ?? item.pair;
              const description = item.en?.description ?? item.zh?.description ?? "";
              const paired =
                Boolean(item.en) &&
                Boolean(item.zh) &&
                tts.voiceEn === item.en?.id &&
                tts.voiceZh === item.zh?.id;

              return (
                <div
                  key={item.pair}
                  className="flex flex-wrap items-center gap-2 rounded-sm border border-line px-2.5 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[12px] text-ink">{name}</span>
                      {paired && <Check className="size-3 text-brand" />}
                    </div>
                    <p className="truncate text-[10px] text-ink-muted">{description}</p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {[item.en, item.zh].map((voice) => {
                      if (!voice) return null;
                      const selected =
                        voice.lang === "en" ? tts.voiceEn === voice.id : tts.voiceZh === voice.id;
                      const busy = previewing === voice.id;
                      return (
                        <button
                          key={voice.id}
                          type="button"
                          aria-pressed={selected}
                          aria-label={`切换并试听${voice.name}（${voice.lang === "en" ? "英文" : "中文"}）`}
                          title={voice.installed ? "点击切换并试听" : "模型就位后可试听"}
                          disabled={!voice.installed}
                          onClick={() => choose(voice)}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition-colors disabled:opacity-35",
                            selected
                              ? "border-brand bg-brand-tint/25 text-brand"
                              : "border-line text-ink-muted hover:border-brand/40 hover:text-brand",
                          )}
                        >
                          {busy ? (
                            <Loader2 className="size-3 animate-spin" />
                          ) : (
                            <Volume2 className="size-3" />
                          )}
                          {voice.lang === "en" ? "英文" : "中文"}
                        </button>
                      );
                    })}

                    {item.en && item.zh && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          const english = item.en;
                          const chinese = item.zh;
                          if (english && chinese) choosePair(english, chinese);
                        }}
                      >
                        配对
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div>
          <span className="mb-1.5 block text-2xs text-ink-muted">系统音色（回退路径）</span>
          <div className="grid gap-3 sm:grid-cols-2">
            <VoiceSelect
              label="中文音色"
              value={tts.systemVoiceZh}
              placeholder="跟随系统默认"
              options={systemZh.map((voice) => ({ value: voice.id, label: voice.name }))}
              onChange={(value) => setTts({ systemVoiceZh: value })}
            />
            <VoiceSelect
              label="英文音色"
              value={tts.systemVoiceEn}
              placeholder="跟随系统默认"
              options={systemEn.map((voice) => ({ value: voice.id, label: voice.name }))}
              onChange={(value) => setTts({ systemVoiceEn: value })}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const target =
                voices.find((voice) => voice.id === tts.voiceEn) ??
                voices.find((voice) => voice.id === tts.voiceZh) ??
                voices[0];
              if (target) preview(target, target.lang);
            }}
            disabled={voices.length === 0}
          >
            <Volume2 />
            试听一句
          </Button>
          <Button variant="ghost" size="sm" onClick={stop} disabled={!speaking}>
            <Square />
            停止
          </Button>
          <span className="text-2xs text-ink-muted">
            模型缺失时会自动回退系统语音；同一句重复朗读会直接命中缓存。
          </span>
        </div>
      </div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <span className="mb-1.5 block text-2xs text-ink-muted">{label}</span>
      {children}
    </div>
  );
}

function VoiceSelect({
  label,
  value,
  placeholder,
  options,
  onChange,
}: {
  label: string;
  value: string | null;
  placeholder: string;
  options: { value: string; label: string }[];
  onChange: (value: string | null) => void;
}) {
  return (
    <Field label={label}>
      <Select
        value={value ?? AUTO}
        onValueChange={(next) => onChange(next === AUTO ? null : next)}
      >
        <SelectTrigger aria-label={label}>
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={AUTO}>{placeholder}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

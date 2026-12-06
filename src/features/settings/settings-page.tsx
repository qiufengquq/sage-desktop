import { useEffect, useState } from "react";
import {
  BellRing,
  BookOpen,
  Bot,
  Brain,
  Check,
  CloudCheck,
  Database,
  Info,
  Loader2,
  MonitorSmartphone,
  Palette,
  Trash2,
  UserRound,
  Volume2,
} from "lucide-react";
import { AiSection } from "./ai-section";
import { EngineSection } from "./engine-section";
import { ReferenceSection } from "./reference-section";
import { TtsSection } from "./tts-section";
import { toast } from "sonner";
import type {
  AccentMode,
  AppSettings,
  LocalDataSummary,
  SyncStatus,
  UserProfile,
} from "@/types";
import { dataSource, isTauriRuntime, userService } from "@/services/api";
import { useQuery } from "@/hooks/use-query";
import { useUiStore } from "@/app/store/ui-store";
import { formatRelativeTime } from "@/lib/date";
import { cn } from "@/lib/utils";
import { PageContainer } from "@/components/common/page-container";
import { PageHeader } from "@/components/common/page-header";
import { ErrorState, LoadingState } from "@/components/common/states";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";

/**
 * 分区顺序必须与页面自上而下的实际顺序一致：
 * 导航、滚动高亮与"上一节/下一节"都依赖这个顺序，
 * 单纯按功能分组会让点击后的落点与视觉位置错位。
 */
const SECTIONS = [
  { id: "profile", label: "账户信息", icon: UserRound },
  { id: "reminder", label: "学习提醒", icon: BellRing },
  { id: "appearance", label: "外观与主题", icon: Palette },
  { id: "sync", label: "数据同步", icon: CloudCheck },
  { id: "local", label: "本地数据", icon: Database },
  { id: "engine", label: "学习引擎", icon: Brain },
  { id: "reference", label: "英语规范库", icon: BookOpen },
  { id: "tts", label: "语音朗读", icon: Volume2 },
  { id: "ai", label: "AI 集成", icon: Bot },
  { id: "about", label: "关于", icon: Info },
];

/** 色块使用浅色主题下的品牌值，作为色相示意（不随明暗切换） */
const ACCENT_OPTIONS: ReadonlyArray<{ value: AccentMode; label: string; color: string }> = [
  { value: "brand", label: "墨绿", color: "#1f5e4a" },
  { value: "ember", label: "铜橙", color: "#a8622b" },
  { value: "ocean", label: "海蓝", color: "#1f5f7a" },
  { value: "violet", label: "藤紫", color: "#564a8f" },
  { value: "rose", label: "玫红", color: "#8f3f55" },
  { value: "amber", label: "琥珀", color: "#7a5c18" },
];

/** 主题卡片里的缩略预览使用固定色值，仅作示意 */
const THEME_OPTIONS = [
  {
    value: "light",
    label: "浅色",
    description: "纸白底 · 深色字",
    preview: { page: "#f7f7f4", card: "#ffffff", line: "#e2e4df" },
  },
  {
    value: "dark",
    label: "深色",
    description: "墨黑底 · 浅色字",
    preview: { page: "#0f1211", card: "#161a18", line: "#262c29" },
  },
  {
    value: "system",
    label: "跟随系统",
    description: "随系统外观自动切换",
    preview: null,
  },
] as const;

const DENSITY_OPTIONS = [
  { value: "comfortable", label: "舒适" },
  { value: "compact", label: "紧凑" },
] as const;

export function SettingsPage() {
  const profileQuery = useQuery((options) => userService.getProfile(options), []);
  const settingsQuery = useQuery((options) => userService.getSettings(options), []);
  const syncQuery = useQuery((options) => userService.getSyncStatus(options), []);
  const localQuery = useQuery((options) => userService.getLocalData(options), []);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [local, setLocal] = useState<LocalDataSummary | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  /** 当前滚动到的分区：导航高亮、点击跳转的锚点都以此为准 */
  const [activeSection, setActiveSection] = useState<string>(SECTIONS[0]?.id ?? "");

  const theme = useUiStore((s) => s.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const accent = useUiStore((s) => s.accent);
  const setAccent = useUiStore((s) => s.setAccent);
  const density = useUiStore((s) => s.density);
  const setDensity = useUiStore((s) => s.setDensity);

  useEffect(() => {
    if (profileQuery.data) setProfile(profileQuery.data);
  }, [profileQuery.data]);
  useEffect(() => {
    if (settingsQuery.data) setSettings(settingsQuery.data);
  }, [settingsQuery.data]);
  useEffect(() => {
    if (syncQuery.data) setSync(syncQuery.data);
  }, [syncQuery.data]);
  useEffect(() => {
    if (localQuery.data) setLocal(localQuery.data);
  }, [localQuery.data]);

  const saveProfile = async () => {
    if (!profile) return;
    const email = profile.email.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error("邮箱格式不正确", { description: "例如 name@example.com；也可以留空" });
      return;
    }

    setSaving(true);
    const response = await userService.updateProfile({ ...profile, email });
    setSaving(false);
    if (response.ok) {
      setProfile(response.data);
      toast.success("已保存个人资料");
    }
  };

  const saveSettings = async (patch: Partial<AppSettings>) => {
    if (!settings) return;
    const next = { ...settings, ...patch };
    setSettings(next);
    const response = await userService.updateSettings(patch);
    if (!response.ok) toast.error("设置没有保存成功，请重试");
  };

  const triggerSync = async () => {
    setSyncing(true);
    const response = await userService.triggerSync();
    setSyncing(false);
    if (response.ok) {
      setSync(response.data);
      toast.success("同步完成");
    } else {
      toast.error("云同步尚未接入", { description: response.error.message });
    }
  };

  const clearLocal = async () => {
    const response = await userService.clearLocalData();
    if (response.ok) {
      toast.success("本地学习记录已清理", {
        description: "训练记录、测评成绩、复习日志与掌握度已重置，知识库内容保留。",
      });
    } else {
      toast.error("清理没有完成", { description: response.error.message });
    }
  };

  // 滚动高亮：设置页在内部容器里滚动，捕获阶段才能收到滚动事件
  useEffect(() => {
    const ids = SECTIONS.map((section) => section.id);

    const sync = () => {
      const offset = 140;
      let current = ids[0];
      for (const id of ids) {
        const element = document.getElementById(id);
        if (!element) continue;
        if (element.getBoundingClientRect().top <= offset) current = id;
      }
      setActiveSection(current);
    };

    sync();
    document.addEventListener("scroll", sync, true);
    window.addEventListener("resize", sync);
    return () => {
      document.removeEventListener("scroll", sync, true);
      window.removeEventListener("resize", sync);
    };
  }, []);

  /**
   * 分区跳转必须走脚本滚动，不能改 `location.hash`：
   * 应用使用 HashRouter，`#profile` 会被解析成路由 `/profile`，直接掉进 404 兜底页。
   */
  const jumpToSection = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    target.scrollIntoView({ behavior: "smooth", block: "start" });
    // 让键盘与读屏焦点跟随跳转（section 默认不可聚焦，临时补一个 tabindex）
    if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
    target.focus({ preventScroll: true });
  };

  if (profileQuery.initial || settingsQuery.initial) {
    return (
      <PageContainer>
        <PageHeader title="设置" description="正在读取本地设置…" />
        <LoadingState variant="text" />
      </PageContainer>
    );
  }

  if (profileQuery.error) {
    return (
      <PageContainer>
        <PageHeader title="设置" />
        <ErrorState error={profileQuery.error} onRetry={profileQuery.reload} />
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="设置"
        description="资料、节奏、外观与学习数据都保存在本机。云同步尚未接入，相关接口已按真实契约预留。"
        meta={
          <Badge variant="outline" className="font-mono">
            数据源：{dataSource === "mock" ? "本地模拟" : "Tauri 后端"}
          </Badge>
        }
      />

      <div className="grid gap-8 xl:grid-cols-[11rem_minmax(0,1fr)]">
        <nav className="hidden xl:block" aria-label="设置分区">
          <ul className="sticky top-2 space-y-0.5">
            {SECTIONS.map((section) => {
              const Icon = section.icon;
              const active = activeSection === section.id;
              return (
                <li key={section.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveSection(section.id);
                      jumpToSection(section.id);
                    }}
                    aria-current={active ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-2xs transition-colors",
                      active
                        ? "bg-brand-tint/30 font-medium text-brand"
                        : "text-ink-muted hover:bg-sunken hover:text-ink",
                    )}
                  >
                    <Icon className="size-3.5" />
                    {section.label}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="min-w-0 space-y-9">
          {/* 账户信息 */}
          <section id="profile" className="scroll-mt-4">
            <SectionTitle icon={UserRound} title="账户信息" description="用户名、邮箱与本机 ID" />
            {profile && (
              <div className="rounded-md border border-line bg-surface p-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="显示名称">
                    <Input
                      value={profile.displayName}
                      onChange={(event) =>
                        setProfile({ ...profile, displayName: event.target.value })
                      }
                    />
                  </Field>
                  <Field label="用户名">
                    <Input
                      value={profile.handle}
                      onChange={(event) => setProfile({ ...profile, handle: event.target.value })}
                    />
                  </Field>
                  <Field label="邮箱">
                    <Input
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      placeholder="name@example.com"
                      value={profile.email}
                      onChange={(event) => setProfile({ ...profile, email: event.target.value })}
                    />
                  </Field>
                  <Field label="ID">
                    <Input
                      readOnly
                      value={profile.id}
                      aria-label="本机用户 ID（只读）"
                      className="font-mono text-ink-muted"
                    />
                  </Field>
                </div>
                <p className="mt-3 text-2xs leading-relaxed text-ink-muted">
                  ID 是本机唯一标识，不可修改；邮箱只保存在本机，不会上传。
                  水平与学习目标不再在这里手动设置，计划与讲解会按测评记录和学习模型调整。
                </p>
                <div className="mt-4 flex items-center gap-2">
                  <Button onClick={saveProfile} disabled={saving}>
                    {saving && <Loader2 className="animate-spin" />}
                    保存资料
                  </Button>
                  <span className="text-2xs text-ink-muted">
                    加入于 {formatRelativeTime(profile.joinedAt)}
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* 提醒 */}
          <section id="reminder" className="scroll-mt-4">
            <SectionTitle icon={BellRing} title="学习提醒" description="桌面通知会在本地时间触发" />
            {settings && (
              <div className="space-y-3 rounded-md border border-line bg-surface p-4">
                <Row
                  label="开启每日提醒"
                  description="在设定时间提醒你完成当天的最小任务"
                >
                  <Switch
                    checked={settings.reminder.enabled}
                    onCheckedChange={(checked) =>
                      saveSettings({ reminder: { ...settings.reminder, enabled: checked } })
                    }
                    aria-label="开启每日提醒"
                  />
                </Row>
                <Separator />
                <Row label="提醒时间" description="24 小时制">
                  <Input
                    type="time"
                    value={settings.reminder.time}
                    onChange={(event) =>
                      saveSettings({
                        reminder: { ...settings.reminder, time: event.target.value },
                      })
                    }
                    className="h-8 w-28"
                    aria-label="提醒时间"
                  />
                </Row>
                <Separator />
                <Row label="仅工作日提醒" description="周末不打扰">
                  <Switch
                    checked={settings.reminder.weekdaysOnly}
                    onCheckedChange={(checked) =>
                      saveSettings({ reminder: { ...settings.reminder, weekdaysOnly: checked } })
                    }
                    aria-label="仅工作日提醒"
                  />
                </Row>
              </div>
            )}
          </section>

          {/* 外观 */}
          <section id="appearance" className="scroll-mt-4">
            <SectionTitle
              icon={Palette}
              title="外观与主题"
              description="即时生效，切换时底色与文字渐变过渡"
            />
            <div className="rounded-md border border-line bg-surface p-4">
              {/* 主题 */}
              <div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="text-[13px] font-medium text-ink-soft">主题</span>
                  <span className="text-2xs text-ink-muted">背景色会随主题一起变化</span>
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-3" role="group" aria-label="主题选择">
                  {THEME_OPTIONS.map((option) => {
                    const selected = theme === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => setTheme(option.value)}
                        aria-pressed={selected}
                        className={cn(
                          "flex items-center gap-2.5 rounded-md border p-2.5 text-left transition-colors",
                          selected
                            ? "border-brand/50 bg-brand-tint"
                            : "border-line hover:border-line-strong hover:bg-sunken/50",
                        )}
                      >
                        <ThemeSwatch preview={option.preview} />
                        <span className="min-w-0 flex-1">
                          <span className="block text-[13px] leading-tight text-ink">
                            {option.label}
                          </span>
                          <span className="mt-0.5 block text-2xs leading-tight text-ink-muted">
                            {option.description}
                          </span>
                        </span>
                        <Check
                          className={cn(
                            "size-3.5 shrink-0",
                            selected ? "text-brand" : "text-transparent",
                          )}
                        />
                      </button>
                    );
                  })}
                </div>
              </div>

              <Separator className="my-4" />

              {/* 强调色 */}
              <div>
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <span className="text-[13px] font-medium text-ink-soft">强调色</span>
                  <span className="text-2xs text-ink-muted">
                    作用于按钮、链接、焦点环、图表与页面底色
                  </span>
                </div>
                <div
                  className="mt-2 grid grid-cols-3 gap-1.5 sm:grid-cols-6"
                  role="group"
                  aria-label="强调色选择"
                >
                  {ACCENT_OPTIONS.map((option) => {
                    const selected = accent === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => setAccent(option.value)}
                        aria-pressed={selected}
                        className={cn(
                          "flex items-center justify-center gap-1.5 rounded-sm border px-2 py-1.5 text-2xs transition-colors",
                          selected
                            ? "border-brand/60 bg-brand-tint text-ink"
                            : "border-line text-ink-muted hover:border-line-strong hover:bg-sunken/60 hover:text-ink-soft",
                        )}
                      >
                        <span
                          className="size-2.5 rounded-full ring-1 ring-line"
                          style={{ backgroundColor: option.color }}
                        />
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <Separator className="my-4" />

              {/* 界面密度 */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[13px] text-ink">界面密度</div>
                  <p className="mt-0.5 text-2xs text-ink-muted">紧凑模式更适合 13 寸屏幕</p>
                </div>
                <div
                  className="inline-flex shrink-0 rounded-md border border-line bg-sunken/60 p-0.5"
                  role="group"
                  aria-label="界面密度"
                >
                  {DENSITY_OPTIONS.map((option) => {
                    const selected = density === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => setDensity(option.value)}
                        aria-pressed={selected}
                        className={cn(
                          "rounded-sm px-2.5 py-1 text-2xs transition-colors",
                          selected
                            ? "bg-surface text-ink shadow-hairline"
                            : "text-ink-muted hover:text-ink-soft",
                        )}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* 同步 */}
          <section id="sync" className="scroll-mt-4">
            <SectionTitle
              icon={CloudCheck}
              title="数据同步"
              description="云同步尚未接入，当前所有数据只保存在本机"
            />
            <div className="rounded-md border border-line bg-surface p-4">
              {sync ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">
                        {sync.state === "synced" ? "已同步" : "仅本机保存"}
                      </Badge>
                      <span className="text-2xs text-ink-muted">
                        {sync.lastSyncedAt
                          ? `上次同步 ${formatRelativeTime(sync.lastSyncedAt)}`
                          : "从未同步到云端"}
                      </span>
                    </div>
                    <Button size="sm" variant="outline" onClick={triggerSync} disabled={syncing}>
                      {syncing && <Loader2 className="animate-spin" />}
                      立即同步
                    </Button>
                  </div>
                  <Separator className="my-3" />
                  <dl className="grid gap-2 sm:grid-cols-3">
                    <SyncItem label="设备" value={sync.deviceName} />
                    <SyncItem label="待同步变更" value={`${sync.pendingChanges} 项`} />
                    <SyncItem label="本地占用" value={`${sync.storageUsedKb} KB`} />
                  </dl>
                </>
              ) : (
                <LoadingState variant="text" />
              )}
            </div>
          </section>

          {/* 本地数据 */}
          <section id="local" className="scroll-mt-4">
            <SectionTitle icon={Database} title="本地数据" description="所有学习记录都在本机，不上传原文" />
            <div className="rounded-md border border-line bg-surface p-4">
              {local ? (
                <>
                  <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <SyncItem label="词条" value={`${local.words}`} />
                    <SyncItem label="语法点" value={`${local.grammarPoints}`} />
                    <SyncItem label="句子" value={`${local.sentences}`} />
                    <SyncItem label="学习日" value={`${local.records}`} />
                  </dl>
                  <Separator className="my-3" />
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-2xs text-ink-muted">
                      数据库占用约 {local.sizeKb} KB · 路径由 Rust 侧管理
                    </span>
                    <Button variant="outline" size="sm" onClick={() => setConfirmClear(true)}>
                      <Trash2 />
                      清理本地记录
                    </Button>
                  </div>
                </>
              ) : (
                <LoadingState variant="text" />
              )}
            </div>
          </section>

          {/* 学习引擎：模型 / 方法 / 人设 */}
          <EngineSection />

          {/* 英语规范库：分级语法与核心词 */}
          <ReferenceSection />

          {/* 语音朗读：本地双模型 + 系统回退 */}
          <TtsSection />

          {/* AI 集成 */}
          <AiSection />

          {/* 关于 */}
          <section id="about" className="scroll-mt-4">
            <SectionTitle icon={Info} title="关于 Sage" description={`桌面正式版 ${__APP_VERSION__}`} />
            <div className="rounded-md border border-line bg-surface p-4">
              <div className="flex items-start gap-3">
                <div className="flex size-9 items-center justify-center rounded-sm bg-brand text-brand-ink">
                  <span className="font-display text-base leading-none">S</span>
                </div>
                <div>
                  <div className="text-[13.5px] font-medium text-ink">{`Sage ${__APP_VERSION__}`}</div>
                  <p className="mt-0.5 max-w-[60ch] text-2xs leading-relaxed text-ink-muted">
                    英语智能学习平台。React + TypeScript + Tailwind CSS 4 + shadcn/ui + Tauri 2
                    构建。学习数据保存在本机，所有服务调用经过统一传输层，可切换到 Rust
                    后端实现。
                  </p>
                </div>
              </div>
              <Separator className="my-3" />
              <dl className="grid gap-2 sm:grid-cols-2">
                <SyncItem label="运行环境" value={isTauriRuntime() ? "Tauri 桌面" : "浏览器预览"} />
                <SyncItem
                  label="数据源"
                  value={dataSource === "mock" ? "mock（本地模拟）" : "backend（Rust）"}
                />
                <SyncItem label="设计语言" value="Instrument" />
                <SyncItem label="无障碍" value="键盘焦点可见 · 尊重减少动效" />
              </dl>
              <div className="mt-3 flex items-center gap-1.5 text-2xs text-ink-muted">
                <MonitorSmartphone className="size-3" />
                建议窗口宽度 ≥ 1180px，最小支持 1024px。
              </div>
            </div>
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="清理本地学习记录？"
        description="会删除本机的学习历史与复习队列，知识库内容不受影响。这个操作无法撤销。"
        confirmLabel="清理记录"
        destructive
        onConfirm={() => {
          setConfirmClear(false);
          void clearLocal();
        }}
      />
    </PageContainer>
  );
}

function SectionTitle({
  icon: Icon,
  title,
  description,
}: {
  icon: typeof UserRound;
  title: string;
  description?: string;
}) {
  return (
    <div className="mb-3 flex items-start gap-2.5">
      <Icon className="mt-0.5 size-4 shrink-0 text-ink-muted" />
      <div>
        <h2 className="type-section-title text-ink">{title}</h2>
        {description && <p className="mt-0.5 text-2xs text-ink-muted">{description}</p>}
      </div>
    </div>
  );
}

function Field({
  label,
  children,
  className,
}: {
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      <Label className="mb-1.5 block">{label}</Label>
      {children}
    </div>
  );
}

function Row({
  label,
  description,
  children,
}: {
  label: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <div className="text-[13px] text-ink">{label}</div>
        {description && <p className="text-2xs text-ink-muted">{description}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/** 主题卡片左侧的缩略预览：用固定色值示意底色与卡片的关系 */
function ThemeSwatch({
  preview,
}: {
  preview: { page: string; card: string; line: string } | null;
}) {
  if (!preview) {
    return (
      <span
        aria-hidden="true"
        className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-line"
        style={{ backgroundImage: "linear-gradient(135deg, #f7f7f4 0 50%, #0f1211 50% 100%)" }}
      >
        <span className="size-3.5 rounded-[3px] border border-white/60 bg-white/60" />
      </span>
    );
  }

  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-sm border"
      style={{ backgroundColor: preview.page, borderColor: preview.line }}
    >
      <span
        className="h-4 w-5 rounded-[3px] border"
        style={{ backgroundColor: preview.card, borderColor: preview.line }}
      />
    </span>
  );
}

function SyncItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-2xs text-ink-muted">{label}</dt>
      <dd className="mt-0.5 font-mono text-2xs text-ink-soft">{value}</dd>
    </div>
  );
}

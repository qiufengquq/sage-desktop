import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { AccentMode, ThemeMode, TtsSettings } from "@/types";
import { DEFAULT_TTS_SETTINGS } from "@/types/tts";

/** 侧边栏宽度用像素存储：与拖动时的指针位移一一对应，序列化也直观 */
export const SIDEBAR_DEFAULT_WIDTH = 248;
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 360;
/** 仅剩图标的折叠栏宽度，与 --sidebar-w-collapsed（4.25rem）一致 */
export const SIDEBAR_RAIL_WIDTH = 68;
/** 侧边栏最多占视口宽度的比例，窄窗口下优先保证主内容 */
const SIDEBAR_MAX_VIEWPORT_RATIO = 0.34;

function maxWidthForViewport(viewportWidth?: number) {
  const viewport = viewportWidth ?? (typeof window === "undefined" ? 0 : window.innerWidth);
  const viewportMax = viewport > 0 ? viewport * SIDEBAR_MAX_VIEWPORT_RATIO : SIDEBAR_MAX_WIDTH;
  return Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, viewportMax));
}

/** 把宽度收敛到合法区间；传入视口宽度便于测试与拖动时的实时约束 */
export function clampSidebarWidth(width: number, viewportWidth?: number) {
  const next = Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH;
  return Math.round(
    Math.min(Math.max(next, SIDEBAR_MIN_WIDTH), maxWidthForViewport(viewportWidth)),
  );
}

/**
 * 拖动过程中的宽度：允许低于展开态下限，一路收到图标栏宽度，
 * 这样指针左移时文字与栏体是连续压缩的，而不是到下限后二次跳变。
 */
export function clampSidebarDragWidth(width: number, viewportWidth?: number) {
  const next = Number.isFinite(width) ? width : SIDEBAR_DEFAULT_WIDTH;
  return Math.round(
    Math.min(Math.max(next, SIDEBAR_RAIL_WIDTH), maxWidthForViewport(viewportWidth)),
  );
}

interface UiState {
  theme: ThemeMode;
  sidebarCollapsed: boolean;
  /** 桌面端展开时的侧边栏宽度（px），由拖动或键盘调整 */
  sidebarWidth: number;
  /** 移动端抽屉是否展开；不持久化，刷新后回到关闭状态 */
  sidebarMobileOpen: boolean;
  commandOpen: boolean;
  accent: AccentMode;
  density: "comfortable" | "compact";
  /** 朗读偏好：设备级设置，不写入后端 */
  tts: TtsSettings;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  setSidebarMobileOpen: (open: boolean) => void;
  setCommandOpen: (open: boolean) => void;
  setAccent: (accent: AccentMode) => void;
  setDensity: (density: "comfortable" | "compact") => void;
  setTts: (patch: Partial<TtsSettings>) => void;
}

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      theme: "system",
      sidebarCollapsed: false,
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      sidebarMobileOpen: false,
      commandOpen: false,
      accent: "brand",
      density: "comfortable",
      tts: { ...DEFAULT_TTS_SETTINGS },
      setTheme: (theme) => set({ theme }),
      toggleTheme: () => {
        const current = get().theme;
        const resolved =
          current === "system"
            ? window.matchMedia("(prefers-color-scheme: dark)").matches
              ? "dark"
              : "light"
            : current;
        set({ theme: resolved === "dark" ? "light" : "dark" });
      },
      setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
      toggleSidebar: () => set({ sidebarCollapsed: !get().sidebarCollapsed }),
      setSidebarWidth: (sidebarWidth) => set({ sidebarWidth: clampSidebarWidth(sidebarWidth) }),
      setSidebarMobileOpen: (sidebarMobileOpen) => set({ sidebarMobileOpen }),
      setCommandOpen: (commandOpen) => set({ commandOpen }),
      setAccent: (accent) => set({ accent }),
      setDensity: (density) => set({ density }),
      setTts: (patch) => set({ tts: { ...get().tts, ...patch } }),
    }),
    {
      name: "sage.ui",
      version: 2,
      // v1 的朗读默认是关闭；升级到 v2 时改回默认开启，之后用户手动关闭会保留
      migrate: (persisted, version) => {
        const stored = (persisted ?? {}) as Partial<UiState>;
        const tts = { ...DEFAULT_TTS_SETTINGS, ...(stored.tts ?? {}) };
        if (version < 2) tts.autoSpeak = true;
        return {
          theme: stored.theme ?? "system",
          sidebarCollapsed: stored.sidebarCollapsed ?? false,
          sidebarWidth: stored.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH,
          accent: stored.accent ?? "brand",
          density: stored.density ?? "comfortable",
          tts,
        };
      },
      partialize: (state) => ({
        theme: state.theme,
        sidebarCollapsed: state.sidebarCollapsed,
        sidebarWidth: state.sidebarWidth,
        accent: state.accent,
        density: state.density,
        tts: state.tts,
      }),
      // 旧版本没有 tts 字段：与默认值深合并，避免新增字段读出 undefined
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as Partial<UiState>;
        return {
          ...current,
          ...stored,
          tts: { ...DEFAULT_TTS_SETTINGS, ...(stored.tts ?? {}) },
        };
      },
    },
  ),
);

/** 解析出实际生效的主题（system 需要读系统偏好） */
export function resolveTheme(mode: ThemeMode): "light" | "dark" {
  if (mode !== "system") return mode;
  if (typeof window === "undefined") return "light";
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

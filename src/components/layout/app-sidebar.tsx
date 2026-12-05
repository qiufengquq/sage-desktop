import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router";
import { ChevronLeft, Flame, PanelLeftClose, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { SIDEBAR_RAIL_WIDTH, useUiStore } from "@/app/store/ui-store";
import { useIsDesktop } from "@/hooks/use-media-query";
import { useSidebarResize } from "@/hooks/use-sidebar-resize";
import { useLearningSummary } from "@/hooks/use-learning-summary";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NAV_ITEMS, type NavItem } from "./nav-config";

/** 移动端抽屉宽度：够放中文标签，又不至于盖住整屏 */
const MOBILE_SIDEBAR_WIDTH = 288;

/** 0 → 1 的线性收敛，用于文字随宽度渐隐 */
function fadeByWidth(width: number, start: number, end: number) {
  return Math.min(1, Math.max(0, (width - start) / (end - start)));
}

export function AppSidebar() {
  const isDesktop = useIsDesktop();
  const { pathname } = useLocation();
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggle = useUiStore((s) => s.toggleSidebar);
  const setCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const width = useUiStore((s) => s.sidebarWidth);
  const setWidth = useUiStore((s) => s.setSidebarWidth);
  const mobileOpen = useUiStore((s) => s.sidebarMobileOpen);
  const setMobileOpen = useUiStore((s) => s.setSidebarMobileOpen);
  const { streak } = useLearningSummary();

  /** 非拖动状态下的宽度：折叠时是图标栏，展开时取 store 里的宽度 */
  const baseWidth = collapsed ? SIDEBAR_RAIL_WIDTH : width;

  const { dragging, previewWidth, collapsePending, separatorProps } = useSidebarResize({
    width,
    currentWidth: isDesktop ? baseWidth : MOBILE_SIDEBAR_WIDTH,
    onWidthChange: setWidth,
    onCollapse: () => setCollapsed(true),
    onExpand: () => setCollapsed(false),
    disabled: !isDesktop,
  });

  /**
   * 实际渲染宽度：拖动中用实时预览值，否则由 store 的展开/折叠状态决定。
   * 因为始终是同一套数值（68 → 248），文字与栏体可以共用一条连续的变化曲线。
   */
  const layoutWidth = previewWidth ?? (isDesktop ? baseWidth : MOBILE_SIDEBAR_WIDTH);

  /** 文字空间：扣掉内边距、图标与间距后剩余多少像素给标签 */
  const brandSpace = Math.max(0, layoutWidth - 70);
  const navSpace = Math.max(0, layoutWidth - 66);
  const footerSpace = Math.max(0, layoutWidth - 56);
  const textOpacity = fadeByWidth(layoutWidth, 78, 134);
  /** 只剩图标（或非常接近）时切换为 tooltip / 展开图标 */
  const isRail = isDesktop && layoutWidth <= SIDEBAR_RAIL_WIDTH + 4;

  /** 拖动中不做过渡，保证边缘严格跟手；其余场景交给 CSS 过渡 */
  const labelMotion = dragging
    ? ""
    : "transition-[max-width,opacity] duration-200 ease-instrument";
  const blockMotion = dragging
    ? ""
    : "transition-[max-height,opacity] duration-200 ease-instrument";
  /**
   * 折叠后的图标栏才启用 tooltip。
   * 注意：Tooltip 包装必须常驻，不能按状态切换包装层 —— 否则 NavLink 会重挂，
   * 里面的 label 以"已压缩"的样式重新挂载，过渡直接丢失，视觉上就是瞬间跳成图标。
   */
  const showTooltip = isDesktop && collapsed;
  const [tooltipItem, setTooltipItem] = useState<string | null>(null);
  useEffect(() => {
    if (!showTooltip) setTooltipItem(null);
  }, [showTooltip]);

  // 路由变化时收起抽屉；切换断点时也清掉状态，避免窄屏突然敞开
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname, isDesktop, setMobileOpen]);

  // 移动端：Esc 关闭抽屉
  useEffect(() => {
    if (isDesktop || !mobileOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setMobileOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isDesktop, mobileOpen, setMobileOpen]);

  /** 导航条目渲染：主导航只有四项，文字随宽度连续压缩 */
  const renderNavItem = (item: NavItem) => {
    const Icon = item.icon;
    const link = (
      <NavLink
        key={item.id}
        to={item.path}
        end={item.path === "/"}
        onClick={() => {
          // 图标态下点击页面时顺手展开，便于确认当前位置
          if (isDesktop && collapsed) setCollapsed(false);
        }}
        className={({ isActive }) =>
          cn(
            "group relative flex items-center gap-2.5 overflow-hidden rounded-md px-2.5 py-2 text-[13.5px] transition-colors duration-150",
            isActive
              ? "bg-surface text-ink shadow-hairline"
              : "text-ink-muted hover:bg-sunken/70 hover:text-ink-soft",
          )
        }
      >
        {({ isActive }) => (
          <>
            <span
              aria-hidden
              className={cn(
                "absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-full transition-opacity",
                isActive ? "bg-brand opacity-100" : "opacity-0",
              )}
            />
            <Icon
              className={cn(
                "size-4 shrink-0 transition-colors",
                isActive ? "text-brand" : "text-ink-muted group-hover:text-ink-soft",
              )}
              strokeWidth={isActive ? 2.1 : 1.7}
            />
            <span
              className={cn("min-w-0 whitespace-nowrap", labelMotion)}
              style={{ maxWidth: navSpace, opacity: textOpacity }}
            >
              {item.label}
            </span>
          </>
        )}
      </NavLink>
    );

    return (
      <Tooltip
        key={item.id}
        open={showTooltip && tooltipItem === item.id}
        onOpenChange={(open) => {
          if (!showTooltip) return;
          setTooltipItem(open ? item.id : null);
        }}
      >
        <TooltipTrigger asChild>{link}</TooltipTrigger>
        <TooltipContent side="right">
          {item.label}
          <span className="ml-1 text-paper/55">{item.labelEn}</span>
        </TooltipContent>
      </Tooltip>
    );
  };

  return (
    <aside
      id="app-sidebar"
      aria-label="主导航"
      // 抽屉关闭时移出 tab 序列与读屏顺序（桌面端不受影响）
      inert={!isDesktop && !mobileOpen}
      style={
        isDesktop
          ? { width: layoutWidth }
          : { width: MOBILE_SIDEBAR_WIDTH, maxWidth: "82vw" }
      }
      className={cn(
        "fixed inset-y-0 left-0 z-40 flex flex-col border-r border-line bg-paper",
        "transition-[width,transform] duration-200 ease-instrument",
        "lg:relative lg:inset-auto lg:z-20 lg:shrink-0",
        // 拖动时关闭过渡，宽度与文字都直接跟随指针
        dragging && "transition-none",
        !isDesktop && (mobileOpen ? "translate-x-0 shadow-pop" : "-translate-x-full"),
      )}
    >
      {/* 品牌区 */}
      <div className="flex h-(--header-h) shrink-0 items-center gap-2.5 px-4">
        <div className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-brand text-brand-ink">
          <span className="font-display text-[15px] leading-none font-medium">S</span>
        </div>
        <div
          className={cn("min-w-0 overflow-hidden whitespace-nowrap", labelMotion)}
          style={{ maxWidth: brandSpace, opacity: textOpacity }}
        >
          <div className="font-display text-[15px] leading-none tracking-tight text-ink">Sage</div>
          <div className="mt-0.5 truncate text-2xs text-ink-muted">英语学习 · 桌面版</div>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={() => setMobileOpen(false)}
          className="-mr-1 ml-auto text-ink-muted lg:hidden"
          aria-label="关闭导航"
        >
          <X className="size-4" />
        </Button>
      </div>

      {/* 主导航：首页、AI 对话、学习规划、知识库、设置；测评/复习/训练收进首页 */}
      <nav className="mt-2 flex flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-2">
        {NAV_ITEMS.map((item) => renderNavItem(item))}
      </nav>

      {/* 连续学习：宽度不足时高度与透明度一起收敛，不留空卡片 */}
      <div
        className={cn("mx-3 overflow-hidden", blockMotion)}
        style={{
          maxHeight: Math.min(96, Math.max(0, layoutWidth - 120)),
          opacity: fadeByWidth(layoutWidth, 140, 180),
        }}
      >
        <div className="mb-2 rounded-md border border-line px-3 py-2.5">
          <div className="flex items-center gap-1.5 text-2xs text-ink-muted">
            <Flame className="size-3 text-ember" />
            连续学习
          </div>
          <div className="mt-0.5 flex items-baseline gap-1">
            <span className="type-numeral text-xl text-ink">{streak.current}</span>
            <span className="text-2xs text-ink-muted">天 · 最长 {streak.longest} 天</span>
          </div>
        </div>
      </div>

      {/* 折叠入口仅在桌面端提供；移动端用关闭按钮 / 遮罩 / Esc 收起 */}
      <div className="hidden shrink-0 border-t border-line p-2 lg:block">
        <Button
          variant="ghost"
          size="sm"
          onClick={toggle}
          className="w-full gap-2 overflow-hidden px-2 text-ink-muted"
          aria-label={isRail ? "展开侧边栏" : "折叠侧边栏"}
          aria-expanded={!isRail}
          title={isRail ? "展开侧边栏" : "折叠侧边栏"}
        >
          <PanelLeftClose
            className={cn(
              "shrink-0 transition-transform duration-200 ease-instrument",
              isRail && "rotate-180",
            )}
          />
          <span
            className={cn("whitespace-nowrap text-[13px]", labelMotion)}
            style={{ maxWidth: footerSpace, opacity: textOpacity }}
          >
            折叠导航
          </span>
        </Button>
        <p
          className={cn(
            "mt-1 overflow-hidden px-1 text-[10px] leading-tight text-ink-muted/75",
            blockMotion,
          )}
          style={{
            maxHeight: Math.min(32, Math.max(0, layoutWidth - 210)),
            opacity: fadeByWidth(layoutWidth, 210, 248),
          }}
        >
          拖动边缘调宽 · 拖到底收起 · 图标态向右拖展开
        </p>
      </div>

      {/*
        宽度拖拽手柄（桌面端常驻，图标态同样可拖）。
        命中区 16px：棱线内外各 8px，靠近边框即可按住拖动；
        展开时向左拖到底收起，图标态向右拖回展开；拖进收起区显示左箭头。
      */}
      {isDesktop && (
        <div
          {...separatorProps}
          title="拖动调整宽度：向左拖到底收起，图标态向右拖展开，双击复位"
          className="group absolute inset-y-0 -right-2 z-30 w-4 cursor-col-resize touch-none select-none outline-none"
        >
          <span
            aria-hidden="true"
            className={cn(
              "absolute inset-y-0 right-2 w-px transition-colors",
              collapsePending || dragging
                ? "bg-brand"
                : "bg-line group-hover:bg-brand/60 group-focus-visible:bg-brand",
            )}
          />
          <span
            aria-hidden="true"
            className={cn(
              "absolute top-1/2 right-2 h-10 w-[3px] -translate-y-1/2 rounded-full bg-brand transition-opacity",
              dragging || collapsePending
                ? "opacity-100"
                : "opacity-0 group-hover:opacity-60 group-focus-visible:opacity-100",
            )}
          />
          {collapsePending && (
            <span
              aria-hidden="true"
              className="absolute top-1/2 right-5 flex size-5 -translate-y-1/2 items-center justify-center rounded-full bg-brand text-brand-ink shadow-card"
            >
              <ChevronLeft className="size-3" />
            </span>
          )}
        </div>
      )}
    </aside>
  );
}

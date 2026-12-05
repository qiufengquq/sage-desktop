import { useCallback, useEffect, useRef, useState } from "react";
import {
  clampSidebarDragWidth,
  clampSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_RAIL_WIDTH,
} from "@/app/store/ui-store";

const KEY_STEP = 16;
const KEY_STEP_LARGE = 48;
/** 拖到这条线以内松手即收起为图标栏；比展开下限低 40px，留出缓冲 */
const COLLAPSE_AT_WIDTH = SIDEBAR_MIN_WIDTH - 40;

interface SidebarResizeOptions {
  /** 展开态宽度（px），来自 store；折叠时仍是"下次展开"的宽度 */
  width: number;
  /** 当前实际渲染宽度：折叠时是图标栏宽度，拖动以此为起点 */
  currentWidth: number;
  /** 拖动结束后的宽度提交，调用方负责写入 store 并做最终收敛 */
  onWidthChange: (width: number) => void;
  /** 拖到图标栏宽度附近松手：收起 */
  onCollapse?: () => void;
  /** 从图标栏向右拖出并松手：展开 */
  onExpand?: () => void;
  /** 移动端等场景禁用拖拽 */
  disabled?: boolean;
}

/**
 * 侧边栏边缘拖拽。
 * - 起点取"当前实际渲染宽度"，因此图标态也能直接向右拖回展开；
 * - 拖动中实时产出 previewWidth（可一路小于展开下限，直至图标栏宽度），
 *   松手时再提交：低于收起线则折叠，否则写回 store 并展开；
 * - 键盘：方向键 ±16px（Shift ±48px），Home/End 跳到最小/最大，Enter 恢复默认；
 *   图标态下按 →/↑/Enter 直接展开；
 * - Esc 取消本次拖动并回到起始宽度；
 * - 窗口尺寸变化时重新收敛宽度，避免窄窗口挤压主内容。
 */
export function useSidebarResize({
  width,
  currentWidth,
  onWidthChange,
  onCollapse,
  onExpand,
  disabled = false,
}: SidebarResizeOptions) {
  const [dragging, setDragging] = useState(false);
  /** 拖动中的实时宽度；非拖动时为 null，由 store 决定最终宽度 */
  const [previewWidth, setPreviewWidth] = useState<number | null>(null);

  const draggingRef = useRef(false);
  const previewRef = useRef<number | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const startXRef = useRef(0);
  const startWidthRef = useRef(width);
  // 事件回调里读最新宽度，避免渲染期写 ref
  const widthRef = useRef(width);
  useEffect(() => {
    widthRef.current = width;
  }, [width]);

  const finish = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    previewRef.current = null;
    pointerIdRef.current = null;
    setDragging(false);
    setPreviewWidth(null);
    document.body.style.removeProperty("cursor");
    document.body.style.removeProperty("user-select");
  }, []);

  // 卸载或被禁用（折叠 / 切到移动端）时兜底还原全局样式，避免光标卡住
  useEffect(() => finish, [finish]);
  useEffect(() => {
    if (disabled) finish();
  }, [disabled, finish]);

  // 窗口变窄时把宽度拉回合法区间（拖动中不打断手势）
  useEffect(() => {
    if (disabled) return undefined;
    const onResize = () => {
      if (draggingRef.current) return;
      const next = clampSidebarWidth(widthRef.current);
      if (next !== widthRef.current) onWidthChange(next);
    };
    window.addEventListener("resize", onResize);
    onResize();
    return () => window.removeEventListener("resize", onResize);
  }, [disabled, onWidthChange]);

  // 拖动中按 Esc 放弃本次调整
  useEffect(() => {
    if (!dragging) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      finish();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dragging, finish]);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    startXRef.current = event.clientX;
    // 用当前渲染宽度作起点：图标态下就是 68px，向右拖即可连续展开
    startWidthRef.current = currentWidth;
    pointerIdRef.current = event.pointerId;
    draggingRef.current = true;
    previewRef.current = currentWidth;
    setDragging(true);
    setPreviewWidth(currentWidth);
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    const next = clampSidebarDragWidth(
      startWidthRef.current + (event.clientX - startXRef.current),
    );
    if (next === previewRef.current) return;
    previewRef.current = next;
    setPreviewWidth(next);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const preview = previewRef.current;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    finish();
    if (preview === null) return;
    if (preview < COLLAPSE_AT_WIDTH) {
      // store 里的展开宽度保持不变，下次展开回到原尺寸
      onCollapse?.();
      return;
    }
    onWidthChange(preview);
    // 从图标栏拖出来时要同时展开；本来已展开则是一次幂等的置位
    onExpand?.();
  };

  const onDoubleClick = () => {
    if (disabled) return;
    onWidthChange(SIDEBAR_DEFAULT_WIDTH);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;

    // 图标态：向右/向上/回车直接展开回上次的宽度
    if (currentWidth <= SIDEBAR_RAIL_WIDTH + 4) {
      if (event.key !== "ArrowRight" && event.key !== "ArrowUp" && event.key !== "Enter") {
        return;
      }
      event.preventDefault();
      onWidthChange(clampSidebarWidth(widthRef.current));
      onExpand?.();
      return;
    }

    const step = event.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    let next: number;
    switch (event.key) {
      case "ArrowLeft":
        next = widthRef.current - step;
        break;
      case "ArrowRight":
        next = widthRef.current + step;
        break;
      case "Home":
        next = SIDEBAR_MIN_WIDTH;
        break;
      case "End":
        next = SIDEBAR_MAX_WIDTH;
        break;
      case "Enter":
        next = SIDEBAR_DEFAULT_WIDTH;
        break;
      default:
        return;
    }
    event.preventDefault();
    onWidthChange(clampSidebarWidth(next));
  };

  return {
    dragging,
    previewWidth,
    /** 已拖进收起区间：松手即折叠，用于手柄上的提示 */
    collapsePending: previewWidth !== null && previewWidth < COLLAPSE_AT_WIDTH,
    separatorProps: {
      role: "separator" as const,
      "aria-orientation": "vertical" as const,
      "aria-label": "调整侧边栏宽度，向左拖到底可收起，向右拖可展开",
      "aria-controls": "app-sidebar",
      "aria-valuemin": SIDEBAR_RAIL_WIDTH,
      "aria-valuemax": SIDEBAR_MAX_WIDTH,
      "aria-valuenow": Math.round(previewWidth ?? currentWidth),
      tabIndex: 0,
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: finish,
      onLostPointerCapture: finish,
      onDoubleClick,
      onKeyDown,
    },
  };
}

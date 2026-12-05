import { useCallback, useSyncExternalStore } from "react";

/**
 * 订阅 CSS 媒体查询。
 * 用 useSyncExternalStore 而不是 useState + useEffect，首帧就能拿到真实值，
 * 避免"先按手机渲染、再跳到桌面"的布局闪动。
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    [query],
  );

  const getSnapshot = useCallback(() => window.matchMedia(query).matches, [query]);

  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** 桌面端断点，与 Tailwind 的 lg（1024px）保持一致 */
export function useIsDesktop() {
  return useMediaQuery("(min-width: 1024px)");
}

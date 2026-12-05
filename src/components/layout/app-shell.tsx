import { Outlet, useNavigate } from "react-router";
import { useCallback } from "react";
import { useUiStore } from "@/app/store/ui-store";
import { useHotkey } from "@/hooks/use-hotkey";
import { cn } from "@/lib/utils";
import { AppSidebar } from "./app-sidebar";
import { AppHeader } from "./app-header";
import { CommandPalette } from "./command-palette";

export function AppShell() {
  const navigate = useNavigate();
  const setCommandOpen = useUiStore((s) => s.setCommandOpen);
  const mobileSidebarOpen = useUiStore((s) => s.sidebarMobileOpen);
  const setMobileSidebarOpen = useUiStore((s) => s.setSidebarMobileOpen);

  const openCommand = useCallback(
    (event: KeyboardEvent) => {
      event.preventDefault();
      setCommandOpen(true);
    },
    [setCommandOpen],
  );

  const openChat = useCallback(
    (event: KeyboardEvent) => {
      event.preventDefault();
      navigate("/chat");
    },
    [navigate],
  );

  useHotkey({ key: "k", meta: true }, openCommand);
  useHotkey({ key: "k", ctrl: true }, openCommand);
  useHotkey({ key: "j", meta: true }, openChat);
  useHotkey({ key: "j", ctrl: true }, openChat);

  return (
    <div className="flex h-screen overflow-hidden bg-paper text-ink">
      <a
        href="#main-content"
        onClick={(event) => {
          // HashRouter 下改 hash 会被当成路由跳转（变成 404），这里改为脚本聚焦
          event.preventDefault();
          const main = document.getElementById("main-content");
          if (!main) return;
          main.scrollIntoView();
          main.focus();
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-sm focus:bg-surface focus:px-3 focus:py-2 focus:text-sm focus:shadow-pop"
      >
        跳到主内容
      </a>
      {/* 移动端抽屉遮罩：始终挂载以便做淡入淡出，桌面端隐藏 */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => setMobileSidebarOpen(false)}
        className={cn(
          "fixed inset-0 z-30 bg-black/30 backdrop-blur-[1px] transition-opacity duration-200 lg:hidden",
          mobileSidebarOpen ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      />
      <AppSidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <AppHeader />
        <main
          id="main-content"
          tabIndex={-1}
          className="min-h-0 flex-1 overflow-y-auto focus:outline-none"
        >
          <Outlet />
        </main>
      </div>
      <CommandPalette />
    </div>
  );
}

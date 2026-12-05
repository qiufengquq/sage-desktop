import {
  Bot,
  CalendarClock,
  ClipboardCheck,
  Dumbbell,
  LayoutDashboard,
  Network,
  Settings,
  Sparkles,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  id: string;
  path: string;
  label: string;
  labelEn: string;
  description: string;
  icon: LucideIcon;
}

const DASHBOARD: NavItem = {
  id: "dashboard",
  path: "/",
  label: "首页",
  labelEn: "Dashboard",
  description: "今日任务、进度与快速开始",
  icon: LayoutDashboard,
};

const CHAT: NavItem = {
  id: "chat",
  path: "/chat",
  label: "AI 对话",
  labelEn: "AI Chat",
  description: "基于知识库已有条目的练习对话",
  icon: Bot,
};

const PLANNER: NavItem = {
  id: "planner",
  path: "/planner",
  label: "学习规划",
  labelEn: "Study Planner",
  description: "基于能力画像的学习计划",
  icon: Sparkles,
};

const KNOWLEDGE: NavItem = {
  id: "knowledge",
  path: "/knowledge",
  label: "知识库",
  labelEn: "Knowledge Base",
  description: "图谱、单词、语法与句子管理",
  icon: Network,
};

const SETTINGS: NavItem = {
  id: "settings",
  path: "/settings",
  label: "设置",
  labelEn: "Settings",
  description: "资料、提醒、外观与同步",
  icon: Settings,
};

/**
 * 主导航：AI 对话与首页同级，是产品的核心入口；
 * 其余页面归入对应主入口的页面内部。
 */
export const NAV_ITEMS: NavItem[] = [DASHBOARD, CHAT, PLANNER, KNOWLEDGE, SETTINGS];

/** 归入「首页」的学习模块 */
export const HOME_MODULES: NavItem[] = [
  {
    id: "assessment",
    path: "/assessment",
    label: "测评",
    labelEn: "Assessment",
    description: "词汇、语法与口语能力检测",
    icon: ClipboardCheck,
  },
  {
    id: "review",
    path: "/review",
    label: "复习",
    labelEn: "Review",
    description: "到期条目的回忆与自评",
    icon: CalendarClock,
  },
  {
    id: "training",
    path: "/training",
    label: "训练",
    labelEn: "Training",
    description: "词汇、语法与口语训练场",
    icon: Dumbbell,
  },
];

/** 全部可跳转页面（主导航 + 归档模块），供命令面板与面包屑使用 */
export const ALL_PAGES: NavItem[] = [
  ...NAV_ITEMS.slice(0, 2),
  ...HOME_MODULES,
  ...NAV_ITEMS.slice(2),
];

/** 当前路径对应的页面；归档模块会带上所属主入口 */
export function findNavPage(pathname: string): { item: NavItem; parent?: NavItem } {
  if (pathname === "/") return { item: DASHBOARD };

  // "/" 会匹配任何路径，必须排除，否则子页永远先命中首页
  const root = NAV_ITEMS.find(
    (item) => item.path !== "/" && pathname.startsWith(item.path),
  );
  if (root) return { item: root };

  const homeModule = HOME_MODULES.find((item) => pathname.startsWith(item.path));
  if (homeModule) return { item: homeModule, parent: DASHBOARD };

  return { item: DASHBOARD };
}

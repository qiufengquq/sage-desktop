import { ChatPanel } from "./chat-panel";

/**
 * AI 对话页（一级导航，与首页同级）。
 *
 * 不套页面容器或卡片外框：对话直接铺满整个主内容区，
 * 练习草案、消息与输入统一在同一层界面里。
 */
export function ChatPage() {
  return <ChatPanel />;
}

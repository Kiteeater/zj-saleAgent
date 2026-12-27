import { FolderKanban, ListChecks, Sparkles, Users } from "lucide-react";
import { type ActiveNav, useWorkspaceStore } from "../store/useWorkspaceStore";

const NAV_ITEMS: Array<{
  id: ActiveNav;
  label: string;
  desc: string;
  icon: typeof FolderKanban;
}> = [
  { id: "projects", label: "项目", desc: "项目管理、能力边界与分口径草稿", icon: FolderKanban },
  { id: "chat", label: "Agent", desc: "材料导入归档、进度追问与纠错改稿", icon: Sparkles },
  { id: "todos", label: "待办", desc: "销售待办与承诺跟进", icon: ListChecks },
  { id: "people", label: "人物", desc: "干系人关系网、新动态与口径红线", icon: Users },
];

export function ObsidianRail() {
  const { activeNav, setActiveNav, globalPeopleStats, peopleGraph, isStreamingChat } =
    useWorkspaceStore();

  const unreadCount = globalPeopleStats.unreadCount || (peopleGraph?.stats.unreadCount ?? 0);
  const redlineCount =
    globalPeopleStats.redlineAlertCount || (peopleGraph?.stats.redlineAlertCount ?? 0);

  return (
    <nav className="obsidian-rail" aria-label="主视图导航">
      <div className="rail-group">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeNav === item.id;

          return (
            <button
              key={item.id}
              type="button"
              className={`rail-item ${active ? "active" : ""}`}
              aria-current={active ? "page" : undefined}
              title={item.desc}
              onClick={() => setActiveNav(item.id)}
            >
              <span className="rail-icon-wrap">
                <Icon size={19} strokeWidth={active ? 2.1 : 1.75} aria-hidden="true" />
                {item.id === "people" && unreadCount > 0 && (
                  <span className="rail-badge-blue" aria-label={`${unreadCount} 位人物有新动态`}>
                    {unreadCount}
                  </span>
                )}
                {item.id === "people" && unreadCount === 0 && redlineCount > 0 && (
                  <span
                    className="rail-dot-alert"
                    aria-label={`${redlineCount} 位人物涉红线告警`}
                  />
                )}
                {item.id === "chat" && isStreamingChat && (
                  <span className="rail-dot-live" aria-label="Agent 正在处理" />
                )}
              </span>
              <span className="rail-label">{item.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

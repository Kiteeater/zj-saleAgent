import { FolderTree, MessageSquareText, Network } from "lucide-react";
import { type ActiveNav, useWorkspaceStore } from "../store/useWorkspaceStore";

const NAV_ITEMS: Array<{
  id: ActiveNav;
  label: string;
  desc: string;
  icon: typeof Network;
}> = [
  { id: "people", label: "人物", desc: "Obsidian 人物关系组织网与新动态蓝点", icon: Network },
  { id: "chat", label: "聊天", desc: "导入会话材料、进度对话与纠错改稿", icon: MessageSquareText },
  { id: "projects", label: "项目", desc: "项目文件库、过往进度与原话溯源", icon: FolderTree },
];

const ACTIVE_JOB_STATUSES = new Set(["queued", "parsing", "planning", "validating", "publishing"]);

export function ObsidianRail() {
  const { activeNav, setActiveNav, peopleGraph, isStreamingChat, archiveJobs, vaultOverview } =
    useWorkspaceStore();

  const unreadCount = peopleGraph?.stats.unreadCount ?? 0;
  const redlineCount = peopleGraph?.stats.redlineAlertCount ?? 0;
  const fileCount = vaultOverview?.notes.length ?? 0;
  const hasRunningJob = archiveJobs.some((job) => ACTIVE_JOB_STATUSES.has(job.status));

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
                {item.id === "chat" && (isStreamingChat || hasRunningJob) && (
                  <span className="rail-dot-live" aria-label="Agent 正在处理" />
                )}
              </span>
              <span className="rail-label">{item.label}</span>
              {item.id === "projects" && fileCount > 0 && (
                <span className="rail-meta-count" aria-hidden="true">
                  {fileCount} 篇
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="rail-footer">
        <div className="rail-vault-pill" title="规整 Markdown Vault + 受控搜索 Skill">
          Vault
          <br />
          Skill
        </div>
      </div>
    </nav>
  );
}

import { Compass, FileText, Loader2, RotateCcw, Search, Settings, User, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AgentChatView } from "./components/AgentChatView";
import { ObsidianRail } from "./components/ObsidianRail";
import { PeopleGraphView } from "./components/PeopleGraphView";
import { ProjectVaultView } from "./components/ProjectVaultView";
import { SettingsModal } from "./components/SettingsModal";
import { PROJECT_NOTE_PATHS, useWorkspaceStore } from "./store/useWorkspaceStore";

export function App() {
  const {
    loading,
    error,
    health,
    project,
    activeNav,
    llmOverride,
    globalSearchQuery,
    globalSearchHits,
    isSearchingVault,
    loadWorkspaceAll,
    setShowSettingsModal,
    resetDemoProject,
    runGlobalSearch,
    clearGlobalSearch,
    jumpToPerson,
    jumpToVaultNote,
    setSelectedMaterialId,
  } = useWorkspaceStore();

  const [searchOpen, setSearchOpen] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void loadWorkspaceAll("scene-c-yanhu");
  }, [loadWorkspaceAll]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, []);

  const llmReady = Boolean(llmOverride.apiKey || health?.llmConfigured);
  const effectiveModel = llmOverride.model || health?.model || "未配置模型";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-mark">
            <span className="brand-icon" aria-hidden="true">
              <Compass size={16} />
            </span>
            <span className="brand-name">沧汀 Vault</span>
          </div>

          {project && (
            <div className="project-pill">
              <span className="project-code num-tabular">{project.code}</span>
              <span className="project-pill-name">{project.name}</span>
            </div>
          )}
        </div>

        <div ref={searchWrapRef} className="global-search-wrap">
          <Search size={14} className="global-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="global-search-input"
            aria-label="全局检索 Vault 笔记、对话原句和人物"
            placeholder="搜索笔记、原对话、[[人物]]（支持栏屋山↔拦污栅）…"
            value={globalSearchQuery}
            onFocus={() => setSearchOpen(true)}
            onChange={(e) => {
              setSearchOpen(true);
              void runGlobalSearch(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setSearchOpen(false);
                clearGlobalSearch();
              }
            }}
          />
          {globalSearchQuery && (
            <button
              type="button"
              className="global-search-clear"
              aria-label="清空搜索"
              onClick={() => {
                clearGlobalSearch();
                setSearchOpen(false);
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          )}

          {searchOpen && globalSearchQuery.trim() && (
            <section className="global-search-popover" aria-label="检索结果">
              {isSearchingVault ? (
                <div className="search-empty-row">正在检索知识库…</div>
              ) : globalSearchHits.length === 0 ? (
                <div className="search-empty-row">未找到匹配内容。</div>
              ) : (
                globalSearchHits.map((hit) => (
                  <button
                    key={`${hit.kind}-${hit.id}-${hit.lineStart}`}
                    type="button"
                    className="search-hit-row"
                    onClick={() => {
                      setSearchOpen(false);
                      if (hit.kind === "person") {
                        void jumpToPerson(hit.id);
                      } else if (hit.kind === "material") {
                        setSelectedMaterialId(hit.pathOrMaterialId);
                        void jumpToVaultNote(PROJECT_NOTE_PATHS.facts, "structured");
                      } else {
                        void jumpToVaultNote(hit.pathOrMaterialId);
                      }
                    }}
                  >
                    <div className="search-hit-top">
                      {hit.kind === "person" ? (
                        <User size={12} aria-hidden="true" />
                      ) : (
                        <FileText size={12} aria-hidden="true" />
                      )}
                      <span className="search-hit-title">{hit.title}</span>
                      <span className="badge badge-neutral num-tabular">L{hit.lineStart}</span>
                    </div>
                    <p className="search-hit-snippet">{hit.snippet}</p>
                  </button>
                ))
              )}
            </section>
          )}
        </div>

        <div className="topbar-actions">
          <span
            className={`status-pill ${llmReady ? "" : "is-warn"}`}
            title="DeepSeek Harness 业务沙箱（已禁用 Shell 工具）"
          >
            <span className={`status-dot ${llmReady ? "" : "is-warn"}`} aria-hidden="true" />
            <span className="status-pill-label">
              {llmReady ? `Harness · ${effectiveModel}` : "离线解析态"}
            </span>
          </span>

          <button
            type="button"
            className="btn btn-sm"
            aria-label="模型设置"
            title="配置 OpenAI 兼容模型接口"
            onClick={() => setShowSettingsModal(true)}
          >
            <Settings size={14} aria-hidden="true" />
            <span className="btn-label-desktop">模型设置</span>
          </button>

          <button
            type="button"
            className="btn btn-sm"
            aria-label="重置演示"
            title="恢复场景 C 初始演示数据"
            onClick={() => {
              if (window.confirm("确定将场景 C 重置回初始 Vault 笔记、人物状态和 5 份材料吗？")) {
                void resetDemoProject();
              }
            }}
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span className="btn-label-desktop">重置演示</span>
          </button>
        </div>
      </header>

      <div className="obsidian-body">
        <ObsidianRail />

        <main className="obsidian-stage">
          {loading && !project ? (
            <div className="center-state">
              <Loader2 size={18} className="spin" aria-hidden="true" />
              <span>正在加载沧汀 Obsidian 知识库……</span>
            </div>
          ) : error ? (
            <div className="center-state is-error">加载失败：{error}</div>
          ) : activeNav === "people" ? (
            <PeopleGraphView />
          ) : activeNav === "chat" ? (
            <AgentChatView />
          ) : (
            <ProjectVaultView />
          )}
        </main>
      </div>

      <SettingsModal />
    </div>
  );
}

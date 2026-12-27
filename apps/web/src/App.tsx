import {
  Check,
  ChevronDown,
  Compass,
  FileText,
  FolderPlus,
  Loader2,
  Moon,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sun,
  User,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AgentChatView } from "./components/AgentChatView";
import { CreateProjectModal } from "./components/CreateProjectModal";
import { ObsidianRail } from "./components/ObsidianRail";
import { PeopleGraphView } from "./components/PeopleGraphView";
import { ProjectVaultView } from "./components/ProjectVaultView";
import { SettingsModal } from "./components/SettingsModal";
import { useWorkspaceStore } from "./store/useWorkspaceStore";

function readThemePref(): string | null {
  try {
    return localStorage.getItem("cangting_theme");
  } catch {
    return null;
  }
}

function saveThemePref(theme: "light" | "dark") {
  try {
    localStorage.setItem("cangting_theme", theme);
  } catch {}
}

function ThemeButton() {
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = readThemePref();
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const sync = () => {
      if (!readThemePref()) {
        setTheme(media.matches ? "dark" : "light");
      }
    };
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  const dark = theme === "dark";
  const label = dark ? "切换浅色模式" : "切换深色模式";

  return (
    <button
      type="button"
      className="nav-tool"
      title={label}
      aria-label={label}
      onClick={() => {
        const next = dark ? "light" : "dark";
        saveThemePref(next);
        setTheme(next);
      }}
    >
      {dark ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
    </button>
  );
}

export function App() {
  const {
    loading,
    error,
    health,
    projects,
    project,
    activeNav,
    llmOverride,
    globalSearchQuery,
    globalSearchHits,
    isSearchingVault,
    toasts,
    dismissToast,
    bootstrapWorkspace,
    switchProject,
    setActiveNav,
    setShowSettingsModal,
    setShowCreateProjectModal,
    resetDemoProject,
    runGlobalSearch,
    clearGlobalSearch,
    jumpToPerson,
    jumpToVaultNote,
    setSelectedMaterialId,
  } = useWorkspaceStore();

  const [searchOpen, setSearchOpen] = useState(false);
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const projectMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    void bootstrapWorkspace();
  }, [bootstrapWorkspace]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
      if (projectMenuRef.current && !projectMenuRef.current.contains(e.target as Node)) {
        setProjectMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
        setSearchOpen(true);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, []);

  const llmReady = Boolean(llmOverride.apiKey || health?.llmConfigured);
  const effectiveModel = llmOverride.model || health?.model || "离线解析态";
  const isDemoProject = project?.id === "scene-c-yanhu";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="brand-mark"
            aria-label="沧汀 Vault 首页"
            onClick={() => setActiveNav("chat")}
          >
            <span className="brand-emblem" aria-hidden="true">
              <Compass size={16} />
            </span>
            <span className="brand-wordmark">
              <span className="brand-title">沧汀 Vault</span>
              <span className="brand-tag">Obsidian</span>
            </span>
          </button>
        </div>

        <div ref={searchWrapRef} className="global-search-wrap">
          <Search size={14} className="global-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="global-search-input"
            aria-label="全局检索 Vault 笔记、对话原句和人物"
            placeholder="检索当前项目笔记、原始对话、[[人物]]…"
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
          {!globalSearchQuery && <kbd className="global-search-kbd">⌘K</kbd>}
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
                        void jumpToVaultNote("facts", "structured");
                      } else {
                        void jumpToVaultNote(hit.pathOrMaterialId);
                      }
                    }}
                  >
                    <div className="search-hit-top">
                      {hit.kind === "person" ? (
                        <User size={13} aria-hidden="true" />
                      ) : (
                        <FileText size={13} aria-hidden="true" />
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

        <div className="topbar-right">
          <button
            type="button"
            className="nav-tool"
            aria-label="模型设置"
            title={`模型设置 · ${llmReady ? `Harness · ${effectiveModel}` : "未配置 API Key（点击设置）"}`}
            onClick={() => setShowSettingsModal(true)}
          >
            <SlidersHorizontal size={17} aria-hidden="true" />
            <span
              className={`nav-tool-dot ${llmReady ? "nav-tool-dot--ok" : "nav-tool-dot--warn"}`}
              aria-hidden="true"
            />
          </button>

          <ThemeButton />

          {isDemoProject && (
            <button
              type="button"
              className="nav-tool"
              aria-label="重置演示"
              title="恢复场景 C 初始演示数据"
              onClick={() => {
                if (window.confirm("确定将场景 C 重置回初始 Vault 笔记、人物状态和 5 份材料吗？")) {
                  void resetDemoProject();
                }
              }}
            >
              <RotateCcw size={16} aria-hidden="true" />
            </button>
          )}

          <span className="brand-divider" aria-hidden="true" />

          <div ref={projectMenuRef} className="project-switcher-wrap">
            {project ? (
              <button
                type="button"
                className="nav-project"
                aria-expanded={projectMenuOpen}
                aria-haspopup="menu"
                title={`切换项目 · ${project.code || project.id} ${project.name}`}
                onClick={() => setProjectMenuOpen((open) => !open)}
              >
                {project.code && (
                  <span className="nav-project-code num-tabular">{project.code}</span>
                )}
                <span className="nav-project-name">{project.name}</span>
                <ChevronDown size={14} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowCreateProjectModal(true)}
              >
                <FolderPlus size={14} aria-hidden="true" />
                新建项目
              </button>
            )}

            {projectMenuOpen && (
              <div className="project-switcher-popover" role="menu" aria-label="切换或新建项目">
                <div className="project-switcher-list">
                  {projects.map((p) => {
                    const active = p.id === project?.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="menuitem"
                        className={`project-switcher-item ${active ? "is-active" : ""}`}
                        onClick={() => {
                          setProjectMenuOpen(false);
                          if (!active) {
                            void switchProject(p.id);
                          } else {
                            setActiveNav("projects");
                          }
                        }}
                      >
                        <div className="project-switcher-main">
                          <span className="project-switcher-name">{p.name}</span>
                          {p.code && (
                            <span className="project-switcher-code num-tabular">{p.code}</span>
                          )}
                        </div>
                        {active && <Check size={14} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
                <div className="project-switcher-footer">
                  <button
                    type="button"
                    className="project-switcher-create"
                    onClick={() => {
                      setProjectMenuOpen(false);
                      setShowCreateProjectModal(true);
                    }}
                  >
                    <FolderPlus size={14} aria-hidden="true" />
                    <span>新建项目</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </header>

      <div className="obsidian-body">
        <ObsidianRail />

        <main className="obsidian-stage">
          {loading ? (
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
      <CreateProjectModal />

      {toasts.length > 0 && (
        <output className="toast-stack" aria-live="polite">
          {toasts.map((toast) => (
            <button
              key={toast.id}
              type="button"
              className={`toast toast--${toast.kind}`}
              onClick={() => dismissToast(toast.id)}
            >
              {toast.text}
            </button>
          ))}
        </output>
      )}
    </div>
  );
}

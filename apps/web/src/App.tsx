import {
  Compass,
  FileText,
  Loader2,
  Moon,
  Search,
  SlidersHorizontal,
  Sun,
  User,
  X,
} from "lucide-react";
import { MotionConfig } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Toaster } from "sonner";
import { AgentAskFloat } from "./components/AgentAskFloat";
import { AgentChatView } from "./components/AgentChatView";
import { CreateProjectModal } from "./components/CreateProjectModal";
import { ObsidianRail } from "./components/ObsidianRail";
import { PeopleGraphView } from "./components/PeopleGraphView";
import { PersonDetailDrawer } from "./components/PersonDetailDrawer";
import { ProjectVaultView } from "./components/ProjectVaultView";
import { SalesTodos } from "./components/SalesTodos";
import { SettingsModal } from "./components/SettingsModal";
import { DEFAULT_PROJECT_ID, useWorkspaceStore } from "./store/useWorkspaceStore";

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
  } catch {
    // ignore storage errors
  }
}

function ThemeButton({
  theme,
  onToggle,
}: {
  theme: "light" | "dark";
  onToggle: (next: "light" | "dark") => void;
}) {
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
        onToggle(next);
      }}
    >
      {dark ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
    </button>
  );
}

const SEARCH_KIND_LABEL = {
  person: "相关人员",
  material: "原始材料",
  note: "项目笔记",
} as const;

export function App() {
  const {
    loading,
    error,
    health,
    project,
    conversation,
    activeNav,
    llmOverride,
    globalSearchQuery,
    globalSearchHits,
    isSearchingVault,
    bootstrapWorkspace,
    setActiveNav,
    setProjectsSubView,
    openProjectDetail,
    setShowSettingsModal,
    runGlobalSearch,
    clearGlobalSearch,
    jumpToPerson,
    jumpToVaultNote,
    setSelectedMaterialId,
    setSelectedKnowledgeDocId,
  } = useWorkspaceStore();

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

  const [searchOpen, setSearchOpen] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void bootstrapWorkspace();
  }, [bootstrapWorkspace]);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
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
  const effectiveModel = llmOverride.model || health?.model || "未配置模型";

  return (
    <MotionConfig reducedMotion="user">
      <div className="app-shell">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="brand-mark"
              aria-label="沧汀工作台首页"
              onClick={() => {
                setActiveNav("projects");
                setProjectsSubView("list");
              }}
            >
              <span className="brand-emblem" aria-hidden="true">
                <Compass size={15} />
              </span>
              <span className="brand-title">沧汀</span>
            </button>
          </div>

          <div ref={searchWrapRef} className="global-search-wrap">
            <Search size={14} className="global-search-icon" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="search"
              className="global-search-input"
              aria-label="搜索项目、人员或原话"
              placeholder="搜索…"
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
                  <div className="search-empty-row">正在检索…</div>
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
                          setSelectedKnowledgeDocId(`material:${hit.pathOrMaterialId}`);
                          void openProjectDetail(
                            hit.projectId ?? project?.id ?? DEFAULT_PROJECT_ID,
                            "knowledge",
                            "materials",
                          );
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
                        <span className="badge badge-neutral">{SEARCH_KIND_LABEL[hit.kind]}</span>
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
              className="model-status-btn"
              aria-label="模型与工作区设置"
              title={llmReady ? `已连接 ${effectiveModel}` : "离线可用，点击配置模型"}
              onClick={() => setShowSettingsModal(true)}
            >
              <span
                className={`dot-indicator ${llmReady ? "dot-ok" : "dot-neutral"}`}
                aria-hidden="true"
              />
              <span className="model-status-label">{llmReady ? "模型就绪" : "离线模式"}</span>
              <SlidersHorizontal size={13} className="model-status-icon" aria-hidden="true" />
            </button>

            <ThemeButton theme={theme} onToggle={setTheme} />
          </div>
        </header>

        <div className="obsidian-body">
          <ObsidianRail />

          <main className="obsidian-stage">
            {loading && !project ? (
              <div className="center-state">
                <Loader2 size={18} className="spin" aria-hidden="true" />
                <span>正在加载工作空间…</span>
              </div>
            ) : error ? (
              <div className="center-state is-error">加载失败：{error}</div>
            ) : activeNav === "todos" ? (
              <SalesTodos modelReady={llmReady} />
            ) : activeNav === "people" ? (
              <PeopleGraphView />
            ) : activeNav === "chat" ? (
              <AgentChatView key={`${project?.id}:${conversation}`} />
            ) : (
              <ProjectVaultView />
            )}
          </main>

          <PersonDetailDrawer />
          <AgentAskFloat />
        </div>

        <SettingsModal />
        <CreateProjectModal />

        <Toaster
          position="bottom-right"
          theme={theme}
          richColors
          closeButton
          duration={4000}
          toastOptions={{ className: "cangting-sonner-toast" }}
        />
      </div>
    </MotionConfig>
  );
}

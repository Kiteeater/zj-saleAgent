import {
  Compass,
  Cpu,
  LayoutGrid,
  ListChecks,
  Loader2,
  Mail,
  MessageCircleQuestion,
  Play,
  RotateCcw,
  Settings,
  Sparkles,
  Square,
  Users,
} from "lucide-react";
import { useEffect } from "react";
import { AdvisorTab } from "./components/AdvisorTab";
import { KnowledgeCardsView } from "./components/KnowledgeCardsView";
import { MaterialsPane } from "./components/MaterialsPane";
import { SettingsModal } from "./components/SettingsModal";
import { type ActiveVaultTab, useWorkspaceStore } from "./store/useWorkspaceStore";

const TABS: Array<{ id: ActiveVaultTab; label: string; icon: typeof LayoutGrid }> = [
  { id: "all", label: "全部知识卡片", icon: LayoutGrid },
  { id: "truth_reconciliation", label: "1. 真相对账", icon: Sparkles },
  { id: "stakeholder_protocol", label: "2. 人物与红线", icon: Users },
  { id: "tech_boundary", label: "3. 技术与边界", icon: Cpu },
  { id: "action_roadmap", label: "4. 推进路线", icon: ListChecks },
  { id: "isolated_drafts", label: "5. 分口径草稿", icon: Mail },
  { id: "advisor", label: "副驾追问", icon: MessageCircleQuestion },
];

export function App() {
  const {
    loading,
    error,
    health,
    project,
    activeTab,
    isRunningAgent,
    hasPendingMaterialChanges,
    llmOverride,
    loadHealth,
    loadProject,
    setActiveTab,
    setShowSettingsModal,
    runAgent,
    cancelAgent,
    resetDemoProject,
  } = useWorkspaceStore();

  useEffect(() => {
    void loadHealth();
    void loadProject("scene-c-yanhu");
  }, [loadHealth, loadProject]);

  const effectiveModel = llmOverride.model || health?.model || "未配置模型";
  const llmReady = Boolean(llmOverride.apiKey || health?.llmConfigured);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-mark">
            <span className="brand-icon">
              <Compass size={17} />
            </span>
            <span>沧汀 · 销售知识卡片仓库</span>
          </div>

          {project && (
            <div className="project-badge">
              <span className="project-code">{project.code}</span>
              <span className="project-title-text">{project.name}</span>
              <span className="badge badge-brand">{project.sceneTag}</span>
            </div>
          )}
        </div>

        <div className="topbar-actions">
          <span className="status-pill" title="DeepSeek Harness 业务沙箱（已禁用 Shell 工具）">
            <span className={`status-dot ${llmReady ? "" : "warn"}`} />
            {llmReady ? `Harness · ${effectiveModel}` : "未配置 API Key"}
          </span>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowSettingsModal(true)}
            title="配置 OpenAI 兼容模型接口"
          >
            <Settings size={14} />
            模型设置
          </button>

          <button
            type="button"
            className="btn btn-sm"
            disabled={isRunningAgent}
            onClick={() => {
              if (window.confirm("确定将场景 C 重置回原始 5 份拜访材料和初始知识卡片吗？")) {
                void resetDemoProject();
              }
            }}
            title="恢复原始演示材料"
          >
            <RotateCcw size={14} />
            重置演示
          </button>

          {isRunningAgent ? (
            <button type="button" className="btn btn-danger btn-sm" onClick={cancelAgent}>
              <Square size={13} />
              中断运行
            </button>
          ) : (
            <button
              type="button"
              className={`btn btn-primary btn-sm ${hasPendingMaterialChanges ? "pulse-attention" : ""}`}
              onClick={() => void runAgent()}
            >
              <Play size={13} />
              {hasPendingMaterialChanges ? "重跑 Agent 更新卡片" : "运行 Agent 重新整理"}
            </button>
          )}
        </div>
      </header>

      {loading && !project ? (
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 10,
            color: "#64748b",
          }}
        >
          <Loader2 size={18} className="spin" />
          正在加载沧汀项目知识卡片仓库……
        </div>
      ) : error ? (
        <div
          style={{
            flex: 1,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#b91c1c",
          }}
        >
          加载失败：{error}
        </div>
      ) : (
        <main className="workspace-split">
          <MaterialsPane />

          <section className="vault-pane">
            <nav className="vault-tabs">
              {TABS.map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`vault-tab ${activeTab === t.id ? "active" : ""}`}
                    onClick={() => setActiveTab(t.id)}
                  >
                    <Icon size={14} />
                    {t.label}
                  </button>
                );
              })}
            </nav>

            <div className="vault-scroll">
              {activeTab === "advisor" ? <AdvisorTab /> : <KnowledgeCardsView />}
            </div>
          </section>
        </main>
      )}

      <SettingsModal />
    </div>
  );
}

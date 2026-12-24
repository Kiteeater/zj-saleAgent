import type {
  ActionRoadmapPayload,
  AgentTraceEvent,
  CardDiffItem,
  EvidenceQuote,
  IsolatedDraftsPayload,
  KnowledgeCardType,
  SourceMaterialType,
  StakeholderProtocolPayload,
  TechBoundaryPayload,
  TruthReconciliationPayload,
} from "@cangting/shared";
import { create } from "zustand";
import { type LlmOverrideConfig, apiClient, streamAgentRun } from "../lib/api";

export interface ProjectDTO {
  id: string;
  code: string;
  name: string;
  sceneTag: string;
  ownerOrg: string;
  channelOrg: string | null;
  salesRep: string;
  companyBackground: string;
  currentStage: string;
  estimatedAmount: string;
  updatedAt: number;
}

export interface MaterialDTO {
  id: string;
  projectId: string;
  type: SourceMaterialType;
  title: string;
  sourceAuthor: string;
  recordedAt: string;
  content: string;
  isUserAdded: boolean;
  sortOrder: number;
  updatedAt: number;
}

export interface KnowledgeCardDTO {
  id: string;
  projectId: string;
  runId: string;
  cardType: KnowledgeCardType;
  title: string;
  payload: Record<string, unknown>;
  changeStatus: "added" | "updated" | "resolved" | "unchanged";
  changeSummary: string | null;
  updatedAt: number;
}

export interface RunHistoryItemDTO {
  id: string;
  status: "running" | "completed" | "failed";
  triggerReason: string;
  modelName: string;
  policyViolationsIntercepted: number;
  durationMs: number | null;
  diffSummary: CardDiffItem[];
  createdAt: number;
}

export interface AdvisorMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  meta?: string;
}

export type ActiveVaultTab =
  | "all"
  | "truth_reconciliation"
  | "stakeholder_protocol"
  | "tech_boundary"
  | "action_roadmap"
  | "isolated_drafts"
  | "advisor";

interface WorkspaceState {
  loading: boolean;
  error: string | null;
  health: { llmConfigured: boolean; model: string; baseURL: string; harness: string } | null;
  project: ProjectDTO | null;
  materials: MaterialDTO[];
  cards: KnowledgeCardDTO[];
  runHistory: RunHistoryItemDTO[];
  latestDiff: CardDiffItem[];
  hasPendingMaterialChanges: boolean;

  // Interactive evidence highlight
  highlightedEvidence: EvidenceQuote | null;
  expandedMaterialId: string | null;

  // Navigation & UI state
  activeTab: ActiveVaultTab;
  showSettingsModal: boolean;

  // Agent SSE run state
  isRunningAgent: boolean;
  liveTrace: AgentTraceEvent[];
  agentRunError: string | null;
  abortController: AbortController | null;

  // Optional user-provided LLM override (stored only in memory/sessionStorage)
  llmOverride: LlmOverrideConfig;

  // Advisor chat
  advisorMessages: AdvisorMessage[];
  isAskingAdvisor: boolean;

  // Actions
  loadHealth: () => Promise<void>;
  loadProject: (projectId?: string) => Promise<void>;
  setActiveTab: (tab: ActiveVaultTab) => void;
  setShowSettingsModal: (open: boolean) => void;
  setLlmOverride: (cfg: LlmOverrideConfig) => void;
  focusEvidence: (evidence: EvidenceQuote) => void;
  clearEvidence: () => void;
  setExpandedMaterialId: (id: string | null) => void;

  addMaterial: (input: {
    type: SourceMaterialType;
    title: string;
    sourceAuthor: string;
    content: string;
    recordedAt?: string;
  }) => Promise<void>;
  updateMaterial: (materialId: string, content: string, title?: string) => Promise<void>;
  deleteMaterial: (materialId: string) => Promise<void>;
  toggleActionItem: (actionId: string, completed: boolean) => Promise<void>;
  resetDemoProject: () => Promise<void>;

  runAgent: (triggerReason?: string) => Promise<void>;
  cancelAgent: () => void;
  askAdvisor: (question: string) => Promise<void>;

  // Typed selectors
  getTruthCard: () => { card: KnowledgeCardDTO; payload: TruthReconciliationPayload } | null;
  getStakeholderCard: () => { card: KnowledgeCardDTO; payload: StakeholderProtocolPayload } | null;
  getTechCard: () => { card: KnowledgeCardDTO; payload: TechBoundaryPayload } | null;
  getRoadmapCard: () => { card: KnowledgeCardDTO; payload: ActionRoadmapPayload } | null;
  getDraftsCard: () => { card: KnowledgeCardDTO; payload: IsolatedDraftsPayload } | null;
}

const DEFAULT_PROJECT_ID = "scene-c-yanhu";

function loadSavedLlmOverride(): LlmOverrideConfig {
  try {
    const raw = sessionStorage.getItem("cangting_llm_override");
    return raw ? (JSON.parse(raw) as LlmOverrideConfig) : {};
  } catch {
    return {};
  }
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  loading: true,
  error: null,
  health: null,
  project: null,
  materials: [],
  cards: [],
  runHistory: [],
  latestDiff: [],
  hasPendingMaterialChanges: false,

  highlightedEvidence: null,
  expandedMaterialId: "mat-c-card",

  activeTab: "all",
  showSettingsModal: false,

  isRunningAgent: false,
  liveTrace: [],
  agentRunError: null,
  abortController: null,

  llmOverride: loadSavedLlmOverride(),

  advisorMessages: [],
  isAskingAdvisor: false,

  loadHealth: async () => {
    try {
      const res = await apiClient.api.health.$get();
      if (res.ok) {
        const data = await res.json();
        set({ health: data });
      }
    } catch {
      // ignore health probe error
    }
  },

  loadProject: async (projectId = DEFAULT_PROJECT_ID) => {
    set({ loading: true, error: null });
    try {
      const res = await apiClient.api.projects[":projectId"].$get({
        param: { projectId },
      });
      if (!res.ok) {
        throw new Error(`加载项目失败 (${res.status})`);
      }
      const data = await res.json();
      set({
        loading: false,
        project: data.project as ProjectDTO,
        materials: data.materials as MaterialDTO[],
        cards: data.cards as KnowledgeCardDTO[],
        runHistory: data.runHistory as RunHistoryItemDTO[],
        latestDiff: (data.latestRun?.diffSummary ?? []) as CardDiffItem[],
        liveTrace: (data.latestRun?.traceEvents ?? []) as AgentTraceEvent[],
      });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  setActiveTab: (tab) => set({ activeTab: tab }),
  setShowSettingsModal: (open) => set({ showSettingsModal: open }),
  setLlmOverride: (cfg) => {
    try {
      sessionStorage.setItem("cangting_llm_override", JSON.stringify(cfg));
    } catch {
      // ignore storage failure
    }
    set({ llmOverride: cfg });
  },

  focusEvidence: (evidence) => {
    set({
      highlightedEvidence: evidence,
      expandedMaterialId: evidence.materialId,
    });
    // Scroll target material into view smoothly
    requestAnimationFrame(() => {
      const el = document.getElementById(`material-item-${evidence.materialId}`);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  },

  clearEvidence: () => set({ highlightedEvidence: null }),
  setExpandedMaterialId: (id) => set({ expandedMaterialId: id }),

  addMaterial: async (input) => {
    const project = get().project;
    if (!project) return;
    const res = await apiClient.api.projects[":projectId"].materials.$post({
      param: { projectId: project.id },
      json: input,
    });
    if (!res.ok) {
      throw new Error("添加同步材料失败");
    }
    const data = await res.json();
    const created = data.material as MaterialDTO;
    set((s) => ({
      materials: [...s.materials, created],
      expandedMaterialId: created.id,
      hasPendingMaterialChanges: true,
    }));
  },

  updateMaterial: async (materialId, content, title) => {
    const project = get().project;
    if (!project) return;
    const res = await apiClient.api.projects[":projectId"].materials[":materialId"].$put({
      param: { projectId: project.id, materialId },
      json: { content, ...(title ? { title } : {}) },
    });
    if (!res.ok) {
      throw new Error("保存材料修改失败");
    }
    const data = await res.json();
    const updated = data.material as MaterialDTO;
    set((s) => ({
      materials: s.materials.map((m) => (m.id === materialId ? updated : m)),
      hasPendingMaterialChanges: true,
    }));
  },

  deleteMaterial: async (materialId) => {
    const project = get().project;
    if (!project) return;
    const res = await apiClient.api.projects[":projectId"].materials[":materialId"].$delete({
      param: { projectId: project.id, materialId },
    });
    if (!res.ok) {
      throw new Error("删除材料失败");
    }
    set((s) => ({
      materials: s.materials.filter((m) => m.id !== materialId),
      hasPendingMaterialChanges: true,
    }));
  },

  toggleActionItem: async (actionId, completed) => {
    const project = get().project;
    if (!project) return;
    const res = await apiClient.api.projects[":projectId"].actions[":actionId"].$patch({
      param: { projectId: project.id, actionId },
      json: { completed },
    });
    if (!res.ok) return;
    const data = await res.json();
    set((s) => ({
      cards: s.cards.map((c) =>
        c.cardType === "action_roadmap"
          ? { ...c, payload: { ...c.payload, actions: data.actions } }
          : c,
      ),
    }));
  },

  resetDemoProject: async () => {
    const project = get().project;
    if (!project) return;
    const res = await apiClient.api.projects[":projectId"].reset.$post({
      param: { projectId: project.id },
    });
    if (!res.ok) return;
    set({ hasPendingMaterialChanges: false, highlightedEvidence: null, advisorMessages: [] });
    await get().loadProject(project.id);
  },

  runAgent: async (triggerReason) => {
    const { project, isRunningAgent, llmOverride, hasPendingMaterialChanges } = get();
    if (!project || isRunningAgent) return;

    const controller = new AbortController();
    set({
      isRunningAgent: true,
      liveTrace: [],
      agentRunError: null,
      abortController: controller,
    });

    const reason =
      triggerReason ??
      (hasPendingMaterialChanges
        ? "同步/修改原始材料后重新整理知识卡片仓库"
        : "手动重新运行 DeepSeek Harness 整理");

    try {
      await streamAgentRun({
        projectId: project.id,
        triggerReason: reason,
        llmOverride,
        signal: controller.signal,
        onEvent: (event) => {
          set((s) => ({
            liveTrace: [...s.liveTrace, event],
            ...(event.type === "error" ? { agentRunError: event.message } : {}),
            ...(event.type === "complete" ? { latestDiff: event.diffSummary } : {}),
          }));
        },
      });
      set({ hasPendingMaterialChanges: false });
      await get().loadProject(project.id);
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        set({
          agentRunError: err instanceof Error ? err.message : String(err),
        });
      }
    } finally {
      set({ isRunningAgent: false, abortController: null });
    }
  },

  cancelAgent: () => {
    get().abortController?.abort();
    set({ isRunningAgent: false, abortController: null });
  },

  askAdvisor: async (question) => {
    const { project, llmOverride } = get();
    if (!project || !question.trim()) return;
    const userMsg: AdvisorMessage = {
      id: `u-${Date.now()}`,
      role: "user",
      content: question.trim(),
    };
    set((s) => ({
      advisorMessages: [...s.advisorMessages, userMsg],
      isAskingAdvisor: true,
    }));

    try {
      const res = await apiClient.api.projects[":projectId"].ask.$post({
        param: { projectId: project.id },
        json: {
          question: question.trim(),
          ...(llmOverride.apiKey ? { llmOverride } : {}),
        },
      });
      const data = await res.json();
      if (!res.ok || "error" in data) {
        throw new Error("error" in data ? data.error : "追问失败");
      }
      set((s) => ({
        advisorMessages: [
          ...s.advisorMessages,
          {
            id: `a-${Date.now()}`,
            role: "assistant",
            content: data.answer,
            meta: `${data.modelName} · ${(data.durationMs / 1000).toFixed(1)}s`,
          },
        ],
      }));
    } catch (err) {
      set((s) => ({
        advisorMessages: [
          ...s.advisorMessages,
          {
            id: `e-${Date.now()}`,
            role: "assistant",
            content: `⚠️ ${err instanceof Error ? err.message : String(err)}`,
          },
        ],
      }));
    } finally {
      set({ isAskingAdvisor: false });
    }
  },

  getTruthCard: () => {
    const card = get().cards.find((c) => c.cardType === "truth_reconciliation");
    return card ? { card, payload: card.payload as unknown as TruthReconciliationPayload } : null;
  },
  getStakeholderCard: () => {
    const card = get().cards.find((c) => c.cardType === "stakeholder_protocol");
    return card ? { card, payload: card.payload as unknown as StakeholderProtocolPayload } : null;
  },
  getTechCard: () => {
    const card = get().cards.find((c) => c.cardType === "tech_boundary");
    return card ? { card, payload: card.payload as unknown as TechBoundaryPayload } : null;
  },
  getRoadmapCard: () => {
    const card = get().cards.find((c) => c.cardType === "action_roadmap");
    return card ? { card, payload: card.payload as unknown as ActionRoadmapPayload } : null;
  },
  getDraftsCard: () => {
    const card = get().cards.find((c) => c.cardType === "isolated_drafts");
    return card ? { card, payload: card.payload as unknown as IsolatedDraftsPayload } : null;
  },
}));

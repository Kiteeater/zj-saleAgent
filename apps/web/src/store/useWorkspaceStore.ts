import type {
  ActionRoadmapPayload,
  AgentTraceEvent,
  AnchoredEvidenceLocation,
  ArchiveJobEventItem,
  ArchiveJobItem,
  CardDiffItem,
  ChatCitationItem,
  ChatMessage,
  ChatNoteChange,
  ChatPersonAlertChange,
  ConfirmArchiveJobInput,
  ConversationAudience,
  ConversationItem,
  DeterministicFactItem,
  EvidenceQuote,
  IsolatedDraftsPayload,
  KnowledgeCardType,
  PersonProfile,
  PersonRoleType,
  ProjectCreateInput,
  SourceMaterialType,
  StakeholderProtocolPayload,
  TechBoundaryPayload,
  TruthReconciliationPayload,
  VaultNoteDetail,
  VaultNoteMeta,
  VaultSearchHit,
} from "@cangting/shared";
import { toast } from "sonner";
import { create } from "zustand";
import {
  type LlmOverrideConfig,
  type PeopleGraphResponse,
  type PersonDetailResponse,
  type ProjectSummaryResponse,
  apiClient,
  cancelArchiveJobApi,
  confirmArchiveJobApi,
  createConversationApi,
  createProjectApi,
  decideBusinessApi,
  fetchArchiveJobDetail,
  fetchArchiveJobs,
  fetchChatMessages,
  fetchConversationMessages,
  fetchConversations,
  fetchPeopleGraph,
  fetchPersonDetail,
  fetchProjectDetail,
  fetchProjectVaultOverview,
  fetchProjects,
  fetchVaultNote,
  postMarkAllPeopleRead,
  postMarkPersonRead,
  resumeArchiveJobApi,
  retryArchiveJobApi,
  searchVaultApi,
  streamArchiveJobEvents,
  streamConversationTurn,
  streamVaultChat,
  submitArchiveJobApi,
} from "../lib/api";

export interface LocalPersonFallback {
  id: string;
  name: string;
  org: string;
  roleType: PersonRoleType;
  stance: string;
  coreConcerns: string[];
  redlines: string[];
  mustNotMention: string[];
  projectCode?: string;
  projectName?: string;
}
export type ProjectDetailTab =
  | "overview"
  | "progress"
  | "knowledge"
  | "drafts"
  | "boundary"
  | "materials"
  | "verify";
export type VerifySubSection = "boundary" | "knowledge" | "materials";

export interface AgentFloatContext {
  docId?: string;
  docTitle: string;
  excerpt?: string;
}

export interface FloatingQaMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  mode?: "llm" | "local_vault";
  citations?: ChatCitationItem[];
  contextDocTitle?: string;
  createdAt: number;
}

export interface OnboardingState {
  inspectedProgress: boolean;
  resolvedParam: boolean;
  copiedSafeDraft: boolean;
  dismissed: boolean;
}

const ONBOARDING_STORAGE_KEY = "cangting_onboarding_v1";

function loadOnboardingState(): OnboardingState {
  try {
    const raw = localStorage.getItem(ONBOARDING_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<OnboardingState>;
      return {
        inspectedProgress: Boolean(parsed.inspectedProgress),
        resolvedParam: Boolean(parsed.resolvedParam),
        copiedSafeDraft: Boolean(parsed.copiedSafeDraft),
        dismissed: Boolean(parsed.dismissed),
      };
    }
  } catch {}
  return {
    inspectedProgress: false,
    resolvedParam: false,
    copiedSafeDraft: false,
    dismissed: false,
  };
}

function saveOnboardingState(state: OnboardingState): void {
  try {
    localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(state));
  } catch {}
}

export const DEFAULT_PROJECT_ID = "scene-c-yanhu";
export function getProjectNotePaths(project?: { id: string; code: string } | null) {
  const folder =
    !project || project.id === DEFAULT_PROJECT_ID
      ? "projects/CT-26114-yanhu"
      : `projects/${project.code}-${project.id.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  return {
    background: `${folder}/01-项目背景与边界.md`,
    progress: `${folder}/02-项目进展与快照.md`,
    people: `${folder}/03-涉及人员.md`,
    facts: `${folder}/04-对话历史与事实索引.md`,
  } as const;
}

export const PROJECT_NOTE_PATHS = getProjectNotePaths(null);

export type ProjectDTO = ProjectSummaryResponse;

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

export interface VaultOverviewDTO {
  decisionProgress?: import("@cangting/server/src/vault/decision-chain").DecisionChain["progress"];
  attentionEnabled?: boolean;
  project: ProjectDTO;
  currentRevisionId: string | null;
  notes: VaultNoteMeta[];
  people: PersonProfile[];
  snapshots: RunHistoryItemDTO[];
  deterministicFacts: DeterministicFactItem[];
  materials: MaterialDTO[];
}

export interface FocusedAnchorState {
  factId: string;
  factTitle: string;
  materialId: string;
  quote: string;
  startOffset: number | null;
  endOffset: number | null;
  lineStart: number | null;
  paragraphIndex?: number | null;
  sheetName?: string | null;
  cellRef?: string | null;
}

export interface GraphFilters {
  projectId: string;
  roleType: PersonRoleType | "";
  onlyUnread: boolean;
  onlyAlert: boolean;
  excludeSales: boolean;
  q: string;
}

export interface ToastItem {
  id: string;
  kind: "info" | "success" | "warn" | "error";
  text: string;
}

export type ProjectModuleKey = "background" | "progress" | "people" | "facts";
export type ActiveNav = "todos" | "people" | "chat" | "projects";

export interface PendingProjectCreation {
  suggestedName: string;
  suggestedCode: string;
  originalMessage: string;
  stagedFiles?: File[];
  supplementNote?: string;
}

const ACTIVE_PROJECT_STORAGE_KEY = "cangting_active_project_id";
const RUNNING_JOB_STATUSES = new Set(["queued", "parsing", "planning", "validating", "publishing"]);

export function inferProjectSuggestionFromText(text: string): {
  suggestedName: string;
  suggestedCode: string;
} {
  const trimmed = text.trim();
  const codeMatch = trimmed.match(/\b([A-Z]{2,6}-\d{2,6})\b/);
  const suggestedCode = codeMatch?.[1] ?? "";
  let suggestedName = "";
  if (codeMatch?.index !== undefined && codeMatch.index > 0) {
    const prefix = trimmed
      .slice(0, codeMatch.index)
      .replace(/[「」『』《》【】"'，,。：:\s]+$/g, "")
      .replace(/^[「」『』《》【】"'\s]+/g, "")
      .trim();
    if (prefix.length >= 2 && prefix.length <= 30) {
      suggestedName = prefix;
    }
  }
  if (!suggestedName) {
    const firstSegment = trimmed.split(/[，,。！？!?\n：:]/)[0]?.trim() ?? "";
    const cleaned = firstSegment.replace(suggestedCode, "").trim();
    suggestedName = cleaned.slice(0, 24) || "未命名项目";
  }
  return { suggestedName, suggestedCode };
}

export function resolveNoteModuleKey(
  note: Pick<VaultNoteMeta, "path" | "category" | "moduleKey">,
): ProjectModuleKey | null {
  if (
    note.moduleKey === "background" ||
    note.moduleKey === "progress" ||
    note.moduleKey === "people" ||
    note.moduleKey === "facts"
  ) {
    return note.moduleKey;
  }
  if (note.category !== "projects") return null;
  const base = note.path.split("/").pop() ?? "";
  if (base.startsWith("01-")) return "background";
  if (base.startsWith("02-")) return "progress";
  if (base.startsWith("03-")) return "people";
  if (base.startsWith("04-")) return "facts";
  return null;
}

export function findProjectModuleNote(
  notes: VaultNoteMeta[] | undefined,
  projectId: string | null,
  moduleKey: ProjectModuleKey,
): VaultNoteMeta | null {
  if (!notes || !projectId) return null;
  return (
    notes.find(
      (n) =>
        n.category === "projects" &&
        n.projectId === projectId &&
        resolveNoteModuleKey(n) === moduleKey,
    ) ?? null
  );
}

function readSavedProjectId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_PROJECT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function saveActiveProjectId(projectId: string | null): void {
  try {
    if (projectId) {
      localStorage.setItem(ACTIVE_PROJECT_STORAGE_KEY, projectId);
    } else {
      localStorage.removeItem(ACTIVE_PROJECT_STORAGE_KEY);
    }
  } catch {}
}

function loadSavedLlmOverride(): LlmOverrideConfig {
  try {
    const raw = sessionStorage.getItem("cangting_llm_override");
    return raw ? (JSON.parse(raw) as LlmOverrideConfig) : {};
  } catch {
    return {};
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function looksLikeRawMaterialPasteClient(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 180) return false;
  const hmsCount = (trimmed.match(/\b\d{2}:\d{2}:\d{2}\b/g) ?? []).length;
  if (hmsCount >= 2) return true;
  const speakerLines = (
    trimmed.match(/^\s*(?:\d{1,2}:\d{2}\s+)?[\u4e00-\u9fa5A-Za-z0-9（）()]{2,14}[：:]\s*\S+/gm) ??
    []
  ).length;
  return speakerLines >= 2;
}

export interface TurnProgressSnapshot {
  conversationId: string;
  turnId: string;
  seq: number;
  stage: string;
  message: string;
  counts?: Record<string, number>;
}

interface WorkspaceState {
  loading: boolean;
  error: string | null;
  health: {
    llmConfigured: boolean;
    model: string;
    baseURL: string;
    demoSeedEnabled?: boolean;
    harness: string;
  } | null;

  projectsSubView: "list" | "detail";
  projectTab: ProjectDetailTab;
  verifySection: VerifySubSection;
  activeDraftIdHint: string | null;
  localPersonFallback: LocalPersonFallback | null;
  activeNav: ActiveNav;
  showSettingsModal: boolean;
  showCreateProjectModal: boolean;
  llmOverride: LlmOverrideConfig;

  projectsList: ProjectDTO[];
  activeProjectId: string | null;
  conversation: string;
  chatPerson: string;
  switchConversation: (conversation: string) => Promise<void>;
  projectSwitchSeq: number;
  projectAbortController: AbortController | null;
  peopleGraphAbortController: AbortController | null;
  noteAbortController: AbortController | null;
  personDetailAbortController: AbortController | null;
  jobStreamAbortController: AbortController | null;

  project: ProjectDTO | null;
  materials: MaterialDTO[];
  cards: KnowledgeCardDTO[];
  runHistory: RunHistoryItemDTO[];

  peopleGraph: PeopleGraphResponse | null;
  globalPeopleStats: { totalPeople: number; unreadCount: number; redlineAlertCount: number };
  graphFilters: GraphFilters;
  prepProject?: string;
  selectedPersonId: string | null;
  selectedPersonDetail: PersonDetailResponse | null;
  loadingPersonDetail: boolean;

  onboarding: OnboardingState;
  pendingAgentPrompt: string | null;

  chatMessages: ChatMessage[];
  conversations: ConversationItem[];
  activeConversationId: string | null;
  messagesByConversation: Record<string, ChatMessage[]>;
  conversationAudience: ConversationAudience;
  activeTurnProgress: TurnProgressSnapshot | null;
  streamingConversationIds: Record<string, boolean>;
  conversationAbortControllers: Record<string, AbortController>;
  archiveJobs: ArchiveJobItem[];
  archiveJobEventsByTask: Record<string, ArchiveJobEventItem[]>;
  activeArchiveJobId: string | null;
  submittingArchiveJob: boolean;
  pendingProjectCreation: PendingProjectCreation | null;
  isStreamingChat: boolean;
  streamingText: string;
  streamingTrace: AgentTraceEvent[];
  streamingNotes: ChatNoteChange[];
  streamingPeople: ChatPersonAlertChange[];
  chatError: string | null;
  chatAbortController: AbortController | null;

  vaultOverview: VaultOverviewDTO | null;
  selectedModuleKey: ProjectModuleKey;
  selectedNotePath: string | null;
  selectedNoteDetail: VaultNoteDetail | null;
  loadingNoteDetail: boolean;
  projectViewMode: "structured" | "markdown";
  selectedMaterialId: string | null;
  selectedKnowledgeDocId: string | null;
  focusedAnchor: FocusedAnchorState | null;

  agentFloatOpen: boolean;
  agentFloatContext: AgentFloatContext | null;
  agentFloatDraftQuestion: string;
  agentFloatAutoSendSeq: number;
  floatingQaByProject: Record<string, FloatingQaMessage[]>;

  globalSearchQuery: string;
  globalSearchHits: VaultSearchHit[];
  isSearchingVault: boolean;
  toasts: ToastItem[];

  pushToast: (kind: ToastItem["kind"], text: string) => void;
  dismissToast: (id: string) => void;
  setActiveNav: (nav: ActiveNav) => void;
  setShowSettingsModal: (open: boolean) => void;
  setShowCreateProjectModal: (open: boolean) => void;
  setLlmOverride: (cfg: LlmOverrideConfig) => void;
  setProjectsSubView: (view: "list" | "detail") => void;
  setProjectTab: (tab: ProjectDetailTab) => void;
  setVerifySection: (section: VerifySubSection) => void;
  openDraftForRecipient: (draftIdOrRecipient?: string | null) => void;
  setProjectViewMode: (mode: "structured" | "markdown") => void;
  setSelectedMaterialId: (materialId: string | null) => void;
  setSelectedKnowledgeDocId: (docId: string | null) => void;
  clearFocusedAnchor: () => void;

  openAgentFloat: (opts?: {
    prompt?: string;
    autoSend?: boolean;
    context?: AgentFloatContext | null;
  }) => void;
  closeAgentFloat: () => void;
  clearAgentFloatContext: () => void;
  clearAgentFloatDraftQuestion: () => void;
  appendFloatingQaMessage: (projectId: string, msg: FloatingQaMessage) => void;
  clearFloatingQa: (projectId: string) => void;

  bootstrapWorkspace: () => Promise<void>;
  loadHealth: () => Promise<void>;
  loadProjectsList: () => Promise<ProjectDTO[]>;
  openProjectDetail: (
    projectId: string,
    tab?: ProjectDetailTab,
    verifySection?: VerifySubSection,
  ) => Promise<void>;
  switchProject: (
    projectId: string | null,
    opts?: {
      navigateTo?: ActiveNav;
      noteKey?: "background" | "progress" | "people" | "facts";
      projectTab?: ProjectDetailTab;
      verifySection?: VerifySubSection;
    },
  ) => Promise<void>;
  createNewProject: (input: Partial<ProjectCreateInput> & { name: string }) => Promise<ProjectDTO>;

  createProject: (input: Partial<ProjectCreateInput> & { name: string }) => Promise<ProjectDTO>;

  loadProject: (projectId: string, seq?: number, signal?: AbortSignal) => Promise<void>;
  loadPeopleGraph: (seq?: number) => Promise<void>;
  loadVaultOverview: (projectId: string, seq?: number, signal?: AbortSignal) => Promise<void>;
  loadChatMessages: (projectId: string, seq?: number, signal?: AbortSignal) => Promise<void>;
  loadConversations: () => Promise<ConversationItem[]>;
  createNewConversation: (opts?: {
    title?: string;
    projectId?: string | null;
    audience?: ConversationAudience;
  }) => Promise<ConversationItem | null>;
  selectConversation: (conversationId: string) => Promise<void>;
  setConversationAudience: (audience: ConversationAudience) => void;
  loadArchiveJobs: (
    projectId: string,
    seq?: number,
    signal?: AbortSignal,
  ) => Promise<ArchiveJobItem[]>;
  subscribeArchiveJob: (projectId: string, taskId: string, seq?: number) => Promise<void>;

  requestProjectCreationFromChat: (
    message: string,
    files?: File[],
    supplementNote?: string,
  ) => void;
  cancelPendingProjectCreation: () => void;
  confirmPendingProjectCreation: (params: { name: string; code: string }) => Promise<boolean>;
  submitArchiveInput: (params: {
    message?: string;
    supplementNote?: string;
    files?: File[];
    idempotencyKey?: string;
  }) => Promise<void>;
  retryArchiveJob: (params: {
    taskId: string;
    skipFailedAttachments?: boolean;
    replaceAttachments?: Array<{ attachmentId: string; file: File }>;
  }) => Promise<void>;
  resumeArchiveJob: (taskId: string) => Promise<void>;
  cancelArchiveJob: (taskId: string) => Promise<void>;
  decideBusiness: (
    taskId: string,
    input: import("@cangting/shared").BusinessCommand,
  ) => Promise<void>;
  confirmArchiveJob: (
    taskId: string,
    input: ConfirmArchiveJobInput,
  ) => Promise<{ ok: boolean; conflict?: boolean; error?: string }>;
  focusChatCitation: (citation: ChatCitationItem) => Promise<void>;

  setGraphFilters: (patch: Partial<GraphFilters>) => Promise<void>;
  openPeopleGraphForProject: (projectId: string) => Promise<void>;
  selectPerson: (personId: string | null, prepProject?: string) => Promise<void>;
  markPersonRead: (personId: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  completeOnboardingStep: (step: "inspectedProgress" | "resolvedParam" | "copiedSafeDraft") => void;
  dismissOnboarding: () => void;
  replayOnboarding: () => void;
  openAgentWithPrompt: (prompt?: string) => void;
  consumePendingAgentPrompt: () => string | null;

  selectProjectModule: (
    moduleKey: ProjectModuleKey,
    mode?: "structured" | "markdown",
  ) => Promise<void>;
  selectVaultNote: (notePath: string, mode?: "structured" | "markdown") => Promise<void>;
  focusFactAnchor: (
    fact: DeterministicFactItem,
    anchor?: AnchoredEvidenceLocation,
  ) => Promise<void>;
  focusEvidenceQuote: (quote: EvidenceQuote, labelHint?: string) => Promise<void>;

  jumpToPerson: (personIdOrName: string) => Promise<void>;
  jumpToVaultNote: (notePathOrModule: string, mode?: "structured" | "markdown") => Promise<void>;

  sendChatTurn: (input: {
    entity?: string;
    message: string;
    supplementNote?: string;
    files?: File[];
    mode?: "auto" | "chat" | "ingest";
    idempotencyKey?: string;
  }) => Promise<void>;
  cancelChatTurn: () => void;

  toggleActionItem: (actionId: string, completed: boolean) => Promise<void>;
  resetDemoProject: () => Promise<void>;

  runGlobalSearch: (q: string) => Promise<void>;
  clearGlobalSearch: () => void;

  getTruthCard: () => { card: KnowledgeCardDTO; payload: TruthReconciliationPayload } | null;
  getStakeholderCard: () => { card: KnowledgeCardDTO; payload: StakeholderProtocolPayload } | null;
  getTechCard: () => { card: KnowledgeCardDTO; payload: TechBoundaryPayload } | null;
  getRoadmapCard: () => { card: KnowledgeCardDTO; payload: ActionRoadmapPayload } | null;
  getDraftsCard: () => { card: KnowledgeCardDTO; payload: IsolatedDraftsPayload } | null;
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  loading: true,
  error: null,
  health: null,

  projectsSubView: "list",
  projectTab: "overview",
  verifySection: "boundary",
  activeDraftIdHint: null,
  localPersonFallback: null,
  activeNav: "chat",
  showSettingsModal: false,
  showCreateProjectModal: false,
  llmOverride: loadSavedLlmOverride(),

  projectsList: [],
  activeProjectId: null,
  conversation: "default",
  chatPerson: "",
  switchConversation: async (conversation) => {
    const id = get().activeProjectId;
    if (!id || (conversation === get().conversation && !get().activeConversationId)) return;
    set({ activeConversationId: null, conversation, chatPerson: "", pendingAgentPrompt: null });
    await get().switchProject(id, { navigateTo: "chat" });
  },
  projectSwitchSeq: 0,
  projectAbortController: null,
  peopleGraphAbortController: null,
  noteAbortController: null,
  personDetailAbortController: null,
  jobStreamAbortController: null,

  project: null,
  materials: [],
  cards: [],
  runHistory: [],

  peopleGraph: null,
  globalPeopleStats: { totalPeople: 0, unreadCount: 0, redlineAlertCount: 0 },
  graphFilters: {
    projectId: "",
    roleType: "",
    onlyUnread: false,
    onlyAlert: false,
    excludeSales: true,
    q: "",
  },
  selectedPersonId: null,
  selectedPersonDetail: null,
  loadingPersonDetail: false,

  onboarding: loadOnboardingState(),
  pendingAgentPrompt: null,

  chatMessages: [],
  conversations: [],
  activeConversationId: null,
  messagesByConversation: {},
  conversationAudience: "internal",
  activeTurnProgress: null,
  streamingConversationIds: {},
  conversationAbortControllers: {},
  archiveJobs: [],
  archiveJobEventsByTask: {},
  activeArchiveJobId: null,
  submittingArchiveJob: false,
  pendingProjectCreation: null,
  isStreamingChat: false,
  streamingText: "",
  streamingTrace: [],
  streamingNotes: [],
  streamingPeople: [],
  chatError: null,
  chatAbortController: null,

  vaultOverview: null,
  selectedModuleKey: "background",
  selectedNotePath: null,
  selectedNoteDetail: null,
  loadingNoteDetail: false,
  projectViewMode: "structured",
  selectedMaterialId: null,
  selectedKnowledgeDocId: null,
  focusedAnchor: null,

  agentFloatOpen: false,
  agentFloatContext: null,
  agentFloatDraftQuestion: "",
  agentFloatAutoSendSeq: 0,
  floatingQaByProject: {},

  globalSearchQuery: "",
  globalSearchHits: [],
  isSearchingVault: false,
  toasts: [],

  pushToast: (kind, text) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    if (kind === "success") {
      toast.success(text, { id });
    } else if (kind === "error") {
      toast.error(text, { id });
    } else if (kind === "warn") {
      toast.warning(text, { id });
    } else {
      toast.info(text, { id });
    }
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 3600);
  },
  dismissToast: (id) => {
    toast.dismiss(id);
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
  },
  setActiveNav: (nav) => {
    const prevNav = get().activeNav;
    const prevSubView = get().projectsSubView;
    const popToList = nav === "projects" && prevNav === "projects" && prevSubView === "detail";
    set({
      activeNav: nav,
      chatPerson:
        nav === "chat" && get().selectedPersonId ? `person-${get().selectedPersonId}` : "",
      selectedPersonId: null,
      selectedPersonDetail: null,
      localPersonFallback: null,
      loadingPersonDetail: false,
      ...(popToList ? { projectsSubView: "list" } : {}),
    });
    if (popToList || (nav === "projects" && prevSubView === "list")) {
      void get().loadProjectsList();
    }
  },
  setShowSettingsModal: (open) => set({ showSettingsModal: open }),
  setShowCreateProjectModal: (open) => set({ showCreateProjectModal: open }),
  setLlmOverride: (cfg) => {
    try {
      sessionStorage.setItem("cangting_llm_override", JSON.stringify(cfg));
    } catch {}
    set({ llmOverride: cfg });
  },
  setProjectsSubView: (view) => {
    set({
      projectsSubView: view,
      ...(view === "list"
        ? {
            selectedPersonId: null,
            selectedPersonDetail: null,
            localPersonFallback: null,
          }
        : {}),
    });
    if (view === "list") {
      void get().loadProjectsList();
    }
  },
  setProjectTab: (tab) => set({ projectTab: tab }),
  setVerifySection: (section) => set({ verifySection: section }),
  openDraftForRecipient: (draftIdOrRecipient = null) =>
    set({
      projectTab: "drafts",
      projectViewMode: "structured",
      activeDraftIdHint: draftIdOrRecipient,
    }),
  setProjectViewMode: (mode) => set({ projectViewMode: mode }),
  setSelectedMaterialId: (materialId) => set({ selectedMaterialId: materialId }),
  setSelectedKnowledgeDocId: (docId) => set({ selectedKnowledgeDocId: docId }),
  clearFocusedAnchor: () => set({ focusedAnchor: null }),

  openAgentFloat: (opts) =>
    set((s) => ({
      agentFloatOpen: true,
      agentFloatContext: opts?.context === undefined ? s.agentFloatContext : opts.context,
      ...(opts?.prompt !== undefined ? { agentFloatDraftQuestion: opts.prompt } : {}),
      ...(opts?.autoSend && opts?.prompt?.trim()
        ? { agentFloatAutoSendSeq: s.agentFloatAutoSendSeq + 1 }
        : {}),
    })),
  closeAgentFloat: () => set({ agentFloatOpen: false }),
  clearAgentFloatContext: () => set({ agentFloatContext: null }),
  clearAgentFloatDraftQuestion: () => set({ agentFloatDraftQuestion: "" }),
  appendFloatingQaMessage: (projectId, msg) =>
    set((s) => ({
      floatingQaByProject: {
        ...s.floatingQaByProject,
        [projectId]: [...(s.floatingQaByProject[projectId] ?? []), msg],
      },
    })),
  clearFloatingQa: (projectId) =>
    set((s) => ({
      floatingQaByProject: {
        ...s.floatingQaByProject,
        [projectId]: [],
      },
    })),

  loadHealth: async () => {
    try {
      const res = await apiClient.api.health.$get();
      if (res.ok) {
        const data = await res.json();
        set({ health: data });
      }
    } catch {}
  },

  loadProjectsList: async () => {
    const list = await fetchProjects();
    set({ projectsList: list });
    return list;
  },

  bootstrapWorkspace: async () => {
    set({ loading: true, error: null });
    try {
      await get().loadHealth();
      const [projectList] = await Promise.all([get().loadProjectsList(), get().loadPeopleGraph()]);
      if (projectList.length === 0) {
        saveActiveProjectId(null);
        set({
          loading: false,
          activeProjectId: null,
          project: null,
          materials: [],
          cards: [],
          runHistory: [],
          chatMessages: [],
          archiveJobs: [],
          archiveJobEventsByTask: {},
          activeArchiveJobId: null,
          vaultOverview: null,
          selectedNotePath: null,
          selectedNoteDetail: null,
          selectedMaterialId: null,
          focusedAnchor: null,
          selectedPersonId: null,
          selectedPersonDetail: null,
          activeNav: "chat",
        });
        return;
      }

      const savedId = readSavedProjectId();
      const targetId =
        savedId && projectList.some((p) => p.id === savedId)
          ? savedId
          : (projectList[0]?.id ?? null);
      set({ activeNav: "todos" });
      await get().switchProject(targetId);
      set({ loading: false, error: null });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  openProjectDetail: async (projectId, tab = "overview", verifySection = undefined) => {
    const activeId = get().project?.id;
    const normalizedTab: ProjectDetailTab =
      tab === "verify" || tab === "boundary" || tab === "materials" ? "knowledge" : tab;
    const noteKey =
      normalizedTab === "knowledge"
        ? verifySection === "materials" || tab === "materials"
          ? "facts"
          : "background"
        : normalizedTab === "drafts" || normalizedTab === "progress"
          ? "progress"
          : "background";
    const nextVerifySection =
      verifySection ??
      (tab === "materials" ? "materials" : tab === "boundary" ? "boundary" : get().verifySection);
    if (activeId === projectId) {
      set({
        activeNav: "projects",
        projectsSubView: "detail",
        projectTab: normalizedTab,
        verifySection: nextVerifySection,
        activeDraftIdHint: null,
        projectViewMode: "structured",
        selectedPersonId: null,
        selectedPersonDetail: null,
        localPersonFallback: null,
        loadingPersonDetail: false,
      });
      get().completeOnboardingStep("inspectedProgress");
      await get().selectProjectModule(noteKey, "structured");
      return;
    }
    await get().switchProject(projectId, {
      navigateTo: "projects",
      noteKey,
      projectTab: normalizedTab,
      verifySection: nextVerifySection,
    });
    get().completeOnboardingStep("inspectedProgress");
  },

  createNewProject: async (input) => {
    const created = await createProjectApi(input);
    await get().loadProjectsList();
    await get().switchProject(created.id, {
      navigateTo: "projects",
      noteKey: "background",
      projectTab: "overview",
      verifySection: "boundary",
    });
    get().pushToast("success", `已创建项目「${created.code} ${created.name}」`);
    return created;
  },

  switchProject: async (projectId, opts) => {
    set({
      localPersonFallback: null,
      pendingProjectCreation: null,
      activeDraftIdHint: null,
      ...(opts?.navigateTo
        ? {
            activeNav: opts.navigateTo,
            projectsSubView: "detail",
            projectTab: opts.projectTab ?? "overview",
            verifySection: opts.verifySection ?? "boundary",
          }
        : {}),
    });
    const prev = get();
    prev.projectAbortController?.abort();
    prev.noteAbortController?.abort();
    prev.jobStreamAbortController?.abort();

    const nextSeq = prev.projectSwitchSeq + 1;
    const controller = new AbortController();
    saveActiveProjectId(projectId);

    const nextProjectSummary = projectId
      ? (prev.projectsList.find((p) => p.id === projectId) ?? null)
      : null;

    const currentConvId = prev.activeProjectId === projectId ? prev.activeConversationId : null;
    const preservedChatMessages = currentConvId
      ? (prev.messagesByConversation[currentConvId] ?? prev.chatMessages)
      : [];

    set({
      activeProjectId: projectId,
      conversation: prev.activeProjectId === projectId ? prev.conversation : "default",
      chatPerson: "",
      projectSwitchSeq: nextSeq,
      projectAbortController: controller,
      noteAbortController: null,
      jobStreamAbortController: null,
      chatError: null,
      project: nextProjectSummary,
      materials: [],
      cards: [],
      runHistory: [],
      activeConversationId: currentConvId,
      isStreamingChat: Boolean(currentConvId && prev.streamingConversationIds[currentConvId]),
      activeTurnProgress: null,
      conversations: prev.activeProjectId === projectId ? prev.conversations : [],
      chatMessages: preservedChatMessages,
      archiveJobs: [],
      archiveJobEventsByTask: {},
      activeArchiveJobId: null,
      vaultOverview: null,
      selectedModuleKey: "background",
      selectedNotePath: null,
      selectedNoteDetail: null,
      loadingNoteDetail: false,
      projectViewMode: "structured",
      selectedMaterialId: null,
      selectedKnowledgeDocId: null,
      focusedAnchor: null,
      agentFloatContext: null,
      selectedPersonId: null,
      selectedPersonDetail: null,
    });

    if (!projectId) {
      await Promise.all([get().loadPeopleGraph(nextSeq), get().loadConversations()]);
      return;
    }

    try {
      const [, , , jobs] = await Promise.all([
        get().loadProject(projectId, nextSeq, controller.signal),
        get().loadVaultOverview(projectId, nextSeq, controller.signal),
        get().loadChatMessages(projectId, nextSeq, controller.signal),
        get().loadArchiveJobs(projectId, nextSeq, controller.signal),
        get().loadPeopleGraph(nextSeq),
        get().loadConversations(),
      ]);

      if (get().projectSwitchSeq !== nextSeq || controller.signal.aborted) {
        return;
      }

      const bgNote = findProjectModuleNote(
        get().vaultOverview?.notes,
        projectId,
        opts?.noteKey ?? "background",
      );
      if (bgNote) {
        await get().selectVaultNote(bgNote.path, "structured");
      }

      const activeJob = jobs.find((j) => RUNNING_JOB_STATUSES.has(j.status));
      if (activeJob) {
        set({ activeArchiveJobId: activeJob.id });
        void get().subscribeArchiveJob(projectId, activeJob.id, nextSeq);
      } else if (jobs[0]) {
        set({ activeArchiveJobId: jobs[0].id });
        const detail = await fetchArchiveJobDetail(projectId, jobs[0].id, 0, controller.signal);
        if (get().projectSwitchSeq === nextSeq) {
          set((s) => ({
            archiveJobEventsByTask: {
              ...s.archiveJobEventsByTask,
              [jobs[0].id]: detail.events,
            },
          }));
        }
      }
    } catch (err) {
      if (!isAbortError(err) && get().projectSwitchSeq === nextSeq) {
        set({ error: err instanceof Error ? err.message : String(err) });
      }
    }
  },

  createProject: async (input) => {
    const created = await createProjectApi(input);
    const list = await get().loadProjectsList();
    set({ projectsList: list });
    await get().switchProject(created.id);
    get().pushToast(
      "success",
      `已创建项目「${created.name}${created.code ? ` ${created.code}` : ""}」`,
    );
    return created;
  },

  loadProject: async (projectId, seq, signal) => {
    const expectedSeq = seq ?? get().projectSwitchSeq;
    const data = await fetchProjectDetail(projectId, signal);
    if (get().projectSwitchSeq !== expectedSeq || signal?.aborted) return;
    set({
      project: data.project,
      materials: data.materials as MaterialDTO[],
      cards: data.cards as KnowledgeCardDTO[],
      runHistory: data.runHistory as RunHistoryItemDTO[],
    });
  },

  loadPeopleGraph: async (seq) => {
    const prevCtrl = get().peopleGraphAbortController;
    prevCtrl?.abort();
    const ctrl = new AbortController();
    const expectedSeq = seq ?? get().projectSwitchSeq;
    set({ peopleGraphAbortController: ctrl });
    try {
      const filters = get().graphFilters;
      const [graph, globalGraph] = await Promise.all([
        fetchPeopleGraph(filters, ctrl.signal),
        filters.projectId ||
        filters.roleType ||
        filters.onlyUnread ||
        filters.onlyAlert ||
        filters.q
          ? fetchPeopleGraph({ excludeSales: true }, ctrl.signal)
          : Promise.resolve(null),
      ]);
      if (get().projectSwitchSeq !== expectedSeq || ctrl.signal.aborted) return;
      set({
        peopleGraph: graph,
        globalPeopleStats: globalGraph ? globalGraph.stats : graph.stats,
      });
    } catch (err) {
      if (!isAbortError(err)) {
        throw err;
      }
    }
  },

  loadVaultOverview: async (projectId, seq, signal) => {
    const expectedSeq = seq ?? get().projectSwitchSeq;
    const raw = await fetchProjectVaultOverview(projectId, signal);
    if (get().projectSwitchSeq !== expectedSeq || signal?.aborted) return;
    const overview: VaultOverviewDTO = {
      decisionProgress: raw.decisionProgress,
      attentionEnabled: raw.attentionEnabled,
      project: raw.project,
      currentRevisionId: raw.currentRevisionId ?? null,
      notes: raw.notes,
      people: raw.people,
      snapshots: raw.snapshots as RunHistoryItemDTO[],
      deterministicFacts: raw.deterministicFacts as DeterministicFactItem[],
      materials: raw.materials as MaterialDTO[],
    };
    const currentMatId = get().selectedMaterialId;
    const matExists = Boolean(
      currentMatId && overview.materials.some((m) => m.id === currentMatId),
    );
    set({
      vaultOverview: overview,
      ...(matExists ? {} : { selectedMaterialId: overview.materials[0]?.id ?? null }),
    });
  },

  loadChatMessages: async (projectId, seq, signal) => {
    const expectedSeq = seq ?? get().projectSwitchSeq;
    const activeConvId = get().activeConversationId;
    if (activeConvId) {
      const res = await fetchConversationMessages(activeConvId, signal);
      if (get().projectSwitchSeq !== expectedSeq || signal?.aborted) return;
      set((s) => ({
        messagesByConversation: {
          ...s.messagesByConversation,
          [activeConvId]: res.messages,
        },
        ...(s.activeConversationId === activeConvId ? { chatMessages: res.messages } : {}),
      }));
      return;
    }
    const res = await fetchChatMessages(projectId, get().conversation, signal);
    if (get().projectSwitchSeq !== expectedSeq || signal?.aborted) return;
    if (!get().activeConversationId) {
      set({ chatMessages: res.messages });
    }
  },

  loadConversations: async () => {
    try {
      const id = get().activeProjectId;
      const list = await fetchConversations(id || undefined);
      if (id !== get().activeProjectId) return [];
      const currId = get().activeConversationId;
      const stillExists = currId ? list.some((c) => c.id === currId) : false;
      const nextActiveId = stillExists ? currId : null;
      set({
        conversations: list,
        activeConversationId: nextActiveId,
      });
      return list;
    } catch {
      return get().conversations;
    }
  },

  createNewConversation: async (opts) => {
    try {
      const projectId = opts?.projectId !== undefined ? opts.projectId : get().activeProjectId;
      const audience = opts?.audience ?? get().conversationAudience;
      const created = await createConversationApi({
        title: opts?.title,
        projectId,
        audience,
      });
      if (projectId !== get().activeProjectId) return null;
      get().jobStreamAbortController?.abort();
      const isTargetStreaming = Boolean(get().streamingConversationIds[created.id]);
      set((s) => ({
        conversations: [created, ...s.conversations.filter((c) => c.id !== created.id)],
        activeConversationId: created.id,
        archiveJobs: [],
        activeArchiveJobId: null,
        conversationAudience: created.audience,
        messagesByConversation: {
          ...s.messagesByConversation,
          [created.id]: [],
        },
        chatMessages: [],
        activeTurnProgress:
          s.activeTurnProgress?.conversationId === created.id ? s.activeTurnProgress : null,
        isStreamingChat: isTargetStreaming,
        chatError: null,
      }));
      return created;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ chatError: msg });
      get().pushToast("error", msg);
      return null;
    }
  },

  selectConversation: async (conversationId) => {
    get().jobStreamAbortController?.abort();
    const isTargetStreaming = Boolean(get().streamingConversationIds[conversationId]);
    const matchedConv = get().conversations.find((c) => c.id === conversationId);
    set((s) => ({
      activeConversationId: conversationId,
      ...(matchedConv ? { conversationAudience: matchedConv.audience } : {}),
      chatMessages: [],
      archiveJobs: [],
      activeArchiveJobId: null,
      isStreamingChat: isTargetStreaming,
      activeTurnProgress:
        s.activeTurnProgress?.conversationId === conversationId ? s.activeTurnProgress : null,
      chatError: null,
    }));
    try {
      const projectId = get().activeProjectId;
      if (projectId) await get().loadArchiveJobs(projectId);
      const detail = await fetchConversationMessages(conversationId);
      set((s) => ({
        conversations: s.conversations.map((c) =>
          c.id === conversationId ? detail.conversation : c,
        ),
        messagesByConversation: {
          ...s.messagesByConversation,
          [conversationId]: detail.messages,
        },
        ...(s.activeConversationId === conversationId ? { chatMessages: detail.messages } : {}),
      }));
    } catch (err) {
      if (get().activeConversationId === conversationId) {
        set({ chatError: err instanceof Error ? err.message : String(err) });
      }
    }
  },

  setConversationAudience: (audience) => {
    set({ conversationAudience: audience });
  },

  loadArchiveJobs: async (projectId, seq, signal) => {
    const expectedSeq = seq ?? get().projectSwitchSeq;
    const thread = get().activeConversationId ?? get().conversation;
    const jobs = await fetchArchiveJobs(projectId, thread, signal);
    if (thread !== (get().activeConversationId ?? get().conversation)) return [];
    if (get().projectSwitchSeq !== expectedSeq || signal?.aborted) return [];
    set({ archiveJobs: jobs });
    return jobs;
  },

  subscribeArchiveJob: async (projectId, taskId, seq) => {
    get().jobStreamAbortController?.abort();
    const ctrl = new AbortController();
    const expectedSeq = seq ?? get().projectSwitchSeq;
    set({ jobStreamAbortController: ctrl, activeArchiveJobId: taskId });

    const existingEvents = get().archiveJobEventsByTask[taskId] ?? [];
    const lastSeq =
      existingEvents.length > 0 ? (existingEvents[existingEvents.length - 1]?.seq ?? 0) : 0;

    try {
      await streamArchiveJobEvents({
        projectId,
        taskId,
        afterSeq: lastSeq,
        signal: ctrl.signal,
        onEvent: (ev) => {
          if (get().projectSwitchSeq !== expectedSeq || ctrl.signal.aborted) return;
          set((s) => {
            const prevList = s.archiveJobEventsByTask[taskId] ?? [];
            if (prevList.some((item) => item.seq === ev.seq)) {
              return s;
            }
            const merged = [...prevList, ev].sort((a, b) => a.seq - b.seq);
            const nextStatus =
              typeof ev.payload.status === "string"
                ? (ev.payload.status as ArchiveJobItem["status"])
                : undefined;
            return {
              archiveJobEventsByTask: {
                ...s.archiveJobEventsByTask,
                [taskId]: merged,
              },
              archiveJobs: nextStatus
                ? s.archiveJobs.map((j) =>
                    j.id === taskId
                      ? {
                          ...j,
                          status: nextStatus,
                          stageDetail:
                            typeof ev.payload.message === "string"
                              ? ev.payload.message
                              : j.stageDetail,
                          publishedRevisionId:
                            typeof ev.payload.revisionId === "string"
                              ? ev.payload.revisionId
                              : j.publishedRevisionId,
                        }
                      : j,
                  )
                : s.archiveJobs,
            };
          });
        },
      });

      if (get().projectSwitchSeq !== expectedSeq || ctrl.signal.aborted) return;
      const [detail] = await Promise.all([
        fetchArchiveJobDetail(projectId, taskId, 0, ctrl.signal),
        get().loadProjectsList(),
        get().loadProject(projectId, expectedSeq, ctrl.signal),
        get().loadVaultOverview(projectId, expectedSeq, ctrl.signal),
        get().loadChatMessages(projectId, expectedSeq, ctrl.signal),
        get().loadArchiveJobs(projectId, expectedSeq, ctrl.signal),
        get().loadPeopleGraph(expectedSeq),
      ]);
      if (get().projectSwitchSeq !== expectedSeq || ctrl.signal.aborted) return;
      set((s) => ({
        archiveJobEventsByTask: {
          ...s.archiveJobEventsByTask,
          [taskId]: detail.events,
        },
      }));
      const selectedNotePath = get().selectedNotePath;
      if (selectedNotePath) {
        await get().selectVaultNote(selectedNotePath, get().projectViewMode);
      }
      const selectedPersonId = get().selectedPersonId;
      if (selectedPersonId) {
        await get().selectPerson(selectedPersonId);
      }
    } catch (err) {
      if (!isAbortError(err) && get().projectSwitchSeq === expectedSeq) {
        set({ chatError: err instanceof Error ? err.message : String(err) });
      }
    }
  },

  requestProjectCreationFromChat: (message, files, supplementNote) => {
    const trimmed = message.trim();
    if (!trimmed && (!files || files.length === 0)) return;
    const { suggestedName, suggestedCode } = inferProjectSuggestionFromText(
      trimmed || files?.[0]?.name || "未命名项目",
    );
    set({
      pendingProjectCreation: {
        suggestedName,
        suggestedCode,
        originalMessage: trimmed,
        stagedFiles: files && files.length > 0 ? files : undefined,
        supplementNote,
      },
    });
  },

  cancelPendingProjectCreation: () => {
    set({ pendingProjectCreation: null });
  },

  confirmPendingProjectCreation: async ({ name, code }) => {
    const pending = get().pendingProjectCreation;
    if (!pending) return false;
    const trimmedName = name.trim();
    if (!trimmedName) return false;
    set({ pendingProjectCreation: null });
    const created = await get().createProject({
      name: trimmedName,
      code: code.trim(),
    });
    await get().submitArchiveInput({
      message: pending.originalMessage,
      supplementNote: pending.supplementNote,
      files: pending.stagedFiles,
    });
    return Boolean(created.id);
  },

  submitArchiveInput: async ({ message, supplementNote, files, idempotencyKey }) => {
    const { activeProjectId, llmOverride, projectSwitchSeq, submittingArchiveJob } = get();
    const hasFiles = Boolean(files && files.length > 0);
    if (!activeProjectId || (!message?.trim() && !hasFiles) || submittingArchiveJob) return;
    const key = idempotencyKey ?? `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    set({ submittingArchiveJob: true, chatError: null });
    try {
      const thread = get().activeConversationId ?? get().conversation;
      const res = await submitArchiveJobApi({
        conversation: thread,
        projectId: activeProjectId,
        message,
        supplementNote,
        files,
        idempotencyKey: key,
        llmOverride,
      });
      if (
        get().projectSwitchSeq !== projectSwitchSeq ||
        thread !== (get().activeConversationId ?? get().conversation)
      )
        return;

      set((s) => ({
        activeArchiveJobId: res.taskId,
        archiveJobs: [res.job, ...s.archiveJobs.filter((j) => j.id !== res.job.id)],
        chatMessages:
          res.userMessage && !s.chatMessages.some((m) => m.id === res.userMessage?.id)
            ? [...s.chatMessages, res.userMessage]
            : s.chatMessages,
      }));

      if (res.deduplicated) {
        get().pushToast("info", `检测到重复原话，已复用原任务 ${res.taskId}`);
      } else {
        get().pushToast("info", `已接收材料，后台任务 ${res.taskId} 开始整理`);
      }

      void get().subscribeArchiveJob(activeProjectId, res.taskId, projectSwitchSeq);
    } catch (err) {
      if (get().projectSwitchSeq === projectSwitchSeq) {
        set({ chatError: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      set({ submittingArchiveJob: false });
    }
  },

  retryArchiveJob: async ({ taskId, skipFailedAttachments, replaceAttachments }) => {
    const { activeProjectId, llmOverride, projectSwitchSeq } = get();
    if (!activeProjectId) return;
    const res = await retryArchiveJobApi({
      projectId: activeProjectId,
      taskId,
      skipFailedAttachments,
      replaceAttachments,
      llmOverride,
    });
    if (res.job) {
      set((s) => ({
        archiveJobs: s.archiveJobs.map((j) => (j.id === taskId ? (res.job as ArchiveJobItem) : j)),
      }));
    }
    get().pushToast("info", `任务 ${taskId} 已重新入队重试`);
    void get().subscribeArchiveJob(activeProjectId, taskId, projectSwitchSeq);
  },

  resumeArchiveJob: async (taskId) => {
    const { activeProjectId, llmOverride, projectSwitchSeq } = get();
    if (!activeProjectId) return;
    const res = await resumeArchiveJobApi({
      projectId: activeProjectId,
      taskId,
      llmOverride,
    });
    if (res.job) {
      set((s) => ({
        archiveJobs: s.archiveJobs.map((j) => (j.id === taskId ? (res.job as ArchiveJobItem) : j)),
      }));
    }
    get().pushToast("info", `任务 ${taskId} 已恢复执行`);
    void get().subscribeArchiveJob(activeProjectId, taskId, projectSwitchSeq);
  },

  cancelArchiveJob: async (taskId) => {
    const { activeProjectId } = get();
    if (!activeProjectId) return;
    const res = await cancelArchiveJobApi({ projectId: activeProjectId, taskId });
    if (res.job) {
      set((s) => ({
        archiveJobs: s.archiveJobs.map((j) => (j.id === taskId ? (res.job as ArchiveJobItem) : j)),
      }));
    }
    if (res.alreadyCompleted) {
      get().pushToast("warn", `任务 ${taskId} 已完成发布，未回滚已提交版本`);
    } else {
      get().pushToast("info", `任务 ${taskId} 已取消并清理临时文件`);
    }
  },

  decideBusiness: async (taskId, input) => {
    const { activeProjectId: id, projectSwitchSeq: seq } = get();
    if (!id) return;
    try {
      const res = await decideBusinessApi(id, taskId, input);
      window.dispatchEvent(new Event("attention-change"));
      if (seq !== get().projectSwitchSeq) return;
      if (!res.ok) get().pushToast("warn", "基线或人工内容已变化，请展开原话重新比较");
      await Promise.all([
        get().loadArchiveJobs(id, seq),
        get().loadProject(id, seq),
        get().loadVaultOverview(id, seq),
        get().loadProjectsList(),
      ]);
      if (seq !== get().projectSwitchSeq) return;
      const { selectedPersonId, selectedNotePath, projectViewMode } = get();
      if (selectedPersonId) await get().selectPerson(selectedPersonId);
      if (selectedNotePath && seq === get().projectSwitchSeq)
        await get().selectVaultNote(selectedNotePath, projectViewMode);
    } catch {
      get().pushToast("error", "未收到结果，请刷新任务核对");
    }
  },
  confirmArchiveJob: async (taskId, input) => {
    const { activeProjectId, projectSwitchSeq } = get();
    if (!activeProjectId) return { ok: false, error: "当前无选中项目" };
    const res = await confirmArchiveJobApi({
      projectId: activeProjectId,
      taskId,
      input,
    });
    if (res.job) {
      set((s) => ({
        archiveJobs: s.archiveJobs.map((j) => (j.id === taskId ? (res.job as ArchiveJobItem) : j)),
      }));
    }
    if (res.conflict) {
      get().pushToast("warn", "档案刚有新变化，已刷新影响范围，请再确认一次");
      return { ok: false, conflict: true, error: res.error };
    }
    if (!res.ok) {
      get().pushToast("error", res.error ?? "确认失败");
      return { ok: false, error: res.error };
    }
    if (input.action === "supplement") {
      get().pushToast("info", "已补充说明，正在重新规划");
      void get().subscribeArchiveJob(activeProjectId, taskId, projectSwitchSeq);
    } else {
      await Promise.all([
        get().loadProjectsList(),
        get().loadProject(activeProjectId, projectSwitchSeq),
        get().loadVaultOverview(activeProjectId, projectSwitchSeq),
        get().loadChatMessages(activeProjectId, projectSwitchSeq),
        get().loadPeopleGraph(projectSwitchSeq),
      ]);
      get().pushToast("success", "已按确认结果更新知识库");
    }
    return { ok: true };
  },

  focusChatCitation: async (citation) => {
    const targetProjectId = citation.projectId ?? get().activeProjectId;
    const authorizedProjects = get().projectsList;
    if (!targetProjectId || !authorizedProjects.some((p) => p.id === targetProjectId)) {
      get().pushToast("error", "无权定位未授权项目的原始材料");
      return;
    }

    if (targetProjectId !== get().activeProjectId) {
      await get().switchProject(targetProjectId, {
        navigateTo: "projects",
        noteKey: "facts",
        projectTab: "knowledge",
        verifySection: "materials",
      });
    }

    const { activeProjectId: id, projectSwitchSeq: seq } = get();
    if (!id || id !== targetProjectId) return;
    try {
      const data = await fetchProjectDetail(id);
      if (seq !== get().projectSwitchSeq) return;
      const materials = data.materials as MaterialDTO[];
      const source = materials.find((m) => m.id === citation.materialId && m.projectId === id);
      if (
        !source ||
        (citation.startOffset != null && citation.endOffset != null
          ? source.content.slice(citation.startOffset, citation.endOffset) !== citation.quote
          : !source.content.includes(citation.quote))
      )
        throw new Error();
      set((s) => ({
        materials,
        vaultOverview: s.vaultOverview ? { ...s.vaultOverview, materials } : s.vaultOverview,
      }));
    } catch {
      get().pushToast("warn", "原文已变或不可查看，请重新核对");
      return;
    }

    set({
      activeNav: "projects",
      projectsSubView: "detail",
      projectTab: "knowledge",
      verifySection: "materials",
      selectedPersonId: null,
      selectedPersonDetail: null,
      localPersonFallback: null,
      selectedMaterialId: citation.materialId,
      selectedKnowledgeDocId: `material:${citation.materialId}`,
      focusedAnchor: {
        factId: citation.factId ?? citation.evidenceId ?? "chat-citation",
        factTitle: citation.materialTitle,
        materialId: citation.materialId,
        quote: citation.quote,
        startOffset: citation.startOffset ?? null,
        endOffset: citation.endOffset ?? null,
        lineStart: citation.lineStart ?? null,
        paragraphIndex: citation.paragraphIndex ?? null,
        sheetName: citation.sheetName ?? null,
        cellRef: citation.cellRef ?? null,
      },
    });
    await get().selectProjectModule("facts", "structured");
  },

  setGraphFilters: async (patch) => {
    set((s) => ({
      graphFilters: { ...s.graphFilters, ...patch },
    }));
    await get().loadPeopleGraph();
  },

  openPeopleGraphForProject: async (projectId) => {
    set((s) => ({
      activeNav: "people",
      graphFilters: {
        ...s.graphFilters,
        projectId,
        roleType: "",
        onlyUnread: false,
        onlyAlert: false,
        q: "",
      },
    }));
    await get().loadPeopleGraph();
  },

  completeOnboardingStep: (step) => {
    const current = get().onboarding;
    if (current[step]) return;
    const next: OnboardingState = { ...current, [step]: true };
    saveOnboardingState(next);
    set({ onboarding: next });
  },

  dismissOnboarding: () => {
    const next: OnboardingState = { ...get().onboarding, dismissed: true };
    saveOnboardingState(next);
    set({ onboarding: next });
  },

  replayOnboarding: () => {
    const next: OnboardingState = {
      inspectedProgress: false,
      resolvedParam: false,
      copiedSafeDraft: false,
      dismissed: false,
    };
    saveOnboardingState(next);
    set({ onboarding: next });
  },

  openAgentWithPrompt: (prompt) => {
    set({
      activeNav: "chat",
      chatPerson: get().selectedPersonId ? `person-${get().selectedPersonId}` : "",
      pendingAgentPrompt: prompt ?? null,
    });
  },

  consumePendingAgentPrompt: () => {
    const prompt = get().pendingAgentPrompt;
    if (prompt) set({ pendingAgentPrompt: null });
    return prompt;
  },

  selectPerson: async (personId, prepProject) => {
    set({ localPersonFallback: null, prepProject });
    get().personDetailAbortController?.abort();
    if (!personId) {
      set({
        selectedPersonId: null,
        selectedPersonDetail: null,
        loadingPersonDetail: false,
        personDetailAbortController: null,
      });
      return;
    }
    const ctrl = new AbortController();
    set({
      selectedPersonId: personId,
      loadingPersonDetail: true,
      personDetailAbortController: ctrl,
    });
    try {
      const detail = await fetchPersonDetail(personId, ctrl.signal);
      if (get().selectedPersonId === personId && !ctrl.signal.aborted) {
        set({ selectedPersonDetail: detail, loadingPersonDetail: false });
      }
    } catch (err) {
      if (!isAbortError(err) && get().selectedPersonId === personId) {
        set({ loadingPersonDetail: false });
      }
    }
  },

  markPersonRead: async (personId) => {
    const res = await postMarkPersonRead(personId);
    const activeProjectId = get().activeProjectId;
    await Promise.all([
      get().loadPeopleGraph(),
      activeProjectId ? get().loadVaultOverview(activeProjectId) : Promise.resolve(),
      get().selectedPersonId === personId ? get().selectPerson(personId) : Promise.resolve(),
    ]);
    get().pushToast("success", `已阅「${res.person.name}」新动态，已消除蓝点`);
  },

  markAllRead: async () => {
    const projectFilter = get().graphFilters.projectId || undefined;
    const res = await postMarkAllPeopleRead(projectFilter);
    const activeProjectId = get().activeProjectId;
    await Promise.all([
      get().loadPeopleGraph(),
      activeProjectId ? get().loadVaultOverview(activeProjectId) : Promise.resolve(),
      get().selectedPersonId ? get().selectPerson(get().selectedPersonId) : Promise.resolve(),
    ]);
    if (res.clearedCount > 0) {
      get().pushToast("success", `已清空 ${res.clearedCount} 位人物的未读蓝点`);
    }
  },

  selectProjectModule: async (moduleKey, mode = "structured") => {
    const { activeProjectId, vaultOverview } = get();
    set({ selectedModuleKey: moduleKey, projectViewMode: mode });
    const note = findProjectModuleNote(vaultOverview?.notes, activeProjectId, moduleKey);
    if (note) {
      await get().selectVaultNote(note.path, mode);
    } else {
      get().noteAbortController?.abort();
      set({
        selectedNotePath: null,
        selectedNoteDetail: null,
        loadingNoteDetail: false,
        noteAbortController: null,
      });
    }
  },

  selectVaultNote: async (notePath, mode) => {
    get().noteAbortController?.abort();
    const ctrl = new AbortController();
    const expectedSeq = get().projectSwitchSeq;
    const matchedMeta = get().vaultOverview?.notes.find((n) => n.path === notePath);
    const moduleKey = matchedMeta ? resolveNoteModuleKey(matchedMeta) : null;
    const resolvedMode = mode ?? (moduleKey ? "structured" : "markdown");

    set({
      selectedNotePath: notePath,
      ...(moduleKey ? { selectedModuleKey: moduleKey } : {}),
      projectViewMode: resolvedMode,
      loadingNoteDetail: true,
      noteAbortController: ctrl,
    });

    try {
      const detail = await fetchVaultNote(notePath, ctrl.signal);
      if (
        get().projectSwitchSeq === expectedSeq &&
        get().selectedNotePath === notePath &&
        !ctrl.signal.aborted
      ) {
        set({ selectedNoteDetail: detail, loadingNoteDetail: false });
      }
    } catch (err) {
      if (!isAbortError(err) && get().selectedNotePath === notePath) {
        set({ loadingNoteDetail: false, selectedNoteDetail: null });
      }
    }
  },

  focusFactAnchor: async (fact, anchor) => {
    const targetAnchor = anchor ?? fact.anchors[0];
    if (!targetAnchor) return;
    set({
      activeNav: "projects",
      projectsSubView: "detail",
      projectTab: "knowledge",
      verifySection: "materials",
      selectedPersonId: null,
      selectedPersonDetail: null,
      localPersonFallback: null,
      selectedMaterialId: targetAnchor.materialId,
      selectedKnowledgeDocId: `material:${targetAnchor.materialId}`,
      focusedAnchor: {
        factId: fact.id,
        factTitle: fact.title,
        materialId: targetAnchor.materialId,
        quote: targetAnchor.quote,
        startOffset: targetAnchor.startOffset,
        endOffset: targetAnchor.endOffset,
        lineStart: targetAnchor.lineStart,
        paragraphIndex: targetAnchor.paragraphIndex ?? null,
        sheetName: targetAnchor.sheetName ?? null,
        cellRef: targetAnchor.cellRef ?? null,
      },
    });
    await get().selectProjectModule("facts", "structured");
  },

  focusEvidenceQuote: async (quote, labelHint) => {
    const facts = get().vaultOverview?.deterministicFacts ?? [];
    for (const f of facts) {
      const matched = f.anchors.find(
        (a) => a.materialId === quote.materialId && a.quote === quote.quote,
      );
      if (matched) {
        await get().focusFactAnchor(f, matched);
        return;
      }
    }

    const material = (get().vaultOverview?.materials ?? get().materials).find(
      (m) => m.id === quote.materialId,
    );
    let startOffset: number | null = null;
    let endOffset: number | null = null;
    let lineStart: number | null = null;
    if (material) {
      const idx = material.content.indexOf(quote.quote.trim());
      if (idx !== -1) {
        startOffset = idx;
        endOffset = idx + quote.quote.trim().length;
        lineStart = material.content.slice(0, idx).split("\n").length;
      }
    }
    set({
      activeNav: "projects",
      projectsSubView: "detail",
      projectTab: "knowledge",
      verifySection: "materials",
      selectedPersonId: null,
      selectedPersonDetail: null,
      localPersonFallback: null,
      selectedMaterialId: quote.materialId,
      selectedKnowledgeDocId: `material:${quote.materialId}`,
      focusedAnchor: {
        factId: "evidence-jump",
        factTitle: labelHint || quote.materialTitle,
        materialId: quote.materialId,
        quote: quote.quote,
        startOffset,
        endOffset,
        lineStart,
      },
    });
    await get().selectProjectModule("facts", "structured");
  },

  jumpToPerson: async (personIdOrName) => {
    const normalized = personIdOrName.replace(/\[\[|\]\]/g, "").trim();
    const shortToken = normalized.split(/[/（(]/)[0]?.trim() || normalized;
    const candidates = [
      ...(get().vaultOverview?.people ?? []),
      ...(get().peopleGraph?.people ?? []),
    ];
    const matched = candidates.find(
      (p) =>
        p.id === normalized ||
        p.slug === normalized ||
        p.name === normalized ||
        p.name === shortToken ||
        p.aliases.includes(normalized) ||
        p.aliases.includes(shortToken) ||
        normalized.includes(p.name) ||
        shortToken.includes(p.name),
    );
    if (matched) {
      await get().selectPerson(matched.id);
      return;
    }

    const stakeholderPayload = get().getStakeholderCard()?.payload;
    const localMatch = stakeholderPayload?.stakeholders.find(
      (st) =>
        st.id === normalized ||
        st.name === normalized ||
        st.name === shortToken ||
        st.speakerAlias === normalized ||
        st.speakerAlias === shortToken ||
        normalized.includes(st.name) ||
        st.name.includes(shortToken),
    );

    if (localMatch) {
      const targetAudience =
        localMatch.roleType === "owner_decision" || localMatch.roleType === "owner_ops"
          ? "owner"
          : localMatch.roleType === "channel_partner"
            ? "channel_partner"
            : "internal";
      const matchedRedlines = (stakeholderPayload?.communicationRedlines ?? []).filter(
        (r) => r.targetAudience === targetAudience || r.targetAudience === "all",
      );
      set({
        selectedPersonId: `local:${localMatch.id}`,
        selectedPersonDetail: null,
        loadingPersonDetail: false,
        localPersonFallback: {
          id: localMatch.id,
          name: localMatch.name,
          org: localMatch.org,
          roleType: localMatch.roleType,
          stance: localMatch.stance,
          coreConcerns: localMatch.coreConcerns,
          redlines: matchedRedlines.map((r) => r.rule),
          mustNotMention: Array.from(new Set(matchedRedlines.flatMap((r) => r.mustNotMention))),
          projectCode: get().project?.code,
          projectName: get().project?.name,
        },
      });
      return;
    }

    get().pushToast("info", `未找到「${shortToken}」的人物档案`);
  },

  jumpToVaultNote: async (notePathOrModule, mode) => {
    const clean = notePathOrModule.replace(/\[\[|\]\]/g, "").trim();
    if (clean === "background" || clean === "progress" || clean === "people" || clean === "facts") {
      const note = findProjectModuleNote(get().vaultOverview?.notes, get().activeProjectId, clean);
      set({
        activeNav: "projects",
        projectsSubView: "detail",
        projectTab: "knowledge",
        verifySection: clean === "facts" ? "materials" : "boundary",
        ...(note ? { selectedKnowledgeDocId: `note:${note.path}` } : {}),
      });
      await get().selectProjectModule(clean, mode ?? "structured");
      return;
    }

    const matchedProject = get().projectsList.find(
      (p) => p.id === clean || (p.code && p.code === clean) || p.name === clean,
    );
    if (matchedProject) {
      if (matchedProject.id !== get().activeProjectId) {
        await get().switchProject(matchedProject.id);
      }
      set({
        activeNav: "projects",
        projectsSubView: "detail",
        projectTab: "overview",
        verifySection: "boundary",
      });
      await get().selectProjectModule("background", mode ?? "structured");
      return;
    }

    let targetPath = clean;
    if (!clean.endsWith(".md")) {
      const allNotes = get().vaultOverview?.notes ?? [];
      const found = allNotes.find((n) => n.path.includes(clean) || n.title.includes(clean));
      if (found) targetPath = found.path;
    }
    set({
      activeNav: "projects",
      projectsSubView: "detail",
      projectTab: "knowledge",
      verifySection: clean.includes("事实") ? "materials" : "boundary",
      selectedKnowledgeDocId: `note:${targetPath}`,
    });
    await get().selectVaultNote(targetPath, mode);
  },

  sendChatTurn: async ({
    entity,
    message,
    supplementNote,
    files,
    mode = "auto",
    idempotencyKey,
  }) => {
    const { project, isStreamingChat, llmOverride, conversationAudience, projectSwitchSeq } = get();
    if (!project || isStreamingChat) return;
    const hasFiles = Boolean(files && files.length > 0);
    if (!message.trim() && !hasFiles) return;

    if (mode === "ingest") {
      await get().submitArchiveInput({ message, supplementNote, files, idempotencyKey });
      return;
    }

    if (
      hasFiles ||
      entity ||
      (!get().activeConversationId && conversationAudience === "internal")
    ) {
      const controller = new AbortController();
      const conversation = get().conversation;
      const active = get().activeConversationId;
      const current = () =>
        get().projectSwitchSeq === projectSwitchSeq &&
        get().conversation === conversation &&
        get().activeConversationId === active;
      set({
        isStreamingChat: true,
        chatAbortController: controller,
        chatError: null,
        streamingText: "",
      });
      try {
        await streamVaultChat({
          conversation,
          entity,
          projectId: project.id,
          message,
          mode: "chat",
          files,
          llmOverride,
          signal: controller.signal,
          onEvent: (ev) => {
            if (!current()) return;
            if (ev.type === "error") set({ chatError: ev.message });
            if (ev.type === "done")
              set((s) => ({
                chatMessages: [...s.chatMessages, ev.userMessage, ev.assistantMessage],
              }));
          },
        });
      } catch (err) {
        if (current() && !isAbortError(err))
          set({ chatError: err instanceof Error ? err.message : String(err) });
      } finally {
        if (get().chatAbortController === controller)
          set({ isStreamingChat: false, chatAbortController: null });
      }
      return;
    }
    let targetConvId = get().activeConversationId;
    if (!targetConvId) {
      const created = await get().createNewConversation({
        projectId: project.id,
        audience: conversationAudience,
      });
      if (!created) return;
      targetConvId = created.id;
    }

    if (get().streamingConversationIds[targetConvId]) {
      return;
    }

    const controller = new AbortController();
    const nav = get().activeNav;
    const scopedMaterialId =
      get().activeNav === "projects" &&
      get().projectsSubView === "detail" &&
      (get().projectTab === "materials" ||
        (get().projectTab === "knowledge" && get().verifySection === "materials"))
        ? get().selectedMaterialId
        : null;

    const currentRevisionId =
      get().vaultOverview?.currentRevisionId ?? project.currentRevisionId ?? null;

    set((s) => ({
      isStreamingChat: s.activeConversationId === targetConvId ? true : s.isStreamingChat,
      streamingConversationIds: {
        ...s.streamingConversationIds,
        [targetConvId]: true,
      },
      conversationAbortControllers: {
        ...s.conversationAbortControllers,
        [targetConvId]: controller,
      },
      ...(s.activeConversationId === targetConvId
        ? {
            streamingText: "",
            streamingTrace: [],
            streamingNotes: [],
            streamingPeople: [],
            activeTurnProgress: null,
            chatError: null,
          }
        : {}),
      chatAbortController:
        s.activeConversationId === targetConvId ? controller : s.chatAbortController,
    }));

    let boundTurnId: string | null = null;
    let lastSeq = 0;

    try {
      await streamConversationTurn({
        conversationId: targetConvId,
        input: {
          message,
          mode: "ask",
          audience: conversationAudience,
          page: {
            nav: nav === "todos" ? "chat" : nav,
            projectId: project.id,
            materialId: scopedMaterialId,
            personId: get().selectedPersonId,
          },
          scope: {
            kind: scopedMaterialId ? "material" : "project",
            ids: [scopedMaterialId ?? project.id],
            projectId: project.id,
            label: `${project.code} · ${project.name}`,
            revisionId: currentRevisionId,
          },
          supplementNote,
          idempotencyKey,
          ...(llmOverride.apiKey ? { llmOverride } : {}),
        },
        signal: controller.signal,
        onEvent: (ev) => {
          if (controller.signal.aborted) return;
          if ("conversationId" in ev && ev.conversationId && ev.conversationId !== targetConvId) {
            return;
          }
          if ("turnId" in ev && ev.turnId) {
            if (!boundTurnId) {
              boundTurnId = ev.turnId;
            } else if (ev.turnId !== boundTurnId) {
              return;
            }
          }
          if ("seq" in ev && typeof ev.seq === "number") {
            if (ev.seq <= lastSeq) return;
            lastSeq = ev.seq;
          }

          if (ev.type === "progress") {
            const snap: TurnProgressSnapshot = {
              conversationId: ev.conversationId,
              turnId: ev.turnId,
              seq: ev.seq,
              stage: ev.stage,
              message: ev.message,
              counts: ev.counts,
            };
            if (get().activeConversationId === targetConvId) {
              set({ activeTurnProgress: snap });
            }
          } else if (ev.type === "answer") {
            set((s) => {
              const prevMsgs = s.messagesByConversation[targetConvId] ?? [];
              const nextMsgs = [
                ...prevMsgs.filter(
                  (m) => m.id !== ev.userMessage.id && m.id !== ev.assistantMessage.id,
                ),
                ev.userMessage,
                ev.assistantMessage,
              ];
              const isCurrent = s.activeConversationId === targetConvId;
              return {
                messagesByConversation: {
                  ...s.messagesByConversation,
                  [targetConvId]: nextMsgs,
                },
                ...(isCurrent
                  ? {
                      chatMessages: nextMsgs,
                      activeTurnProgress: null,
                      streamingText: "",
                      streamingTrace: [],
                    }
                  : {}),
              };
            });
          } else if (ev.type === "error") {
            if (get().activeConversationId === targetConvId) {
              set({ chatError: ev.message, activeTurnProgress: null });
            }
          }
        },
      });

      await get().loadConversations();
    } catch (err) {
      if (!isAbortError(err) && get().activeConversationId === targetConvId) {
        set({ chatError: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      set((s) => {
        const nextStreaming = { ...s.streamingConversationIds };
        delete nextStreaming[targetConvId];
        const nextCtrls = { ...s.conversationAbortControllers };
        delete nextCtrls[targetConvId];
        const isCurrent = s.activeConversationId === targetConvId;
        return {
          streamingConversationIds: nextStreaming,
          conversationAbortControllers: nextCtrls,
          ...(isCurrent
            ? {
                isStreamingChat: false,
                activeTurnProgress: null,
                chatAbortController: null,
              }
            : {}),
        };
      });
    }
  },

  cancelChatTurn: () => {
    const activeConvId = get().activeConversationId;
    if (activeConvId && get().conversationAbortControllers[activeConvId]) {
      get().conversationAbortControllers[activeConvId]?.abort();
    }
    get().chatAbortController?.abort();
    set((s) => {
      const nextStreaming = { ...s.streamingConversationIds };
      const nextCtrls = { ...s.conversationAbortControllers };
      if (activeConvId) {
        delete nextStreaming[activeConvId];
        delete nextCtrls[activeConvId];
      }
      return {
        streamingConversationIds: nextStreaming,
        conversationAbortControllers: nextCtrls,
        isStreamingChat: false,
        activeTurnProgress: null,
        chatAbortController: null,
      };
    });
  },

  toggleActionItem: async (actionId, completed) => {
    const project = get().project;
    if (!project) return;
    const res = await apiClient.api.projects[":projectId"].actions[":actionId"].$patch({
      param: { projectId: project.id, actionId },
      json: {
        completed,
        expectedVersion:
          get()
            .getRoadmapCard()
            ?.payload.actions.find((a) => a.id === actionId)?.actionVersion ?? 0,
      },
    });
    if (!res.ok) {
      if (res.status === 409 && get().project?.id === project.id) {
        get().pushToast("warn", "行动已变化，请重新核对");
        await get().loadProject(project.id);
      }
      return;
    }
    const data = await res.json();
    set((s) => ({
      cards:
        s.project?.id !== project.id
          ? s.cards
          : s.cards.map((c) =>
              c.cardType === "action_roadmap"
                ? { ...c, payload: { ...c.payload, actions: data.actions } }
                : c,
            ),
    }));
    const personId = get().selectedPersonId;
    if (personId && get().project?.id === project.id) await get().selectPerson(personId);
    void get().loadProjectsList();
  },

  resetDemoProject: async () => {
    const projectId = get().project?.id;
    if (!projectId || !["scene-c-yanhu", "scene-a-wanyu", "cross-ct-26110"].includes(projectId))
      return;
    const res = await apiClient.api.projects[":projectId"].reset.$post({
      param: { projectId },
    });
    if (!res.ok) return;
    await get().loadProjectsList();
    await get().switchProject(projectId);
    get().pushToast("info", "已恢复演示项目与人物状态");
  },

  runGlobalSearch: async (q) => {
    set({ globalSearchQuery: q });
    const trimmed = q.trim();
    if (!trimmed) {
      set({ globalSearchHits: [], isSearchingVault: false });
      return;
    }
    set({ isSearchingVault: true });
    try {
      const res = await searchVaultApi({
        q: trimmed,
        projectId: get().activeProjectId ?? undefined,
      });
      if (get().globalSearchQuery === q) {
        set({ globalSearchHits: res.hits, isSearchingVault: false });
      }
    } catch {
      if (get().globalSearchQuery === q) {
        set({ isSearchingVault: false });
      }
    }
  },

  clearGlobalSearch: () =>
    set({ globalSearchQuery: "", globalSearchHits: [], isSearchingVault: false }),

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

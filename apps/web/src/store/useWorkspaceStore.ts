import type {
  ActionRoadmapPayload,
  AgentTraceEvent,
  AnchoredEvidenceLocation,
  CardDiffItem,
  ChatMessage,
  ChatNoteChange,
  ChatPersonAlertChange,
  DeterministicFactItem,
  EvidenceQuote,
  IsolatedDraftsPayload,
  KnowledgeCardType,
  PersonProfile,
  PersonRoleType,
  SourceMaterialType,
  StakeholderProtocolPayload,
  TechBoundaryPayload,
  TruthReconciliationPayload,
  VaultNoteDetail,
  VaultNoteMeta,
  VaultSearchHit,
} from "@cangting/shared";
import { create } from "zustand";
import {
  type CreateProjectInput,
  type LlmOverrideConfig,
  type PeopleGraphResponse,
  type PersonDetailResponse,
  apiClient,
  createProjectApi,
  fetchChatMessages,
  fetchPeopleGraph,
  fetchPersonDetail,
  fetchProjectVaultOverview,
  fetchProjectsList,
  fetchVaultNote,
  postMarkAllPeopleRead,
  postMarkPersonRead,
  searchVaultApi,
  streamVaultChat,
} from "../lib/api";

export interface ProjectStatsDTO {
  pendingActionCount: number;
  blockerCount: number;
  materialCount: number;
  summary: string;
}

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
  stats?: ProjectStatsDTO;
}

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
  project: ProjectDTO;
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
}

export interface GraphFilters {
  projectId: string;
  roleType: PersonRoleType | "";
  onlyUnread: boolean;
  onlyAlert: boolean;
  q: string;
}

export interface ToastItem {
  id: string;
  kind: "info" | "success" | "warn" | "error";
  text: string;
}

export type ActiveNav = "people" | "chat" | "projects";
export type ProjectDetailTab = "overview" | "drafts" | "verify";
export type VerifySubSection = "boundary" | "knowledge" | "materials";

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

function isStructuredProjectNote(notePath: string): boolean {
  return (
    notePath.startsWith("projects/") &&
    (notePath.endsWith("/01-项目背景与边界.md") ||
      notePath.endsWith("/02-项目进展与快照.md") ||
      notePath.endsWith("/03-涉及人员.md") ||
      notePath.endsWith("/04-对话历史与事实索引.md"))
  );
}

function loadSavedLlmOverride(): LlmOverrideConfig {
  try {
    const raw = sessionStorage.getItem("cangting_llm_override");
    return raw ? (JSON.parse(raw) as LlmOverrideConfig) : {};
  } catch {
    return {};
  }
}

interface WorkspaceState {
  loading: boolean;
  error: string | null;
  health: { llmConfigured: boolean; model: string; baseURL: string; harness: string } | null;

  // Core navigation
  activeNav: ActiveNav;
  showSettingsModal: boolean;
  showCreateProjectModal: boolean;
  llmOverride: LlmOverrideConfig;

  // Projects list & active project
  projectsList: ProjectDTO[];
  project: ProjectDTO | null;
  materials: MaterialDTO[];
  cards: KnowledgeCardDTO[];
  runHistory: RunHistoryItemDTO[];

  // View 1: People graph
  peopleGraph: PeopleGraphResponse | null;
  graphFilters: GraphFilters;
  selectedPersonId: string | null;
  selectedPersonDetail: PersonDetailResponse | null;
  localPersonFallback: LocalPersonFallback | null;
  loadingPersonDetail: boolean;

  // View 2: Agent chat
  chatMessages: ChatMessage[];
  isStreamingChat: boolean;
  streamingText: string;
  streamingTrace: AgentTraceEvent[];
  streamingNotes: ChatNoteChange[];
  streamingPeople: ChatPersonAlertChange[];
  chatError: string | null;
  chatAbortController: AbortController | null;

  // View 3: Project Vault explorer
  projectsSubView: "list" | "detail";
  projectTab: ProjectDetailTab;
  verifySection: VerifySubSection;
  activeDraftIdHint: string | null;
  vaultOverview: VaultOverviewDTO | null;
  selectedNotePath: string;
  selectedNoteDetail: VaultNoteDetail | null;
  loadingNoteDetail: boolean;
  projectViewMode: "structured" | "markdown";
  selectedMaterialId: string;
  focusedAnchor: FocusedAnchorState | null;

  // Global search & toasts
  globalSearchQuery: string;
  globalSearchHits: VaultSearchHit[];
  isSearchingVault: boolean;
  toasts: ToastItem[];

  // Actions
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
  setSelectedMaterialId: (materialId: string) => void;
  clearFocusedAnchor: () => void;

  loadHealth: () => Promise<void>;
  loadProjectsList: () => Promise<void>;
  loadProject: (projectId?: string) => Promise<void>;
  openProjectDetail: (
    projectId: string,
    tab?: ProjectDetailTab,
    verifySection?: VerifySubSection,
  ) => Promise<void>;
  switchProject: (
    projectId: string,
    opts?: {
      navigateTo?: ActiveNav;
      noteKey?: "background" | "progress" | "people" | "facts";
      projectTab?: ProjectDetailTab;
      verifySection?: VerifySubSection;
    },
  ) => Promise<void>;
  createNewProject: (input: CreateProjectInput) => Promise<ProjectDTO>;
  loadPeopleGraph: () => Promise<void>;
  loadVaultOverview: (projectId?: string) => Promise<void>;
  loadChatMessages: (projectId?: string) => Promise<void>;
  loadWorkspaceAll: (projectId?: string) => Promise<void>;

  setGraphFilters: (patch: Partial<GraphFilters>) => Promise<void>;
  selectPerson: (personId: string | null) => Promise<void>;
  markPersonRead: (personId: string) => Promise<void>;
  markAllRead: () => Promise<void>;

  selectVaultNote: (notePath: string, mode?: "structured" | "markdown") => Promise<void>;
  focusFactAnchor: (
    fact: DeterministicFactItem,
    anchor?: AnchoredEvidenceLocation,
    labelHint?: string,
  ) => Promise<void>;
  focusEvidenceQuote: (quote: EvidenceQuote, labelHint?: string) => Promise<void>;

  jumpToPerson: (personIdOrName: string) => Promise<void>;
  jumpToVaultNote: (notePath: string, mode?: "structured" | "markdown") => Promise<void>;

  sendChatTurn: (input: {
    message: string;
    files?: File[];
    mode?: "auto" | "chat" | "ingest";
  }) => Promise<void>;
  cancelChatTurn: () => void;

  toggleActionItem: (actionId: string, completed: boolean) => Promise<void>;
  resetDemoProject: () => Promise<void>;

  runGlobalSearch: (q: string) => Promise<void>;
  clearGlobalSearch: () => void;

  // Typed card selectors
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

  activeNav: "projects",
  showSettingsModal: false,
  showCreateProjectModal: false,
  llmOverride: loadSavedLlmOverride(),

  projectsList: [],
  project: null,
  materials: [],
  cards: [],
  runHistory: [],

  peopleGraph: null,
  graphFilters: {
    projectId: "",
    roleType: "",
    onlyUnread: false,
    onlyAlert: false,
    q: "",
  },
  selectedPersonId: null,
  selectedPersonDetail: null,
  localPersonFallback: null,
  loadingPersonDetail: false,

  chatMessages: [],
  isStreamingChat: false,
  streamingText: "",
  streamingTrace: [],
  streamingNotes: [],
  streamingPeople: [],
  chatError: null,
  chatAbortController: null,

  projectsSubView: "list",
  projectTab: "overview",
  verifySection: "boundary",
  activeDraftIdHint: null,
  vaultOverview: null,
  selectedNotePath: PROJECT_NOTE_PATHS.background,
  selectedNoteDetail: null,
  loadingNoteDetail: false,
  projectViewMode: "structured",
  selectedMaterialId: "mat-c-transcript",
  focusedAnchor: null,

  globalSearchQuery: "",
  globalSearchHits: [],
  isSearchingVault: false,
  toasts: [],

  pushToast: (kind, text) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, kind, text }] }));
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 3600);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  setActiveNav: (nav) => {
    const prevNav = get().activeNav;
    const prevSubView = get().projectsSubView;
    const popToList = nav === "projects" && prevNav === "projects" && prevSubView === "detail";
    set({
      activeNav: nav,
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
    } catch {
      // ignore storage failure
    }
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
  clearFocusedAnchor: () => set({ focusedAnchor: null }),

  loadHealth: async () => {
    try {
      const res = await apiClient.api.health.$get();
      if (res.ok) {
        const data = await res.json();
        set({ health: data });
      }
    } catch {
      // ignore transient probe errors
    }
  },

  loadProjectsList: async () => {
    const list = (await fetchProjectsList()) as unknown as ProjectDTO[];
    set({ projectsList: list });
  },

  loadProject: async (projectId = DEFAULT_PROJECT_ID) => {
    const res = await apiClient.api.projects[":projectId"].$get({
      param: { projectId },
    });
    if (!res.ok) {
      throw new Error(`加载项目失败 (${res.status})`);
    }
    const data = await res.json();
    set({
      project: data.project as ProjectDTO,
      materials: data.materials as MaterialDTO[],
      cards: data.cards as KnowledgeCardDTO[],
      runHistory: data.runHistory as RunHistoryItemDTO[],
    });
  },

  openProjectDetail: async (projectId, tab = "overview", verifySection = undefined) => {
    const activeId = get().project?.id;
    const noteKey = tab === "verify" ? "facts" : tab === "drafts" ? "progress" : "background";
    const nextVerifySection =
      verifySection ?? (tab === "verify" ? "boundary" : get().verifySection);
    if (activeId === projectId) {
      const targetPath = getProjectNotePaths(get().project)[noteKey];
      set({
        activeNav: "projects",
        projectsSubView: "detail",
        projectTab: tab,
        verifySection: nextVerifySection,
        activeDraftIdHint: null,
        projectViewMode: "structured",
        selectedPersonId: null,
        selectedPersonDetail: null,
        localPersonFallback: null,
        loadingPersonDetail: false,
      });
      await get().selectVaultNote(targetPath, "structured");
      return;
    }
    await get().switchProject(projectId, {
      navigateTo: "projects",
      noteKey,
      projectTab: tab,
      verifySection: nextVerifySection,
    });
  },

  switchProject: async (projectId, opts) => {
    get().cancelChatTurn();
    const known = get().projectsList.find((p) => p.id === projectId);
    const provisionalPaths = getProjectNotePaths(known ?? { id: projectId, code: "" });
    const nextTab: ProjectDetailTab =
      opts?.projectTab ?? (opts?.noteKey === "facts" ? "verify" : "overview");
    const nextVerifySection: VerifySubSection =
      opts?.verifySection ?? (opts?.noteKey === "facts" ? "materials" : "boundary");
    set({
      loading: true,
      error: null,
      focusedAnchor: null,
      chatError: null,
      streamingText: "",
      streamingTrace: [],
      ...(opts?.navigateTo
        ? {
            activeNav: opts.navigateTo,
            selectedPersonId: null,
            selectedPersonDetail: null,
            localPersonFallback: null,
            loadingPersonDetail: false,
          }
        : {}),
      ...(opts?.navigateTo === "projects"
        ? {
            projectsSubView: "detail",
            projectTab: nextTab,
            verifySection: nextVerifySection,
            activeDraftIdHint: null,
            projectViewMode: "structured",
          }
        : {}),
    });

    try {
      await Promise.all([
        get().loadProject(projectId),
        get().loadVaultOverview(projectId),
        get().loadChatMessages(projectId),
      ]);
      const resolvedProject = get().project;
      const targetPaths = getProjectNotePaths(resolvedProject);
      const targetKey = opts?.noteKey ?? "background";
      const nextNotePath = resolvedProject ? targetPaths[targetKey] : provisionalPaths[targetKey];
      await get().selectVaultNote(nextNotePath, "structured");
      set({ loading: false, error: null });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  createNewProject: async (input) => {
    const created = (await createProjectApi(input)) as unknown as ProjectDTO;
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

  loadPeopleGraph: async () => {
    const filters = get().graphFilters;
    const graph = await fetchPeopleGraph(filters);
    set({ peopleGraph: graph });
  },

  loadVaultOverview: async (projectId = DEFAULT_PROJECT_ID) => {
    const overview = (await fetchProjectVaultOverview(projectId)) as unknown as VaultOverviewDTO;
    const currentMatId = get().selectedMaterialId;
    const matExists = overview.materials.some((m) => m.id === currentMatId);
    set({
      vaultOverview: overview,
      ...(matExists ? {} : { selectedMaterialId: overview.materials[0]?.id ?? "mat-c-card" }),
    });
  },

  loadChatMessages: async (projectId = DEFAULT_PROJECT_ID) => {
    const res = await fetchChatMessages(projectId);
    set({ chatMessages: res.messages as ChatMessage[] });
  },

  loadWorkspaceAll: async (projectId = DEFAULT_PROJECT_ID) => {
    const isInitial = !get().project;
    if (isInitial) set({ loading: true, error: null });
    try {
      await Promise.all([
        get().loadHealth(),
        get().loadProjectsList(),
        get().loadProject(projectId),
        get().loadPeopleGraph(),
        get().loadVaultOverview(projectId),
        get().loadChatMessages(projectId),
      ]);

      const personId = get().selectedPersonId;
      const currentPaths = getProjectNotePaths(get().project);
      const notePath =
        get().selectedNotePath && isStructuredProjectNote(get().selectedNotePath)
          ? currentPaths.background
          : get().selectedNotePath || currentPaths.background;
      await Promise.all([
        personId ? get().selectPerson(personId) : Promise.resolve(),
        notePath ? get().selectVaultNote(notePath, get().projectViewMode) : Promise.resolve(),
      ]);

      set({ loading: false, error: null });
    } catch (err) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  setGraphFilters: async (patch) => {
    set((s) => ({
      graphFilters: { ...s.graphFilters, ...patch },
    }));
    await get().loadPeopleGraph();
  },

  selectPerson: async (personId) => {
    if (!personId) {
      set({
        selectedPersonId: null,
        selectedPersonDetail: null,
        localPersonFallback: null,
        loadingPersonDetail: false,
      });
      return;
    }
    set({
      selectedPersonId: personId,
      localPersonFallback: null,
      loadingPersonDetail: true,
    });
    try {
      const detail = await fetchPersonDetail(personId);
      if (get().selectedPersonId === personId) {
        set({ selectedPersonDetail: detail, loadingPersonDetail: false });
      }
    } catch {
      if (get().selectedPersonId === personId) {
        set({ loadingPersonDetail: false });
      }
    }
  },

  markPersonRead: async (personId) => {
    const res = await postMarkPersonRead(personId);
    await Promise.all([
      get().loadPeopleGraph(),
      get().loadVaultOverview(get().project?.id ?? DEFAULT_PROJECT_ID),
      get().selectedPersonId === personId ? get().selectPerson(personId) : Promise.resolve(),
    ]);
    get().pushToast("success", `已阅「${res.person.name}」新动态，已消除蓝点`);
  },

  markAllRead: async () => {
    const res = await postMarkAllPeopleRead();
    await Promise.all([
      get().loadPeopleGraph(),
      get().loadVaultOverview(get().project?.id ?? DEFAULT_PROJECT_ID),
      get().selectedPersonId ? get().selectPerson(get().selectedPersonId) : Promise.resolve(),
    ]);
    if (res.clearedCount > 0) {
      get().pushToast("success", `已清空 ${res.clearedCount} 位人物的未读蓝点`);
    }
  },

  selectVaultNote: async (notePath, mode) => {
    const resolvedMode = mode ?? (isStructuredProjectNote(notePath) ? "structured" : "markdown");
    set({
      selectedNotePath: notePath,
      projectViewMode: resolvedMode,
      loadingNoteDetail: true,
    });
    try {
      const detail = await fetchVaultNote(notePath);
      if (get().selectedNotePath === notePath) {
        set({ selectedNoteDetail: detail, loadingNoteDetail: false });
      }
    } catch {
      if (get().selectedNotePath === notePath) {
        set({ loadingNoteDetail: false });
      }
    }
  },

  focusFactAnchor: async (fact, anchor, labelHint) => {
    const targetAnchor = anchor ?? fact.anchors[0];
    if (!targetAnchor) return;
    const factsPath = getProjectNotePaths(get().project).facts;
    const stripped = fact.title.replace(/^[^｜|]+[｜|]\s*/, "").trim();
    const resolvedTitle =
      labelHint?.trim() ||
      (stripped.length <= 4
        ? fact.statement
          ? `${fact.title}：${fact.statement.slice(0, 26)}`
          : fact.title
        : fact.title);
    set({
      activeNav: "projects",
      projectsSubView: "detail",
      projectTab: "verify",
      verifySection: "materials",
      projectViewMode: "structured",
      selectedMaterialId: targetAnchor.materialId,
      focusedAnchor: {
        factId: fact.id,
        factTitle: resolvedTitle,
        materialId: targetAnchor.materialId,
        quote: targetAnchor.quote,
        startOffset: targetAnchor.startOffset,
        endOffset: targetAnchor.endOffset,
        lineStart: targetAnchor.lineStart,
      },
    });
    if (get().selectedNotePath !== factsPath) {
      await get().selectVaultNote(factsPath, "structured");
    } else {
      set({ projectViewMode: "structured" });
    }
  },

  focusEvidenceQuote: async (quote, labelHint) => {
    const factsPath = getProjectNotePaths(get().project).facts;
    const facts = get().vaultOverview?.deterministicFacts ?? [];
    for (const f of facts) {
      const matched = f.anchors.find(
        (a) => a.materialId === quote.materialId && a.quote === quote.quote,
      );
      if (matched) {
        await get().focusFactAnchor(f, matched, labelHint);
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
      projectTab: "verify",
      verifySection: "materials",
      projectViewMode: "structured",
      selectedMaterialId: quote.materialId,
      focusedAnchor: {
        factId: "evidence-jump",
        factTitle: labelHint?.trim() || quote.materialTitle,
        materialId: quote.materialId,
        quote: quote.quote,
        startOffset,
        endOffset,
        lineStart,
      },
    });
    await get().selectVaultNote(factsPath, "structured");
  },

  jumpToPerson: async (personIdOrName) => {
    const normalized = personIdOrName.replace(/\[\[|\]\]/g, "").trim();
    const shortToken = normalized.split(/[/（(]/)[0]?.trim() || normalized;
    const candidates = get().peopleGraph?.people ?? get().vaultOverview?.people ?? [];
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

  jumpToVaultNote: async (notePath, mode) => {
    const clean = notePath.replace(/\[\[|\]\]/g, "").trim();
    const allProjects = get().projectsList;
    const upperClean = clean.toUpperCase();
    const matchedProject = allProjects.find(
      (p) =>
        clean === p.id ||
        clean === `proj:${p.id}` ||
        upperClean === p.code.toUpperCase() ||
        upperClean.includes(p.code.toUpperCase()) ||
        (clean.includes("望桐") && p.code === "CT-26110") ||
        (clean.includes("砚湖") && p.code === "CT-26114") ||
        (clean.includes("湾屿") && p.code === "CT-26108"),
    );

    const resolveTabForPath = (path: string): ProjectDetailTab =>
      path.endsWith("/04-对话历史与事实索引.md") ? "verify" : "overview";

    const resolveNoteKeyForPath = (
      path: string,
    ): "background" | "progress" | "people" | "facts" => {
      if (path.endsWith("/02-项目进展与快照.md")) return "progress";
      if (path.endsWith("/03-涉及人员.md")) return "people";
      if (path.endsWith("/04-对话历史与事实索引.md")) return "facts";
      return "background";
    };

    if (matchedProject && matchedProject.id !== get().project?.id) {
      const targetKey = clean.endsWith(".md") ? resolveNoteKeyForPath(clean) : "background";
      const targetTab = clean.endsWith(".md") ? resolveTabForPath(clean) : "overview";
      await get().switchProject(matchedProject.id, {
        navigateTo: "projects",
        noteKey: targetKey,
        projectTab: targetTab,
        verifySection: targetKey === "facts" ? "materials" : "boundary",
      });
      if (mode === "markdown" && clean.endsWith(".md")) {
        await get().selectVaultNote(clean, "markdown");
      }
      return;
    }

    const currentPaths = getProjectNotePaths(get().project);
    let targetPath = clean;
    if (matchedProject && !clean.endsWith(".md")) {
      targetPath = getProjectNotePaths(matchedProject).background;
    } else if (clean.startsWith("projects/") && !clean.endsWith(".md")) {
      targetPath = currentPaths.background;
    } else if (!clean.endsWith(".md")) {
      const allNotes = get().vaultOverview?.notes ?? [];
      const found = allNotes.find((n) => n.path.includes(clean) || n.title.includes(clean));
      if (found) targetPath = found.path;
    }

    const nextMode = mode ?? (isStructuredProjectNote(targetPath) ? "structured" : "markdown");
    const nextTab = resolveTabForPath(targetPath);
    const isFactsNote = targetPath.endsWith("/04-对话历史与事实索引.md");
    set({
      activeNav: "projects",
      projectsSubView: "detail",
      projectTab: nextTab,
      ...(isFactsNote ? { verifySection: "materials" as const } : {}),
      projectViewMode: nextMode,
    });
    await get().selectVaultNote(targetPath, nextMode);
  },

  sendChatTurn: async ({ message, files, mode = "auto" }) => {
    const { project, isStreamingChat, llmOverride } = get();
    if (!project || isStreamingChat) return;
    if (!message.trim() && (!files || files.length === 0)) return;

    const controller = new AbortController();
    set({
      isStreamingChat: true,
      streamingText: "",
      streamingTrace: [],
      streamingNotes: [],
      streamingPeople: [],
      chatError: null,
      chatAbortController: controller,
    });

    try {
      let sawVaultUpdate = false;
      await streamVaultChat({
        projectId: project.id,
        message,
        mode,
        files,
        llmOverride,
        signal: controller.signal,
        onEvent: (ev) => {
          if (ev.type === "trace") {
            set((s) => ({ streamingTrace: [...s.streamingTrace, ev.event] }));
          } else if (ev.type === "text_delta") {
            set((s) => ({ streamingText: s.streamingText + ev.delta }));
          } else if (ev.type === "vault_updated") {
            sawVaultUpdate = true;
            set({
              streamingNotes: ev.updatedNotes,
              streamingPeople: ev.affectedPeople,
            });
          } else if (ev.type === "error") {
            set({ chatError: ev.message });
          } else if (ev.type === "done") {
            set((s) => ({
              chatMessages: [
                ...s.chatMessages.filter(
                  (m) => m.id !== ev.userMessage.id && m.id !== ev.assistantMessage.id,
                ),
                ev.userMessage,
                ev.assistantMessage,
              ],
              streamingText: "",
              streamingTrace: [],
              streamingNotes: [],
              streamingPeople: [],
            }));
          }
        },
      });

      if (sawVaultUpdate || mode === "ingest" || (files && files.length > 0)) {
        await Promise.all([
          get().loadProjectsList(),
          get().loadProject(project.id),
          get().loadPeopleGraph(),
          get().loadVaultOverview(project.id),
          get().loadChatMessages(project.id),
        ]);
        const personId = get().selectedPersonId;
        if (personId && !personId.startsWith("local:")) await get().selectPerson(personId);
        const notePath = get().selectedNotePath;
        if (notePath) await get().selectVaultNote(notePath, get().projectViewMode);
      } else {
        await get().loadChatMessages(project.id);
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        set({ chatError: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      set({ isStreamingChat: false, chatAbortController: null });
    }
  },

  cancelChatTurn: () => {
    get().chatAbortController?.abort();
    set({ isStreamingChat: false, chatAbortController: null });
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
    void get().loadProjectsList();
  },

  resetDemoProject: async () => {
    const targetId = DEFAULT_PROJECT_ID;
    const res = await apiClient.api.projects[":projectId"].reset.$post({
      param: { projectId: targetId },
    });
    if (!res.ok) return;
    set({
      focusedAnchor: null,
      chatError: null,
      streamingText: "",
      streamingTrace: [],
      projectsSubView: "list",
      projectTab: "overview",
      verifySection: "boundary",
      activeDraftIdHint: null,
      selectedNotePath: PROJECT_NOTE_PATHS.background,
      projectViewMode: "structured",
      selectedPersonId: null,
      selectedPersonDetail: null,
      localPersonFallback: null,
      graphFilters: {
        projectId: "",
        roleType: "",
        onlyUnread: false,
        onlyAlert: false,
        q: "",
      },
    });
    await get().loadWorkspaceAll(targetId);
    get().pushToast("info", "已恢复预置演示项目与人物初始状态");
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
        projectId: get().project?.id ?? DEFAULT_PROJECT_ID,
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

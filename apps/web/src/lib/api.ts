import type { AppType } from "@cangting/server/src/app";
import type { DecisionChain } from "@cangting/server/src/vault/decision-chain";
import { DraftReviewSchema } from "@cangting/shared";
import type {
  AgentTraceEvent,
  ArchiveJobEventItem,
  ArchiveJobItem,
  ChatCitationItem,
  ChatMessage,
  ChatStreamEvent,
  ConfirmArchiveJobInput,
  ConversationItem,
  CreateConversationInput,
  CreateConversationTurnInput,
  IsolatedDraftItem,
  PeopleGraphEdge,
  PeopleGraphProjectNode,
  PersonProfile,
  PersonRoleType,
  ProjectCreateInput,
  VaultNoteDetail,
  VaultNoteMeta,
  VaultRevisionItem,
  VaultSearchHit,
} from "@cangting/shared";
import { hc } from "hono/client";

export const apiClient = hc<AppType>("/");

export interface LlmOverrideConfig {
  apiKey?: string;
  baseURL?: string;
  model?: string;
}

export interface ProjectSummaryResponse {
  attentionEnabled?: boolean;
  stats?: {
    pendingActionCount: number;
    totalActionCount?: number;
    completedActionCount?: number;
    missingParamCount?: number;
    highConflictCount?: number;
    blockerCount: number;
    urgentCount?: number;
    materialCount: number;
    nextDeadline?: string | null;
    nextActionTitle?: string | null;
    stageIndex?: number;
    stageLabel?: string;
    readinessPct?: number;
    summary: string;
  };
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
  materialCount?: number;
  noteCount?: number;
  peopleCount?: number;
  currentRevisionId?: string | null;
}

export interface PeopleGraphResponse {
  people: PersonProfile[];
  projectNodes: PeopleGraphProjectNode[];
  edges: PeopleGraphEdge[];
  stats: {
    totalPeople: number;
    unreadCount: number;
    redlineAlertCount: number;
  };
}

export interface PersonMentionItem {
  projectId: string;
  materialId: string;
  materialTitle: string;
  quote: string;
  speaker?: string;
  timestamp?: string;
  lineStart: number | null;
  startOffset: number | null;
  endOffset: number | null;
  paragraphIndex?: number | null;
  sheetName?: string | null;
  cellRef?: string | null;
}

export interface PersonManualMemo {
  text: string;
  createdAt?: string;
}

export interface PersonRelatedAction {
  projectId: string;
  projectCode: string;
  projectName: string;
  id: string;
  title: string;
  deadline: string;
  urgency: "urgent" | "high" | "normal";
  completed: boolean;
  targetParty: string;
}

export interface PersonDetailResponse {
  person: PersonProfile;
  note: VaultNoteDetail | null;
  relatedDrafts: Array<IsolatedDraftItem & { projectId?: string; projectCode?: string }>;
  recentRevisions: VaultRevisionItem[];
  manualMemos?: PersonManualMemo[];
  relatedActions?: PersonRelatedAction[];
  recentMentions?: PersonMentionItem[];
}

export interface PatchVaultNoteResponse {
  ok: boolean;
  policyBlocked: boolean;
  violations: string[];
  error?: string;
  note?: VaultNoteDetail;
  revision?: VaultRevisionItem;
  affectedPeople?: Array<{
    personId: string;
    name: string;
    hasUnreadUpdate: boolean;
    hasRedlineAlert: boolean;
    summary: string;
  }>;
  resolvedParam?: {
    paramName: string;
    whyCritical: string;
    askWhom: string;
    blockingStep: string;
    confirmedValue?: string;
  };
}

export type CheckRedlinesResponse = import("@cangting/shared").DraftReview;

export interface SubmitArchiveJobResponse {
  taskId: string;
  materialId: string;
  deduplicated: boolean;
  job: ArchiveJobItem;
  userMessage: ChatMessage | null;
}

function parseSseBlock<T>(rawBlock: string): T | null {
  const lines = rawBlock.split("\n");
  const dataLines: string[] = [];
  for (const line of lines) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }
  const dataLine = dataLines.join("\n");
  if (!dataLine) return null;
  try {
    return JSON.parse(dataLine) as T;
  } catch {
    return null;
  }
}

async function consumeSseStream<T>(response: Response, onEvent: (event: T) => void): Promise<void> {
  if (!response.body) {
    throw new Error("SSE 响应流不可用");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";
      for (const rawBlock of chunks) {
        const parsed = parseSseBlock<T>(rawBlock);
        if (parsed) onEvent(parsed);
      }
    }

    const tail = buffer.trim();
    if (tail) {
      const parsed = parseSseBlock<T>(tail);
      if (parsed) onEvent(parsed);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function fetchProjects(signal?: AbortSignal): Promise<ProjectSummaryResponse[]> {
  const res = await fetch("/api/projects", { signal });
  if (!res.ok) {
    throw new Error(`加载项目列表失败 (${res.status})`);
  }
  const data = (await res.json()) as { projects: ProjectSummaryResponse[] };
  return data.projects;
}

export async function createProjectApi(
  input: Partial<ProjectCreateInput> & { name: string },
): Promise<ProjectSummaryResponse> {
  const res = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await res.json()) as { project?: ProjectSummaryResponse; error?: string };
  if (!res.ok || !data.project) {
    throw new Error(data.error ?? `新建项目失败 (${res.status})`);
  }
  return data.project;
}

export async function fetchProjectDetail(projectId: string, signal?: AbortSignal) {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}`, { signal });
  if (!res.ok) {
    throw new Error(`加载项目失败 (${res.status})`);
  }
  return (await res.json()) as {
    project: ProjectSummaryResponse;
    materials: unknown[];
    cards: unknown[];
    latestRun: unknown;
    runHistory: unknown[];
  };
}

export async function submitArchiveJobApi(params: {
  conversation?: string;
  entity?: string;
  projectId: string;
  message?: string;
  supplementNote?: string;
  files?: File[];
  idempotencyKey?: string;
  fileName?: string;
  llmOverride?: LlmOverrideConfig;
}): Promise<SubmitArchiveJobResponse> {
  const hasFiles = Boolean(params.files && params.files.length > 0);
  let res: Response;
  if (hasFiles && params.files) {
    const formData = new FormData();
    if (params.message?.trim()) formData.append("message", params.message);
    if (params.supplementNote?.trim()) formData.append("supplementNote", params.supplementNote);
    if (params.idempotencyKey) formData.append("idempotencyKey", params.idempotencyKey);
    if (params.llmOverride?.apiKey) {
      formData.append("llmOverride", JSON.stringify(params.llmOverride));
    }
    for (const file of params.files) {
      formData.append("files", file, file.name);
    }
    res = await fetch(
      `/api/projects/${encodeURIComponent(params.projectId)}/archive-jobs?conversation=${params.conversation ?? "default"}&target=${encodeURIComponent(params.projectId)}&entity=${encodeURIComponent(params.entity ?? "")}`,
      {
        method: "POST",
        headers: params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : undefined,
        body: formData,
      },
    );
  } else {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (params.idempotencyKey) {
      headers["Idempotency-Key"] = params.idempotencyKey;
    }
    res = await fetch(
      `/api/projects/${encodeURIComponent(params.projectId)}/archive-jobs?conversation=${params.conversation ?? "default"}&target=${encodeURIComponent(params.projectId)}&entity=${encodeURIComponent(params.entity ?? "")}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          message: params.message ?? "",
          ...(params.supplementNote?.trim() ? { supplementNote: params.supplementNote } : {}),
          ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
          ...(params.fileName ? { fileName: params.fileName } : {}),
          ...(params.llmOverride?.apiKey ? { llmOverride: params.llmOverride } : {}),
        }),
      },
    );
  }
  const data = (await res.json()) as SubmitArchiveJobResponse & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `提交归档任务失败 (${res.status})`);
  }
  return data;
}

export async function retryArchiveJobApi(params: {
  projectId: string;
  taskId: string;
  skipFailedAttachments?: boolean;
  replaceAttachments?: Array<{ attachmentId: string; file: File }>;
  llmOverride?: LlmOverrideConfig;
}): Promise<{ ok: boolean; error?: string; job?: ArchiveJobItem }> {
  const hasReplace = Boolean(params.replaceAttachments && params.replaceAttachments.length > 0);
  let res: Response;
  if (hasReplace && params.replaceAttachments) {
    const formData = new FormData();
    if (params.skipFailedAttachments) formData.append("skipFailedAttachments", "true");
    formData.append(
      "replaceAttachmentIds",
      params.replaceAttachments.map((r) => r.attachmentId).join(","),
    );
    if (params.llmOverride?.apiKey) {
      formData.append("llmOverride", JSON.stringify(params.llmOverride));
    }
    for (const r of params.replaceAttachments) {
      formData.append("files", r.file, r.file.name);
    }
    res = await fetch(
      `/api/projects/${encodeURIComponent(params.projectId)}/archive-jobs/${encodeURIComponent(params.taskId)}/retry`,
      { method: "POST", body: formData },
    );
  } else {
    res = await fetch(
      `/api/projects/${encodeURIComponent(params.projectId)}/archive-jobs/${encodeURIComponent(params.taskId)}/retry`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(params.skipFailedAttachments ? { skipFailedAttachments: true } : {}),
          ...(params.llmOverride?.apiKey ? { llmOverride: params.llmOverride } : {}),
        }),
      },
    );
  }
  const data = (await res.json()) as { ok: boolean; error?: string; job?: ArchiveJobItem };
  if (!res.ok) {
    throw new Error(data.error ?? `重试任务失败 (${res.status})`);
  }
  return data;
}

export async function resumeArchiveJobApi(params: {
  projectId: string;
  taskId: string;
  llmOverride?: LlmOverrideConfig;
}): Promise<{ ok: boolean; error?: string; job?: ArchiveJobItem }> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(params.projectId)}/archive-jobs/${encodeURIComponent(params.taskId)}/resume`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...(params.llmOverride?.apiKey ? { llmOverride: params.llmOverride } : {}),
      }),
    },
  );
  const data = (await res.json()) as { ok: boolean; error?: string; job?: ArchiveJobItem };
  if (!res.ok) {
    throw new Error(data.error ?? `恢复任务失败 (${res.status})`);
  }
  return data;
}

export async function cancelArchiveJobApi(params: {
  projectId: string;
  taskId: string;
}): Promise<{ ok: boolean; alreadyCompleted?: boolean; error?: string; job?: ArchiveJobItem }> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(params.projectId)}/archive-jobs/${encodeURIComponent(params.taskId)}/cancel`,
    { method: "POST" },
  );
  const data = (await res.json()) as {
    ok: boolean;
    alreadyCompleted?: boolean;
    error?: string;
    job?: ArchiveJobItem;
  };
  if (!res.ok) {
    throw new Error(data.error ?? `取消任务失败 (${res.status})`);
  }
  return data;
}

export function decideBusinessApi(
  projectId: string,
  taskId: string,
  input: import("@cangting/shared").BusinessCommand,
) {
  return fetch(
    `/api/projects/${encodeURIComponent(projectId)}/archive-jobs/${encodeURIComponent(taskId)}/${input.action === "undo" ? "undo" : "decide"}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
  );
}
export async function confirmArchiveJobApi(params: {
  projectId: string;
  taskId: string;
  input: ConfirmArchiveJobInput;
}): Promise<{
  ok: boolean;
  conflict?: boolean;
  status: number;
  error?: string;
  job?: ArchiveJobItem;
}> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(params.projectId)}/archive-jobs/${encodeURIComponent(params.taskId)}/confirm`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params.input),
    },
  );
  const data = (await res.json()) as {
    ok: boolean;
    conflict?: boolean;
    error?: string;
    job?: ArchiveJobItem;
  };
  return { ...data, status: res.status };
}

export async function fetchArchiveJobs(
  projectId: string,
  conversation = "default",
  signal?: AbortSignal,
): Promise<ArchiveJobItem[]> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/archive-jobs?conversation=${conversation}`,
    {
      signal,
    },
  );
  if (!res.ok) {
    throw new Error(`加载归档任务失败 (${res.status})`);
  }
  const data = (await res.json()) as { jobs: ArchiveJobItem[] };
  return data.jobs;
}

export async function fetchArchiveJobDetail(
  projectId: string,
  taskId: string,
  afterSeq = 0,
  signal?: AbortSignal,
): Promise<{ job: ArchiveJobItem; events: ArchiveJobEventItem[] }> {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/archive-jobs/${encodeURIComponent(taskId)}?afterSeq=${afterSeq}`,
    { signal },
  );
  if (!res.ok) {
    throw new Error(`加载归档任务详情失败 (${res.status})`);
  }
  return (await res.json()) as { job: ArchiveJobItem; events: ArchiveJobEventItem[] };
}

export async function streamArchiveJobEvents(params: {
  projectId: string;
  taskId: string;
  afterSeq: number;
  signal: AbortSignal;
  onEvent: (event: ArchiveJobEventItem) => void;
}): Promise<void> {
  const url = `/api/projects/${encodeURIComponent(params.projectId)}/archive-jobs/${encodeURIComponent(params.taskId)}/events?afterSeq=${params.afterSeq}&stream=1`;
  const res = await fetch(url, {
    headers: { Accept: "text/event-stream" },
    signal: params.signal,
  });
  if (!res.ok) {
    throw new Error(`订阅任务事件失败 (${res.status})`);
  }
  await consumeSseStream<ArchiveJobEventItem>(res, params.onEvent);
}

export async function streamAgentRun(params: {
  projectId: string;
  triggerReason: string;
  llmOverride?: LlmOverrideConfig;
  signal: AbortSignal;
  onEvent: (event: AgentTraceEvent) => void;
}): Promise<void> {
  const response = await fetch(`/api/projects/${encodeURIComponent(params.projectId)}/agent/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({
      triggerReason: params.triggerReason,
      ...(params.llmOverride?.apiKey ? { llmOverride: params.llmOverride } : {}),
    }),
    signal: params.signal,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Agent 请求失败 (${response.status}): ${text}`);
  }
  await consumeSseStream<AgentTraceEvent>(response, params.onEvent);
}

export async function streamVaultChat(params: {
  conversation?: string;
  entity?: string;
  projectId: string;
  message: string;
  mode?: "auto" | "chat" | "ingest";
  idempotencyKey?: string;
  files?: File[];
  llmOverride?: LlmOverrideConfig;
  signal: AbortSignal;
  onEvent: (event: ChatStreamEvent) => void;
}): Promise<void> {
  const url = `/api/projects/${encodeURIComponent(params.projectId)}/chat/stream?conversation=${params.conversation ?? "default"}&target=${encodeURIComponent(params.projectId)}&entity=${encodeURIComponent(params.entity ?? "")}`;
  const hasFiles = Boolean(params.files && params.files.length > 0);
  const mode = params.mode ?? "auto";

  let response: Response;
  if (hasFiles && params.files) {
    const formData = new FormData();
    formData.append("message", params.message);
    formData.append("mode", mode);
    if (params.idempotencyKey) {
      formData.append("idempotencyKey", params.idempotencyKey);
    }
    if (params.llmOverride?.apiKey) {
      formData.append("llmOverride", JSON.stringify(params.llmOverride));
    }
    for (const file of params.files) {
      formData.append("files", file, file.name);
    }
    response = await fetch(url, {
      method: "POST",
      headers: { Accept: "text/event-stream" },
      body: formData,
      signal: params.signal,
    });
  } else {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...(params.idempotencyKey ? { "Idempotency-Key": params.idempotencyKey } : {}),
      },
      body: JSON.stringify({
        message: params.message,
        mode,
        ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
        ...(params.llmOverride?.apiKey ? { llmOverride: params.llmOverride } : {}),
      }),
      signal: params.signal,
    });
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`对话请求失败 (${response.status}): ${text}`);
  }
  await consumeSseStream<ChatStreamEvent>(response, params.onEvent);
}

export async function fetchPeopleGraph(
  filters?: {
    projectId?: string;
    roleType?: PersonRoleType | "";
    onlyUnread?: boolean;
    onlyAlert?: boolean;
    excludeSales?: boolean;
    q?: string;
  },
  signal?: AbortSignal,
): Promise<PeopleGraphResponse> {
  const params = new URLSearchParams();
  if (filters?.projectId) params.set("projectId", filters.projectId);
  if (filters?.roleType) params.set("roleType", filters.roleType);
  if (filters?.onlyUnread) params.set("onlyUnread", "true");
  if (filters?.onlyAlert) params.set("onlyAlert", "true");
  if (filters?.excludeSales) params.set("excludeSales", "true");
  if (filters?.q?.trim()) params.set("q", filters.q.trim());

  const query = params.toString();
  const res = await fetch(`/api/people/graph${query ? `?${query}` : ""}`, { signal });
  if (!res.ok) {
    throw new Error(`加载人物组织网失败 (${res.status})`);
  }
  return (await res.json()) as PeopleGraphResponse;
}

export async function fetchPersonDetail(
  personId: string,
  signal?: AbortSignal,
): Promise<PersonDetailResponse> {
  const res = await fetch(`/api/people/${encodeURIComponent(personId)}`, { signal });
  if (!res.ok) {
    throw new Error(`加载人物档案失败 (${res.status})`);
  }
  return (await res.json()) as PersonDetailResponse;
}

export async function postMarkPersonRead(
  personId: string,
): Promise<{ ok: boolean; person: PersonProfile }> {
  const res = await fetch(`/api/people/${encodeURIComponent(personId)}/mark-read`, {
    method: "POST",
  });
  if (!res.ok) {
    throw new Error(`标为已读失败 (${res.status})`);
  }
  return (await res.json()) as { ok: boolean; person: PersonProfile };
}

export async function postMarkAllPeopleRead(
  projectId?: string,
): Promise<{ ok: boolean; clearedCount: number }> {
  const res = await fetch("/api/people/mark-all-read", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(projectId ? { projectId } : {}),
  });
  if (!res.ok) {
    throw new Error(`批量标为已读失败 (${res.status})`);
  }
  return (await res.json()) as { ok: boolean; clearedCount: number };
}

export async function fetchProjectVaultOverview(projectId: string, signal?: AbortSignal) {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/vault-overview`, {
    signal,
  });
  if (!res.ok) {
    throw new Error(`加载项目 Vault 概览失败 (${res.status})`);
  }
  return (await res.json()) as {
    project: ProjectSummaryResponse;
    decisionProgress?: DecisionChain["progress"];
    attentionEnabled?: boolean;
    currentRevisionId?: string | null;
    notes: VaultNoteMeta[];
    people: PersonProfile[];
    snapshots: Array<{
      id: string;
      status: "running" | "completed" | "failed";
      triggerReason: string;
      modelName: string;
      diffSummary: unknown[];
      policyViolationsIntercepted: number;
      durationMs: number | null;
      createdAt: number;
    }>;
    deterministicFacts: unknown[];
    materials: unknown[];
  };
}

export async function fetchVaultNote(
  notePathOrId: string,
  signal?: AbortSignal,
): Promise<VaultNoteDetail> {
  const paramName =
    notePathOrId.startsWith("note-") && !notePathOrId.includes("/") ? "noteId" : "path";
  const res = await fetch(`/api/vault/note?${paramName}=${encodeURIComponent(notePathOrId)}`, {
    signal,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `读取 Vault 笔记失败 (${res.status})`);
  }
  const data = (await res.json()) as { note: VaultNoteDetail };
  return data.note;
}

export async function patchVaultNote(body: {
  expectedVersion?: number;
  projectId: string;
  path: string;
  operation?: "replace_text" | "append_section" | "overwrite_full";
  oldText?: string;
  newText?: string;
  heading?: string;
  structuredPatch?: Record<string, unknown>;
  reason: string;
}): Promise<PatchVaultNoteResponse> {
  const res = await fetch("/api/vault/note", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json()) as PatchVaultNoteResponse;
  if (res.status === 422 || data.policyBlocked) {
    return {
      ...data,
      ok: false,
      policyBlocked: true,
      violations: data.violations ?? [],
    };
  }
  if (!res.ok) {
    throw new Error(data.error ?? `保存 Vault 笔记失败 (${res.status})`);
  }
  return data;
}

export async function checkDraftRedlines(
  body: import("@cangting/shared").DraftReviewInput,
): Promise<CheckRedlinesResponse> {
  const res = await fetch("/api/vault/check-redlines", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error("审核失败");
  return DraftReviewSchema.parse(await res.json());
}

export async function prepareCopy(
  body: import("@cangting/shared").DraftReviewInput,
  credential: string,
) {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(body.projectId)}/drafts/${encodeURIComponent(body.draftId)}/prepare-copy`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, credential }),
      signal: AbortSignal.timeout(6000),
    },
  );
  if (!res.ok) throw new Error("复核失败");
  const { content } = await res.json();
  if (content !== body.content) throw new Error("稿件已变化");
  return content as string;
}

export async function searchVaultApi(
  params: {
    q: string;
    projectId?: string;
    category?: "all" | "notes" | "materials" | "people";
  },
  signal?: AbortSignal,
): Promise<{ query: string; hits: VaultSearchHit[] }> {
  const sp = new URLSearchParams();
  sp.set("q", params.q);
  if (params.projectId) sp.set("projectId", params.projectId);
  if (params.category) sp.set("category", params.category);

  const res = await fetch(`/api/vault/search?${sp.toString()}`, { signal });
  if (!res.ok) {
    throw new Error(`检索知识库失败 (${res.status})`);
  }
  return (await res.json()) as { query: string; hits: VaultSearchHit[] };
}

export async function fetchChatMessages(
  projectId: string,
  conversation = "default",
  signal?: AbortSignal,
) {
  const res = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/chat/messages?conversation=${conversation}`,
    {
      signal,
    },
  );
  if (!res.ok) {
    throw new Error(`加载对话记录失败 (${res.status})`);
  }
  return (await res.json()) as { messages: ChatMessage[] };
}

export async function fetchConversations(
  projectId?: string,
  signal?: AbortSignal,
): Promise<ConversationItem[]> {
  const sp = new URLSearchParams();
  if (projectId) sp.set("projectId", projectId);
  const qs = sp.toString();
  const res = await fetch(`/api/conversations${qs ? `?${qs}` : ""}`, { signal });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(data.error ?? `加载会话列表失败 (${res.status})`);
  }
  const data = (await res.json()) as { conversations: ConversationItem[] };
  return data.conversations;
}

export async function createConversationApi(
  input: Partial<CreateConversationInput>,
): Promise<ConversationItem> {
  const res = await fetch("/api/conversations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await res.json().catch(() => ({}))) as {
    conversation?: ConversationItem;
    error?: string;
  };
  if (!res.ok || !data.conversation) {
    throw new Error(data.error ?? `新建会话失败 (${res.status})`);
  }
  return data.conversation;
}

export async function fetchConversationMessages(
  conversationId: string,
  signal?: AbortSignal,
): Promise<{ conversation: ConversationItem; messages: ChatMessage[] }> {
  const res = await fetch(`/api/conversations/${encodeURIComponent(conversationId)}/messages`, {
    signal,
  });
  const data = (await res.json().catch(() => ({}))) as {
    conversation?: ConversationItem;
    messages?: ChatMessage[];
    error?: string;
  };
  if (!res.ok || !data.conversation) {
    throw new Error(data.error ?? `加载会话消息失败 (${res.status})`);
  }
  return {
    conversation: data.conversation,
    messages: data.messages ?? [],
  };
}

export async function streamConversationTurn(params: {
  conversationId: string;
  input: CreateConversationTurnInput;
  files?: File[];
  signal: AbortSignal;
  onEvent: (event: ChatStreamEvent) => void;
}): Promise<void> {
  const url = `/api/conversations/${encodeURIComponent(params.conversationId)}/turns`;
  const hasFiles = Boolean(params.files && params.files.length > 0);

  let response: Response;
  if (hasFiles && params.files) {
    const formData = new FormData();
    formData.append("message", params.input.message);
    formData.append("mode", params.input.mode ?? "ask");
    if (params.input.audience) formData.append("audience", params.input.audience);
    if (params.input.page) formData.append("page", JSON.stringify(params.input.page));
    if (params.input.scope) formData.append("scope", JSON.stringify(params.input.scope));
    if (params.input.supplementNote) {
      formData.append("supplementNote", params.input.supplementNote);
    }
    if (params.input.idempotencyKey) {
      formData.append("idempotencyKey", params.input.idempotencyKey);
    }
    if (params.input.llmOverride?.apiKey) {
      formData.append("llmOverride", JSON.stringify(params.input.llmOverride));
    }
    for (const file of params.files) {
      formData.append("files", file, file.name);
    }
    response = await fetch(url, {
      method: "POST",
      headers: { Accept: "text/event-stream" },
      body: formData,
      signal: params.signal,
    });
  } else {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...(params.input.idempotencyKey ? { "Idempotency-Key": params.input.idempotencyKey } : {}),
      },
      body: JSON.stringify(params.input),
      signal: params.signal,
    });
  }

  if (!response.ok) {
    const errPayload = (await response.json().catch(() => null)) as { error?: string } | null;
    if (errPayload?.error) {
      throw new Error(errPayload.error);
    }
    const text = await response.text().catch(() => "");
    throw new Error(`会话请求失败 (${response.status}): ${text}`);
  }
  await consumeSseStream<ChatStreamEvent>(response, params.onEvent);
}

export async function updateAttention(
  item: import("@cangting/shared").Attention,
  wakeAt: number | null,
) {
  const res = await apiClient.api.projects[":projectId"]["archive-jobs"][":taskId"].attention.$post(
    {
      param: { projectId: item.projectId, taskId: item.taskId },
      json: { key: item.key, base: item.base, wakeAt },
    },
  );
  if (!res.ok) throw new Error("更新失败");
}

export interface AskProjectAgentResponse {
  answer: string;
  modelName: string;
  durationMs: number;
  mode: "llm" | "local_vault";
  citations: ChatCitationItem[];
}

export async function askProjectAgentApi(
  projectId: string,
  body: {
    question: string;
    contextDocTitle?: string;
    contextDocExcerpt?: string;
    history?: Array<{ role: "user" | "assistant"; content: string }>;
    llmOverride?: LlmOverrideConfig;
  },
  signal?: AbortSignal,
): Promise<AskProjectAgentResponse> {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/ask`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = (await res.json().catch(() => null)) as
    | (AskProjectAgentResponse & { error?: string })
    | null;
  if (!res.ok || !data || typeof data.answer !== "string") {
    throw new Error(data?.error ?? `提问失败 (${res.status})`);
  }
  return data;
}

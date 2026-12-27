import type { AppType } from "@cangting/server/src/app";
import type {
  AgentTraceEvent,
  ChatStreamEvent,
  IsolatedDraftItem,
  PeopleGraphEdge,
  PeopleGraphProjectNode,
  PersonProfile,
  PersonRoleType,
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

export interface PersonDetailResponse {
  person: PersonProfile;
  note: VaultNoteDetail | null;
  relatedDrafts: IsolatedDraftItem[];
  recentRevisions: VaultRevisionItem[];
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
}

export interface CheckRedlinesResponse {
  passed: boolean;
  checkedRules: string[];
  violations: string[];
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
  projectId: string;
  message: string;
  mode?: "auto" | "chat" | "ingest";
  files?: File[];
  llmOverride?: LlmOverrideConfig;
  signal: AbortSignal;
  onEvent: (event: ChatStreamEvent) => void;
}): Promise<void> {
  const url = `/api/projects/${encodeURIComponent(params.projectId)}/chat/stream`;
  const hasFiles = Boolean(params.files && params.files.length > 0);
  const mode = params.mode ?? "auto";

  let response: Response;
  if (hasFiles && params.files) {
    const formData = new FormData();
    formData.append("message", params.message);
    formData.append("mode", mode);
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
      },
      body: JSON.stringify({
        message: params.message,
        mode,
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

export async function fetchPeopleGraph(filters?: {
  projectId?: string;
  roleType?: PersonRoleType | "";
  onlyUnread?: boolean;
  onlyAlert?: boolean;
  q?: string;
}): Promise<PeopleGraphResponse> {
  const params = new URLSearchParams();
  if (filters?.projectId) params.set("projectId", filters.projectId);
  if (filters?.roleType) params.set("roleType", filters.roleType);
  if (filters?.onlyUnread) params.set("onlyUnread", "true");
  if (filters?.onlyAlert) params.set("onlyAlert", "true");
  if (filters?.q?.trim()) params.set("q", filters.q.trim());

  const query = params.toString();
  const res = await fetch(`/api/people/graph${query ? `?${query}` : ""}`);
  if (!res.ok) {
    throw new Error(`加载人物组织网失败 (${res.status})`);
  }
  return (await res.json()) as PeopleGraphResponse;
}

export async function fetchPersonDetail(personId: string): Promise<PersonDetailResponse> {
  const res = await fetch(`/api/people/${encodeURIComponent(personId)}`);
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

export async function fetchProjectVaultOverview(projectId: string) {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/vault-overview`);
  if (!res.ok) {
    throw new Error(`加载项目 Vault 概览失败 (${res.status})`);
  }
  return (await res.json()) as {
    project: Record<string, unknown>;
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

export async function fetchVaultNote(notePath: string): Promise<VaultNoteDetail> {
  const res = await fetch(`/api/vault/note?path=${encodeURIComponent(notePath)}`);
  if (!res.ok) {
    throw new Error(`读取 Vault 笔记失败 (${res.status})`);
  }
  const data = (await res.json()) as { note: VaultNoteDetail };
  return data.note;
}

export async function patchVaultNote(body: {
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

export async function checkDraftRedlines(body: {
  projectId: string;
  audienceType: IsolatedDraftItem["audienceType"];
  recipient: string;
  title: string;
  content: string;
}): Promise<CheckRedlinesResponse> {
  const res = await fetch("/api/vault/check-redlines", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`红线校验失败 (${res.status})`);
  }
  return (await res.json()) as CheckRedlinesResponse;
}

export async function searchVaultApi(params: {
  q: string;
  projectId?: string;
  category?: "all" | "notes" | "materials" | "people";
}): Promise<{ query: string; hits: VaultSearchHit[] }> {
  const sp = new URLSearchParams();
  sp.set("q", params.q);
  if (params.projectId) sp.set("projectId", params.projectId);
  if (params.category) sp.set("category", params.category);

  const res = await fetch(`/api/vault/search?${sp.toString()}`);
  if (!res.ok) {
    throw new Error(`检索知识库失败 (${res.status})`);
  }
  return (await res.json()) as { query: string; hits: VaultSearchHit[] };
}

export async function fetchChatMessages(projectId: string) {
  const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/chat/messages`);
  if (!res.ok) {
    throw new Error(`加载对话记录失败 (${res.status})`);
  }
  return (await res.json()) as { messages: unknown[] };
}

export interface CreateProjectInput {
  name: string;
  code?: string;
  ownerOrg: string;
  channelOrg?: string;
  currentStage?: string;
  estimatedAmount?: string;
  sceneTag?: string;
}

export async function fetchProjectsList(): Promise<Array<Record<string, unknown>>> {
  const res = await apiClient.api.projects.$get();
  if (!res.ok) {
    throw new Error(`加载项目列表失败 (${res.status})`);
  }
  const data = (await res.json()) as { projects: Array<Record<string, unknown>> };
  return data.projects;
}

export async function createProjectApi(
  input: CreateProjectInput,
): Promise<Record<string, unknown>> {
  const res = await fetch("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await res.json()) as { project?: Record<string, unknown>; error?: string };
  if (!res.ok || !data.project) {
    throw new Error(data.error ?? `新建项目失败 (${res.status})`);
  }
  return data.project;
}

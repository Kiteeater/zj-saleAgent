import crypto from "node:crypto";
import type {
  AgentTraceEvent,
  AnchoredEvidenceLocation,
  ChatCitationItem,
  ChatMessage,
  ChatNoteChange,
  ChatPersonAlertChange,
  ChatStreamEvent,
  EvidenceQuote,
  SourceMaterialType,
} from "@cangting/shared";
import { type ToolDefinition, defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  type MaterialRow,
  type ProjectRow,
  chatMessages,
  peopleProfiles,
  sourceMaterials,
  structuredFacts,
} from "../db/schema.js";
import { submitArchiveJob } from "../vault/archive-jobs.js";
import { resolveStrictEvidenceQuote } from "../vault/impact-planner.js";
import {
  type StructuredVaultPatch,
  applyVaultPatch,
  flagPeopleUnreadFromMaterials,
  getVaultNote,
  getVaultTree,
  searchVault,
} from "../vault/vault-manager.js";
import type { DraftHarnessAnswerInput } from "./answer-verifier.js";
import {
  getOrCreateProjectDefaultConversation,
  runScopedConversationTurn,
} from "./conversation-service.js";
import { resolveOperatorContext } from "./harness-flags.js";
import type { RuntimeLlmSettings } from "./harness-runner.js";

function toLosslessJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

export function looksLikeRawMaterialPaste(text: string): boolean {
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

export interface ChatTestResponderResult {
  content: string;
  citations?: Array<EvidenceQuote & { factId?: string }>;
  traceEvents?: AgentTraceEvent[];
}

export type VaultChatResponderFn = (input: {
  project: ProjectRow;
  message: string;
  materials: MaterialRow[];
  facts: Array<typeof structuredFacts.$inferSelect>;
  verifyCitation: (
    quote: EvidenceQuote,
  ) => { ok: true; anchor: AnchoredEvidenceLocation } | { ok: false; error: string };
}) => Promise<ChatTestResponderResult>;

let testChatResponderOverride: VaultChatResponderFn | null = null;

export function setVaultChatResponderForTest(fn: VaultChatResponderFn | null): void {
  testChatResponderOverride = fn;
}

function getLinkedPersonIdsForProject(projectId: string, projectCode: string): Set<string> {
  return new Set(
    db
      .select()
      .from(peopleProfiles)
      .all()
      .filter((p) =>
        p.linkedProjects.some((lp) => lp.projectId === projectId || lp.projectCode === projectCode),
      )
      .map((p) => p.id),
  );
}

function anchorToCitation(anchor: AnchoredEvidenceLocation, factId?: string): ChatCitationItem {
  return {
    ...(factId ? { factId } : {}),
    materialId: anchor.materialId,
    materialTitle: anchor.materialTitle,
    quote: anchor.quote,
    speaker: anchor.speaker,
    timestamp: anchor.timestamp,
    startOffset: anchor.startOffset,
    endOffset: anchor.endOffset,
    lineStart: anchor.lineStart,
    paragraphIndex: anchor.paragraphIndex ?? null,
    sheetName: anchor.sheetName ?? null,
    cellRef: anchor.cellRef ?? null,
  };
}

export function createVaultChatTools(params: {
  project: ProjectRow;
  readonlyOnly?: boolean;
  onTrace: (event: AgentTraceEvent) => void;
  onNoteChange: (change: ChatNoteChange) => void;
  onPeopleChange: (people: ChatPersonAlertChange[]) => void;
  onCitation?: (citation: ChatCitationItem) => void;
}): ToolDefinition[] {
  const { project, onTrace, onNoteChange, onPeopleChange, onCitation } = params;
  const readonlyOnly = params.readonlyOnly ?? true;
  const linkedPersonIds = getLinkedPersonIdsForProject(project.id, project.code);

  const vaultListTool = defineTool({
    name: "vault_list",
    description: "列出当前项目的 Vault Markdown 文件树、原始材料清单与人物未读/红线状态。",
    parameters: {},
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_list",
        summary: "浏览 Vault 文件目录、原始材料与人物状态",
        timestamp: Date.now(),
      });

      const notes = getVaultTree(project.id);
      const materials = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, project.id))
        .orderBy(asc(sourceMaterials.sortOrder))
        .all()
        .map((m) => ({
          materialId: m.id,
          type: m.type,
          title: m.title,
          sourceAuthor: m.sourceAuthor,
          recordedAt: m.recordedAt,
          charCount: m.content.length,
          isUserAdded: m.isUserAdded,
        }));
      const people = db
        .select()
        .from(peopleProfiles)
        .all()
        .filter((p) => linkedPersonIds.has(p.id))
        .map((p) => ({
          id: p.id,
          name: p.name,
          roleType: p.roleType,
          hasUnreadUpdate: p.hasUnreadUpdate,
          hasRedlineAlert: p.hasRedlineAlert,
          unreadSummary: p.unreadSummary,
          notePath: p.notePath,
        }));

      onTrace({
        type: "tool_result",
        toolName: "vault_list",
        summary: `发现 ${notes.length} 篇 Vault 笔记、${materials.length} 份原始材料、${people.length} 位人物`,
        timestamp: Date.now(),
      });

      return toLosslessJson({ notes, materials, people });
    },
  });

  const vaultSearchTool = defineTool({
    name: "vault_search",
    description:
      "在 Vault 笔记、原始材料和人物档案中按关键词检索（内置 ASR/术语别名扩展，如栏屋山↔拦污栅）。",
    parameters: {
      query: { type: "string", required: true, description: "搜索关键词" },
      category: {
        type: "string",
        enum: ["all", "notes", "materials", "people"],
        description: "限定搜索范围，默认 all",
      },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_search",
        summary: `检索知识库：「${args.query}」`,
        timestamp: Date.now(),
      });

      const hits = searchVault({
        query: args.query,
        projectId: project.id,
        category: args.category ?? "all",
      });

      onTrace({
        type: "tool_result",
        toolName: "vault_search",
        summary: `命中 ${hits.length} 条相关片段`,
        timestamp: Date.now(),
      });

      return toLosslessJson({ query: args.query, hits });
    },
  });

  const vaultQueryFactsTool = defineTool({
    name: "vault_query_facts",
    description: "只读查询当前项目已入库的结构化事实（支持按状态、关键词筛选与查看替代链）。",
    parameters: {
      keyword: { type: "string", description: "可选过滤关键词" },
      status: {
        type: "string",
        enum: ["verified", "inferred", "pending", "disputed"],
        description: "可选事实状态筛选",
      },
      includeSuperseded: { type: "boolean", description: "是否包含已被新事实替代的历史条目" },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_query_facts",
        summary: `只读查询项目事实${args.keyword ? `：「${args.keyword}」` : ""}`,
        timestamp: Date.now(),
      });
      const kw = args.keyword?.trim().toLowerCase() ?? "";
      const rows = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.projectId, project.id))
        .orderBy(desc(structuredFacts.createdAt))
        .all()
        .filter((f) => {
          if (!args.includeSuperseded && f.supersededByFactId) return false;
          if (args.status && f.status !== args.status) return false;
          if (kw) {
            const hay =
              `${f.subject} ${f.predicate} ${f.value} ${f.title} ${f.statement}`.toLowerCase();
            if (!hay.includes(kw)) return false;
          }
          return true;
        });

      onTrace({
        type: "tool_result",
        toolName: "vault_query_facts",
        summary: `返回 ${rows.length} 条结构化事实`,
        timestamp: Date.now(),
      });
      return toLosslessJson({
        facts: rows.map((f) => ({
          id: f.id,
          subject: f.subject,
          predicate: f.predicate,
          value: f.value,
          status: f.status,
          title: f.title,
          statement: f.statement,
          validFrom: f.validFrom,
          validUntil: f.validUntil,
          supersedesFactId: f.supersedesFactId,
          supersededByFactId: f.supersededByFactId,
          sources: f.sourcesJson,
          anchors: f.evidenceJson,
        })),
      });
    },
  });

  const vaultCiteEvidenceTool = defineTool({
    name: "vault_cite_evidence",
    description:
      "校验并登记一条只读证据引用（逐字校验原件归属、偏移、段落或表格单元格坐标），仅通过校验的引用会被展示。",
    parameters: {
      materialId: { type: "string", required: true, description: "当前项目内的材料 ID" },
      materialTitle: { type: "string", description: "材料标题" },
      quote: { type: "string", required: true, description: "逐字连续原句" },
      factId: { type: "string", description: "可选关联事实 ID" },
      speaker: { type: "string", description: "可选发言人" },
      timestamp: { type: "string", description: "可选原文时间戳" },
      paragraphIndex: { type: "number", description: "可选段落编号" },
      sheetName: { type: "string", description: "可选工作表名称" },
      cellRef: { type: "string", description: "可选单元格坐标，如 B2" },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_cite_evidence",
        summary: `核验引用：${args.materialId}`,
        timestamp: Date.now(),
      });
      const materials = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, project.id))
        .all();
      const materialMap = new Map(materials.map((m) => [m.id, m]));
      const mat = materialMap.get(args.materialId);
      const checked = resolveStrictEvidenceQuote(
        {
          materialId: args.materialId,
          materialTitle: args.materialTitle || mat?.title || args.materialId,
          quote: args.quote,
          speaker: args.speaker,
          timestamp: args.timestamp,
          paragraphIndex: args.paragraphIndex,
          sheetName: args.sheetName,
          cellRef: args.cellRef,
        },
        materialMap,
        project.id,
      );
      if (!checked.ok) {
        onTrace({
          type: "tool_result",
          toolName: "vault_cite_evidence",
          summary: `引用校验未通过：${checked.error}`,
          timestamp: Date.now(),
        });
        return toLosslessJson({ ok: false, error: checked.error });
      }
      const citation = anchorToCitation(checked.anchor, args.factId);
      onCitation?.(citation);
      onTrace({
        type: "tool_result",
        toolName: "vault_cite_evidence",
        summary: `已登记校验引用 ${citation.materialId}#L${citation.lineStart ?? 1}`,
        timestamp: Date.now(),
      });
      return toLosslessJson({ ok: true, citation });
    },
  });

  const vaultReadTool = defineTool({
    name: "vault_read",
    description:
      "读取当前项目 Vault Markdown 笔记（传 path）或原始材料（传 materialId）的完整正文。",
    parameters: {
      pathOrMaterialId: {
        type: "string",
        required: true,
        description:
          "笔记路径（如 projects/CT-26114-yanhu/02-项目进展与快照.md）或材料 ID（如 mat-c-transcript）",
      },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_read",
        summary: `读取内容：${args.pathOrMaterialId}`,
        timestamp: Date.now(),
      });

      const mat = db
        .select()
        .from(sourceMaterials)
        .where(
          and(
            eq(sourceMaterials.id, args.pathOrMaterialId),
            eq(sourceMaterials.projectId, project.id),
          ),
        )
        .get();
      if (mat) {
        onTrace({
          type: "tool_result",
          toolName: "vault_read",
          summary: `已读取原始材料「${mat.title}」（${mat.content.length}字）`,
          timestamp: Date.now(),
        });
        return toLosslessJson({
          kind: "material",
          materialId: mat.id,
          title: mat.title,
          sourceAuthor: mat.sourceAuthor,
          recordedAt: mat.recordedAt,
          content: mat.content,
        });
      }

      const otherMat = db
        .select({ id: sourceMaterials.id })
        .from(sourceMaterials)
        .where(eq(sourceMaterials.id, args.pathOrMaterialId))
        .get();
      if (otherMat) {
        return toLosslessJson({
          ok: false,
          error: `禁止跨项目读取材料：${args.pathOrMaterialId}`,
        });
      }

      try {
        const note = getVaultNote(args.pathOrMaterialId);
        if (note) {
          const allowed =
            (note.category === "rules" && note.projectId === null) ||
            (note.category === "projects" && note.projectId === project.id) ||
            (note.category === "people" &&
              Boolean(note.personId && linkedPersonIds.has(note.personId)));
          if (!allowed) {
            return toLosslessJson({
              ok: false,
              error: `禁止跨项目读取笔记：${args.pathOrMaterialId}`,
            });
          }
          onTrace({
            type: "tool_result",
            toolName: "vault_read",
            summary: `已读取 Vault 笔记「${note.path}」（v${note.version}）`,
            timestamp: Date.now(),
          });
          return toLosslessJson({ kind: "note", ...note });
        }
      } catch {}

      return toLosslessJson({
        ok: false,
        error: `未找到路径或材料 ID：${args.pathOrMaterialId}`,
      });
    },
  });

  const baseTools = [
    vaultListTool,
    vaultSearchTool,
    vaultQueryFactsTool,
    vaultCiteEvidenceTool,
    vaultReadTool,
  ];
  if (readonlyOnly) {
    return baseTools;
  }

  const vaultPatchNoteTool = defineTool({
    name: "vault_patch_note",
    description: "精准修订 Vault Markdown 笔记或结构化知识库。",
    parameters: {
      notePath: { type: "string", required: true, description: "目标 Vault 笔记路径" },
      operation: {
        type: "string",
        enum: ["replace_text", "append_section"],
        description: "修改方式",
      },
      oldText: { type: "string", description: "原文本" },
      newText: { type: "string", description: "新文本" },
      structuredPatch: { type: "json", description: "可选结构化补丁" },
      reason: { type: "string", required: true, description: "修订原因" },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      const structured =
        args.structuredPatch &&
        typeof args.structuredPatch === "object" &&
        !Array.isArray(args.structuredPatch)
          ? (args.structuredPatch as unknown as StructuredVaultPatch)
          : undefined;

      const res = applyVaultPatch({
        projectId: project.id,
        notePath: args.notePath,
        operation: args.operation,
        oldText: args.oldText,
        newText: args.newText,
        structuredPatch: structured,
        source: "agent_patch",
        reason: args.reason,
      });

      if (res.policyBlocked) {
        return toLosslessJson({
          ok: false,
          policyBlocked: true,
          violations: res.violations,
        });
      }
      if (!res.ok) {
        return toLosslessJson({ ok: false, error: res.error ?? "修订失败" });
      }
      onNoteChange({
        notePath: res.note?.path ?? args.notePath,
        action: "patched",
        summary: args.reason,
      });
      if (res.affectedPeople.length > 0) {
        onPeopleChange(res.affectedPeople);
      }
      return toLosslessJson({
        ok: true,
        notePath: res.note?.path ?? args.notePath,
        version: res.note?.version ?? null,
        revisionId: res.revision?.id ?? null,
      });
    },
  });

  const vaultRecordMaterialNoteTool = defineTool({
    name: "vault_record_material_note",
    description: "记录口头补充材料。",
    parameters: {
      title: { type: "string", required: true, description: "标题" },
      sourceAuthor: { type: "string", required: true, description: "来源人" },
      type: {
        type: "string",
        enum: ["wechat_chat", "field_note", "transcript", "table_data", "other"],
        description: "材料类型",
      },
      content: { type: "string", required: true, description: "正文" },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      const existingCount = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, project.id))
        .all().length;
      const now = Date.now();
      const row: MaterialRow = {
        id: `mat-chat-${crypto.randomUUID().slice(0, 8)}`,
        projectId: project.id,
        type: (args.type ?? "field_note") as SourceMaterialType,
        title: args.title,
        sourceAuthor: args.sourceAuthor,
        recordedAt: new Date(now).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }),
        content: args.content,
        isUserAdded: true,
        sortOrder: existingCount + 1,
        updatedAt: now,
      };
      db.insert(sourceMaterials).values(row).run();
      const alerted = flagPeopleUnreadFromMaterials(project.id, [row]);
      if (alerted.length > 0) {
        onPeopleChange(alerted);
      }
      return toLosslessJson({ ok: true, materialId: row.id, affectedPeople: alerted });
    },
  });

  return [...baseTools, vaultPatchNoteTool, vaultRecordMaterialNoteTool];
}

export async function runVaultChatTurn(params: {
  project: ProjectRow;
  operatorHeader?: string | null;
  conversationId?: string | null;
  message: string;
  mode?: "auto" | "chat" | "ingest";
  readonlyOnly?: boolean;
  uploads?: Array<{ fileName: string; buffer: Buffer }>;
  llmOverride?: Partial<RuntimeLlmSettings>;
  signal?: AbortSignal;
  onEvent: (event: ChatStreamEvent) => void | Promise<void>;
}): Promise<{ userMessage: ChatMessage; assistantMessage: ChatMessage }> {
  const { project, onEvent } = params;
  const uploads = params.uploads ?? [];
  const trimmedMsg = params.message.trim();
  const requestedMode = params.mode ?? "auto";
  const shouldIngest =
    requestedMode === "ingest" ||
    uploads.length > 0 ||
    (requestedMode === "auto" && looksLikeRawMaterialPaste(trimmedMsg));

  if (shouldIngest) {
    const submitted = submitArchiveJob({
      projectId: project.id,
      message: trimmedMsg,
      uploads,
      llmOverride: params.llmOverride,
    });
    const now = Date.now();
    await onEvent({
      type: "archive_job",
      taskId: submitted.taskId,
      seq: 1,
      status: submitted.job.status,
      eventType: "queued",
      materialId: submitted.materialId,
      message: submitted.job.stageDetail,
      deduplicated: submitted.deduplicated,
      timestamp: now,
    });
    const userMessage: ChatMessage =
      submitted.userMessage ??
      ({
        id: submitted.job.userMessageId,
        projectId: project.id,
        role: "user",
        mode: "ingest",
        content: trimmedMsg,
        attachments: [],
        traceEvents: [],
        updatedNotes: [],
        affectedPeople: [],
        citations: [],
        runId: submitted.taskId,
        createdAt: now,
      } satisfies ChatMessage);
    const assistantMessage: ChatMessage = {
      id: `msg-a-${crypto.randomUUID().slice(0, 8)}`,
      projectId: project.id,
      role: "assistant",
      mode: "ingest",
      content: `材料已提交后台归档任务（${submitted.taskId}），将按项核实并增量发布。`,
      attachments: [],
      traceEvents: [],
      updatedNotes: [],
      affectedPeople: [],
      citations: [],
      runId: submitted.taskId,
      createdAt: now,
    };
    db.insert(chatMessages)
      .values({
        id: assistantMessage.id,
        projectId: assistantMessage.projectId,
        role: assistantMessage.role,
        mode: assistantMessage.mode,
        content: assistantMessage.content,
        attachments: [],
        traceEvents: [],
        updatedNotes: [],
        affectedPeople: [],
        citationsJson: [],
        runId: submitted.taskId,
        createdAt: now,
      })
      .run();
    await onEvent({
      type: "done",
      userMessage,
      assistantMessage,
      timestamp: now,
    });
    return { userMessage, assistantMessage };
  }

  const opRes = resolveOperatorContext(params.operatorHeader ?? "local-operator");
  if (!opRes.ok) {
    throw new Error(opRes.error);
  }
  const conv = params.conversationId
    ? { id: params.conversationId }
    : getOrCreateProjectDefaultConversation({
        operator: opRes.context,
        project,
      });

  const activeOverride = testChatResponderOverride;
  const legacyResponderAdapter = activeOverride
    ? async (): Promise<DraftHarnessAnswerInput> => {
        const projectMaterials = db
          .select()
          .from(sourceMaterials)
          .where(eq(sourceMaterials.projectId, project.id))
          .all();
        const materialMap = new Map(projectMaterials.map((m) => [m.id, m]));
        const projectFacts = db
          .select()
          .from(structuredFacts)
          .where(eq(structuredFacts.projectId, project.id))
          .all();
        const reply = await activeOverride({
          project,
          message: trimmedMsg,
          materials: projectMaterials,
          facts: projectFacts,
          verifyCitation: (q) => resolveStrictEvidenceQuote(q, materialMap, project.id),
        });
        const draftEvidences = (reply.citations ?? []).map((c, idx) => ({
          id: `legacy_ev_${idx + 1}`,
          materialId: c.materialId,
          quote: c.quote,
          speaker: c.speaker ?? null,
          occurredAt: c.timestamp ?? null,
          startOffset: c.startOffset,
          endOffset: c.endOffset,
          occurrenceIndex: c.occurrenceIndex,
          paragraphIndex: c.paragraphIndex,
          sheetName: c.sheetName,
          cellRef: c.cellRef,
        }));
        return {
          evidences: draftEvidences,
          claims: [
            {
              id: "legacy_claim_1",
              kind: draftEvidences.length > 0 ? "fact" : "suggestion",
              projectId: project.id,
              evidenceIds: draftEvidences.map((e) => e.id),
              text: reply.content,
            },
          ],
          parts: [
            {
              type: "markdown",
              text: reply.content,
              claimIds: ["legacy_claim_1"],
              ...(draftEvidences.length === 0 ? { isSuggestion: true } : {}),
            },
          ],
          includePendingConfirmations: false,
        };
      }
    : undefined;

  const turnRes = await runScopedConversationTurn({
    operator: opRes.context,
    conversationId: conv.id,
    input: {
      message: trimmedMsg,
      mode: "ask",
      audience: "internal",
      page: { projectId: project.id },
      scope: {
        kind: "project",
        ids: [project.id],
        projectId: project.id,
      },
      llmOverride: params.llmOverride,
    },
    legacyCompatMode: true,
    legacyResponderAdapter,
    signal: params.signal,
    onEvent,
  });

  if (!turnRes.ok) {
    throw new Error(turnRes.error);
  }
  return {
    userMessage: turnRes.userMessage,
    assistantMessage: turnRes.assistantMessage,
  };
}

import crypto from "node:crypto";
import type {
  AgentTraceEvent,
  ChatAttachmentItem,
  ChatMessage,
  ChatNoteChange,
  ChatPersonAlertChange,
  ChatStreamEvent,
  ParsedFileResult,
  SourceMaterialType,
} from "@cangting/shared";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { type ToolDefinition, defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { asc, desc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  type MaterialRow,
  type ProjectRow,
  agentRuns,
  chatMessages,
  peopleProfiles,
  sourceMaterials,
  vaultNotes,
} from "../db/schema.js";
import { persistVaultCards } from "../db/seed.js";
import { parseRawTextImport, parseUploadedFileBuffer } from "../vault/file-parser.js";
import {
  type StructuredVaultPatch,
  applyVaultPatch,
  flagPeopleUnreadFromMaterials,
  getLatestCompletedVault,
  getVaultNote,
  getVaultTree,
  searchVault,
  syncObsidianVaultFromRun,
} from "../vault/vault-manager.js";
import { computeVaultDiff } from "./diff-engine.js";
import {
  type RuntimeLlmSettings,
  bootHarnessContext,
  resolveLlmSettings,
  runKnowledgeVaultAgent,
} from "./harness-runner.js";

function toLosslessJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value)) as JsonValue;
}

const CHAT_SYSTEM_PERSONA = `你是「沧汀水下科技」知识库里的嵌入式 AI 销售助手，服务一线销售林可。
当前项目的所有信息已整理为类 Obsidian 的 Markdown Vault（含 \`_rules/\` 产品手册、\`people/\` 人物档案、\`projects/<编号>/\` 四份项目核心笔记）以及原始对话材料（\`source_materials\`）。

你可以调用以下受控业务工具（无 shell 沙箱）：
- \`vault_list\`：查看 Vault 目录结构、所有原始材料摘要以及各人物当前的未读蓝点/红线警告状态；
- \`vault_search\`：按关键词或术语别名（支持 ASR 词扩展，如栏屋山↔拦污栅）检索笔记、原始材料与人物；
- \`vault_read\`：读取某篇 Markdown 笔记全文或某份原始材料全文；
- \`vault_patch_note\`：当用户指出某处录入错误或要求更新草稿/缺失参数/人物信息时，精准修订 Vault 文件（内置确定性口径红线 Verifier：若试图违背红线写入，将被拦截并要求你改正或如实向用户说明原因）；
- \`vault_record_material_note\`：当用户在对话里随口补充了新的现场情报（但没上传文件）时，先把它作为证据记录写入原始材料池，再按需更新对应笔记。

工作守则：
1. 回答进度或事实时先查 \`vault_search\` / \`vault_read\`，引用明确文件名与原话，严禁编造；
2. 修改文件前必须先 \`vault_read\` 确认最新原文，再调用 \`vault_patch_note\`（优先使用 \`structuredPatch\` 保持知识卡片与 Markdown 双向一致）；
3. 若红线 Verifier 拦截了用户的要求（例如往给邱主任的草稿里加 16 万或保证清干净），必须坦诚向用户说明触发了哪条红线、为什么不能直接写入，并给出合规替代写法；
4. 回复简洁、清晰、直接，像搭档一样给出可执行结论。`;

function looksLikeRawMaterialPaste(text: string): boolean {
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

export function createVaultChatTools(params: {
  project: ProjectRow;
  onTrace: (event: AgentTraceEvent) => void;
  onNoteChange: (change: ChatNoteChange) => void;
  onPeopleChange: (people: ChatPersonAlertChange[]) => void;
}): ToolDefinition[] {
  const { project, onTrace, onNoteChange, onPeopleChange } = params;

  const vaultListTool = defineTool({
    name: "vault_list",
    description: "列出当前知识库的 Vault Markdown 文件树、原始材料清单与人物未读/红线状态。",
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

  const vaultReadTool = defineTool({
    name: "vault_read",
    description: "读取指定 Vault Markdown 笔记（传 path）或原始材料（传 materialId）的完整正文。",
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
        .where(eq(sourceMaterials.id, args.pathOrMaterialId))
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

      try {
        const note = getVaultNote(args.pathOrMaterialId);
        if (note) {
          onTrace({
            type: "tool_result",
            toolName: "vault_read",
            summary: `已读取 Vault 笔记「${note.path}」（v${note.version}）`,
            timestamp: Date.now(),
          });
          return toLosslessJson({ kind: "note", ...note });
        }
      } catch {
        // fall through to not found response
      }

      return toLosslessJson({
        ok: false,
        error: `未找到路径或材料 ID：${args.pathOrMaterialId}`,
      });
    },
  });

  const vaultPatchNoteTool = defineTool({
    name: "vault_patch_note",
    description:
      "精准修订 Vault Markdown 笔记或结构化知识库（自动运行红线 Verifier 门禁并写入修订历史）。",
    parameters: {
      notePath: {
        type: "string",
        required: true,
        description: "目标 Vault 笔记路径，如 projects/CT-26114-yanhu/02-项目进展与快照.md",
      },
      operation: {
        type: "string",
        enum: ["replace_text", "append_section"],
        description: "纯文本修改方式，默认为 replace_text",
      },
      oldText: { type: "string", description: "replace_text 时要替换的原文片段（必须精确匹配）" },
      newText: { type: "string", description: "新文本内容" },
      structuredPatch: {
        type: "json",
        description:
          "可选的结构化纠错对象：{ updateDraft?: { draftIdOrRecipient, newContent, newTitle? }, resolveMissingParam?: string, upsertMissingParam?: { paramName, whyCritical, askWhom, blockingStep }, updateProjectStage?: string, updateBudgetStatus?: string, updatePerson?: { nameOrSlug, stance?, addConcern?, addRedline? } }",
      },
      reason: { type: "string", required: true, description: "简明说明本次修订原因" },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_patch_note",
        summary: `修订 Vault：${args.notePath}（${args.reason}）`,
        timestamp: Date.now(),
      });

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
        onTrace({
          type: "policy_check",
          draftId: args.notePath,
          recipient: "口径红线拦截",
          passed: false,
          violations: res.violations,
          autoRevised: false,
          timestamp: Date.now(),
        });
        onTrace({
          type: "tool_result",
          toolName: "vault_patch_note",
          summary: `红线自检拦截 ${res.violations.length} 处违规，已拒绝写入`,
          timestamp: Date.now(),
        });
        return toLosslessJson({
          ok: false,
          policyBlocked: true,
          violations: res.violations,
          instruction: "请消除违规内容后重试，或向用户说明触碰了哪条红线。",
        });
      }

      if (!res.ok) {
        onTrace({
          type: "tool_result",
          toolName: "vault_patch_note",
          summary: `修订失败：${res.error ?? "未知错误"}`,
          timestamp: Date.now(),
        });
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

      onTrace({
        type: "tool_result",
        toolName: "vault_patch_note",
        summary: `已更新「${res.note?.path ?? args.notePath}」（v${res.note?.version ?? 1}）并记录版本历史`,
        timestamp: Date.now(),
      });

      return toLosslessJson({
        ok: true,
        notePath: res.note?.path ?? args.notePath,
        version: res.note?.version ?? null,
        revisionId: res.revision?.id ?? null,
        affectedPeople: res.affectedPeople,
      });
    },
  });

  const vaultRecordMaterialNoteTool = defineTool({
    name: "vault_record_material_note",
    description:
      "当用户在聊天中口头补充了新的现场线索（未上传文件）时，将其写入原始材料证据池，并自动点亮提及人物的未读蓝点。",
    parameters: {
      title: { type: "string", required: true, description: "简明标题" },
      sourceAuthor: { type: "string", required: true, description: "来源人/渠道" },
      type: {
        type: "string",
        enum: ["wechat_chat", "field_note", "transcript", "table_data", "other"],
        description: "材料类型",
      },
      content: { type: "string", required: true, description: "记录的原文或事实内容" },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_record_material_note",
        summary: `记入新线索到证据池：「${args.title}」`,
        timestamp: Date.now(),
      });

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

      onTrace({
        type: "tool_result",
        toolName: "vault_record_material_note",
        summary: `已保存证据 ${row.id}，点亮 ${alerted.length} 位关联人物蓝点`,
        timestamp: Date.now(),
      });

      return toLosslessJson({
        ok: true,
        materialId: row.id,
        affectedPeople: alerted,
      });
    },
  });

  return [
    vaultListTool,
    vaultSearchTool,
    vaultReadTool,
    vaultPatchNoteTool,
    vaultRecordMaterialNoteTool,
  ];
}

export async function runVaultChatTurn(params: {
  project: ProjectRow;
  message: string;
  mode?: "auto" | "chat" | "ingest";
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

  const traceEvents: AgentTraceEvent[] = [];
  const updatedNotes: ChatNoteChange[] = [];
  const affectedPeopleMap = new Map<string, ChatPersonAlertChange>();

  const emitTrace = async (ev: AgentTraceEvent) => {
    traceEvents.push(ev);
    await onEvent({ type: "trace", event: ev });
  };

  // --- Mode 1: Ingest Mode (File uploads or pasted raw session material) ---
  if (shouldIngest) {
    const parsedItems: ParsedFileResult[] = [];
    const createdMaterials: MaterialRow[] = [];
    const attachments: ChatAttachmentItem[] = [];
    const existingCount = db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, project.id))
      .all().length;

    let nextOrder = existingCount + 1;

    await emitTrace({
      type: "stage",
      stage: "parse_upload",
      title: "解析导入材料并自动识别元数据",
      status: "running",
      detail: `待处理 ${uploads.length > 0 ? `${uploads.length} 个文件` : "粘贴文本"}`,
      timestamp: Date.now(),
    });

    for (const file of uploads) {
      const parsed = await parseUploadedFileBuffer({
        fileName: file.fileName,
        buffer: file.buffer,
      });
      parsedItems.push(parsed);
      const now = Date.now();
      const row: MaterialRow = {
        id: `mat-file-${crypto.randomUUID().slice(0, 8)}`,
        projectId: project.id,
        type: parsed.inferredType,
        title: parsed.inferredTitle,
        sourceAuthor: parsed.inferredAuthor,
        recordedAt: parsed.inferredRecordedAt,
        content: parsed.content,
        isUserAdded: true,
        sortOrder: nextOrder++,
        updatedAt: now,
      };
      db.insert(sourceMaterials).values(row).run();
      createdMaterials.push(row);
      attachments.push({
        materialId: row.id,
        fileName: parsed.fileName,
        fileType: parsed.inferredType,
        charCount: parsed.charCount,
      });
    }

    if (uploads.length === 0 && trimmedMsg.length > 0) {
      const parsed = parseRawTextImport({ rawText: trimmedMsg });
      parsedItems.push(parsed);
      const now = Date.now();
      const row: MaterialRow = {
        id: `mat-paste-${crypto.randomUUID().slice(0, 8)}`,
        projectId: project.id,
        type: parsed.inferredType,
        title: parsed.inferredTitle,
        sourceAuthor: parsed.inferredAuthor,
        recordedAt: parsed.inferredRecordedAt,
        content: parsed.content,
        isUserAdded: true,
        sortOrder: nextOrder++,
        updatedAt: now,
      };
      db.insert(sourceMaterials).values(row).run();
      createdMaterials.push(row);
      attachments.push({
        materialId: row.id,
        fileName: parsed.fileName,
        fileType: parsed.inferredType,
        charCount: parsed.charCount,
      });
    }

    await emitTrace({
      type: "stage",
      stage: "parse_upload",
      title: "材料解析与入库完成",
      status: "done",
      detail: createdMaterials
        .map((m) => `「${m.title}」(${m.type} · ${m.content.length}字)`)
        .join("、"),
      timestamp: Date.now(),
    });

    const userMsg: ChatMessage = {
      id: `msg-u-${crypto.randomUUID().slice(0, 8)}`,
      projectId: project.id,
      role: "user",
      mode: "ingest",
      content:
        trimmedMsg ||
        `导入 ${createdMaterials.length} 份材料：${createdMaterials.map((m) => m.title).join("、")}`,
      attachments,
      traceEvents: [],
      updatedNotes: [],
      affectedPeople: [],
      runId: null,
      createdAt: Date.now(),
    };
    db.insert(chatMessages).values(userMsg).run();

    // Always mark detected people unread right away so blue dots light up even if LLM is skipped/offline
    const immediateAlerted = flagPeopleUnreadFromMaterials(project.id, createdMaterials);
    for (const ap of immediateAlerted) {
      affectedPeopleMap.set(ap.personId, ap);
    }

    const llmSettings = resolveLlmSettings(params.llmOverride);
    let runId: string | null = null;
    let assistantText = "";

    if (llmSettings.apiKey) {
      const allMaterials = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, project.id))
        .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
        .all();
      const previousVault = getLatestCompletedVault(project.id);
      const triggerReason = `导入新材料（${createdMaterials.map((m) => m.title).join("、")}）触发自动整理`;

      const result = await runKnowledgeVaultAgent({
        project,
        materials: allMaterials,
        triggerReason,
        llmOverride: params.llmOverride,
        signal: params.signal,
        onTrace: (ev) => {
          void emitTrace(ev);
        },
      });

      const { diffSummary, changeMap } = computeVaultDiff(previousVault, result.vault);
      runId = `run-${crypto.randomUUID().slice(0, 10)}`;
      const now = Date.now();
      db.insert(agentRuns)
        .values({
          id: runId,
          projectId: project.id,
          status: "completed",
          triggerReason,
          modelName: result.modelName,
          traceEvents: result.traceEvents,
          diffSummary,
          vaultSnapshot: result.vault,
          policyViolationsIntercepted: result.policyViolationsIntercepted,
          durationMs: result.durationMs,
          createdAt: now,
        })
        .run();

      persistVaultCards({
        projectId: project.id,
        runId,
        vault: result.vault,
        changeMap,
      });

      const syncRes = syncObsidianVaultFromRun({
        project,
        materials: allMaterials,
        vault: result.vault,
        previousVault,
        newlyIngestedMaterials: createdMaterials,
        source: "agent_ingest",
        resetVault: false,
      });
      updatedNotes.push(...syncRes.updatedNotes);
      for (const ap of syncRes.affectedPeople) {
        affectedPeopleMap.set(ap.personId, ap);
      }

      const diffLines = diffSummary
        .filter((d) => d.changeType !== "unchanged")
        .map((d) => `- **${d.cardTitle}**（\`${d.changeType}\`）：${d.summary}`);
      const peopleLines = [...affectedPeopleMap.values()].map(
        (p) => `- 🔵 [[${p.name}]]：${p.summary}`,
      );
      assistantText = [
        `已完成新材料入库并自动重跑 DeepSeek Harness 整理（耗时 ${(result.durationMs / 1000).toFixed(1)}s）：`,
        "",
        `**新增证据源**：${createdMaterials.map((m) => `\`${m.title}\``).join("、")}`,
        "",
        diffLines.length > 0
          ? `**知识库变更摘要**\n${diffLines.join("\n")}`
          : "**知识库变更摘要**：结构与原快照一致",
        "",
        peopleLines.length > 0 ? `**已点亮新信息提醒的人物**\n${peopleLines.join("\n")}` : "",
        "",
        result.assistantSummary,
      ]
        .filter(Boolean)
        .join("\n");
    } else {
      const hintLines = parsedItems.map(
        (p) =>
          `- **${p.inferredTitle}**（类型：\`${p.inferredType}\`，字数：${p.charCount}，识别人物：${p.detectedPeople.join("、") || "暂无"}${p.crossProjectHints.length > 0 ? `，⚠️ 疑似跨项目：${p.crossProjectHints.join("、")}` : ""}）`,
      );
      const peopleLines = [...affectedPeopleMap.values()].map(
        (p) => `- 🔵 [[${p.name}]]：${p.summary}`,
      );
      assistantText = [
        "已完成文件解析并写入原始证据池，已为相关人物点亮新信息小蓝点：",
        "",
        hintLines.join("\n"),
        peopleLines.length > 0 ? `\n**已标记未读提醒的人物**\n${peopleLines.join("\n")}` : "",
        "",
        "> 提示：当前未检测到 `LLM_API_KEY`，暂未触发后台 DeepSeek Harness 全量重整理。配置模型 Key 后可在对话中让我继续全量重算或定向修订 Vault 笔记。",
      ]
        .filter(Boolean)
        .join("\n");
    }

    const affectedPeople = [...affectedPeopleMap.values()];
    if (updatedNotes.length > 0 || affectedPeople.length > 0) {
      await onEvent({
        type: "vault_updated",
        updatedNotes,
        affectedPeople,
        timestamp: Date.now(),
      });
    }
    await onEvent({
      type: "text_delta",
      delta: assistantText,
      timestamp: Date.now(),
    });

    const assistantMsg: ChatMessage = {
      id: `msg-a-${crypto.randomUUID().slice(0, 8)}`,
      projectId: project.id,
      role: "assistant",
      mode: "ingest",
      content: assistantText,
      attachments: [],
      traceEvents,
      updatedNotes,
      affectedPeople,
      runId,
      createdAt: Date.now(),
    };
    db.insert(chatMessages).values(assistantMsg).run();

    await onEvent({
      type: "done",
      userMessage: userMsg,
      assistantMessage: assistantMsg,
      timestamp: Date.now(),
    });

    return { userMessage: userMsg, assistantMessage: assistantMsg };
  }

  // --- Mode 2: Interactive Vault Chat & Note-Patch Mode ---
  const llmSettings = resolveLlmSettings(params.llmOverride);
  if (!llmSettings.apiKey) {
    throw new Error(
      "未检测到模型 API Key。请在项目根目录 .env 中配置 LLM_API_KEY、LLM_BASE_URL 和 LLM_MODEL，或在页面设置中填入 API Key。",
    );
  }

  const userMsg: ChatMessage = {
    id: `msg-u-${crypto.randomUUID().slice(0, 8)}`,
    projectId: project.id,
    role: "user",
    mode: "chat",
    content: trimmedMsg,
    attachments: [],
    traceEvents: [],
    updatedNotes: [],
    affectedPeople: [],
    runId: null,
    createdAt: Date.now(),
  };
  db.insert(chatMessages).values(userMsg).run();

  const recentHistory = db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.projectId, project.id))
    .orderBy(desc(chatMessages.createdAt))
    .limit(9)
    .all()
    .reverse()
    .filter((m) => m.id !== userMsg.id)
    .slice(-8);

  const noteList = db
    .select()
    .from(vaultNotes)
    .orderBy(asc(vaultNotes.path))
    .all()
    .map((n) => `- ${n.path} (v${n.version})`)
    .join("\n");

  const personaWithIndex = `${CHAT_SYSTEM_PERSONA}

【当前项目】${project.name}（${project.code} / id=${project.id}）
【现有 Vault 文件目录】
${noteList}`;

  await emitTrace({
    type: "stage",
    stage: "chat_boot",
    title: "启动 Vault 对话与改稿 Harness（无 Shell 隔离态）",
    status: "running",
    detail: `模型：${llmSettings.model}`,
    timestamp: Date.now(),
  });

  const ctx = await bootHarnessContext(llmSettings, personaWithIndex);
  const tools = createVaultChatTools({
    project,
    onTrace: (ev) => {
      void emitTrace(ev);
    },
    onNoteChange: (ch) => {
      updatedNotes.push(ch);
    },
    onPeopleChange: (people) => {
      for (const p of people) {
        affectedPeopleMap.set(p.personId, p);
      }
    },
  });
  for (const tool of tools) {
    ctx.tools.register(tool);
  }

  let assistantText = "";
  let agentError: unknown = null;

  try {
    const sessionId = SessionId(`chat_${project.id}_${crypto.randomUUID().slice(0, 8)}`);
    const handle = await ctx.agents.create({
      sessionId,
      agentOptions: {
        provider: "openai-compat",
        model: llmSettings.model,
        maxTokens: 3000,
      },
      signal: params.signal,
    });
    const { agent } = handle;

    if (params.signal) {
      params.signal.addEventListener(
        "abort",
        () => {
          agent.cancel({ kind: "user" });
        },
        { once: true },
      );
    }

    ctx.on("agent/error", (payload) => {
      if (payload.agent.id === agent.id) {
        agentError = payload.error;
      }
    });

    ctx.on("agent/assistant-stream", (payload) => {
      if (payload.agent.id !== agent.id) return;
      if (payload.frame.type === "chunk" && payload.frame.chunk.type === "text-delta") {
        const delta = payload.frame.chunk.text;
        assistantText += delta;
        void onEvent({
          type: "text_delta",
          delta,
          timestamp: Date.now(),
        });
      }
    });

    const historyPrompt =
      recentHistory.length > 0
        ? `【最近对话上下文】\n${recentHistory.map((m) => `${m.role === "user" ? "林可" : "助手"}：${m.content.slice(0, 400)}`).join("\n")}\n\n`
        : "";

    agent.followup(
      createUserMessage({
        content: [{ type: "text", text: `${historyPrompt}【林可当前消息】\n${trimmedMsg}` }],
        source: { kind: "user" },
      }),
    );

    await agent.whenIdle();
    await handle.dispose();
  } finally {
    await ctx.fiber.dispose();
  }

  if (agentError) {
    throw agentError instanceof Error ? agentError : new Error(String(agentError));
  }

  const affectedPeople = [...affectedPeopleMap.values()];
  if (updatedNotes.length > 0 || affectedPeople.length > 0) {
    await onEvent({
      type: "vault_updated",
      updatedNotes,
      affectedPeople,
      timestamp: Date.now(),
    });
  }

  const finalContent = assistantText.trim() || "已处理完成。";
  const assistantMsg: ChatMessage = {
    id: `msg-a-${crypto.randomUUID().slice(0, 8)}`,
    projectId: project.id,
    role: "assistant",
    mode: "chat",
    content: finalContent,
    attachments: [],
    traceEvents,
    updatedNotes,
    affectedPeople,
    runId: null,
    createdAt: Date.now(),
  };
  db.insert(chatMessages).values(assistantMsg).run();

  await onEvent({
    type: "done",
    userMessage: userMsg,
    assistantMessage: assistantMsg,
    timestamp: Date.now(),
  });

  return { userMessage: userMsg, assistantMessage: assistantMsg };
}

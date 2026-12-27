import crypto from "node:crypto";
import type {
  AgentTraceEvent,
  ChatAttachmentItem,
  ChatMessage,
  ChatNoteChange,
  ChatPersonAlertChange,
  ParsedFileResult,
} from "@cangting/shared";
import type { MaterialRow } from "../../db/schema.js";
import { persistVaultCards } from "../../vault/cards.js";
import {
  countProjectMaterials,
  insertMaterial,
  orderedProjectMaterials,
  saveAgentRun,
  saveChatMessage,
} from "../../vault/chat-repository.js";
import { computeVaultDiff } from "../../vault/diff-engine.js";
import { parseRawTextImport, parseUploadedFileBuffer } from "../../vault/file-parser.js";
import { mergeActions } from "../../vault/sales-actions.js";
import {
  flagPeopleUnreadFromMaterials,
  getLatestCompletedVault,
  syncObsidianVaultFromRun,
} from "../../vault/vault-manager.js";
import { resolveLlmSettings } from "../runtime/settings.js";
import type { ChatTurnInput } from "./chat-turn.js";
import { runKnowledgeVaultAgent } from "./vault-builder.js";

export async function ingestChatMaterials(params: ChatTurnInput) {
  const { project, onEvent } = params;
  const uploads = params.uploads ?? [];
  const trimmedMsg = params.message.trim();
  const traceEvents: AgentTraceEvent[] = [];
  const updatedNotes: ChatNoteChange[] = [];
  const affectedPeopleMap = new Map<string, ChatPersonAlertChange>();

  const emitTrace = async (ev: AgentTraceEvent) => {
    traceEvents.push(ev);
    await onEvent({ type: "trace", event: ev });
  };

  const parsedItems: ParsedFileResult[] = [];
  const createdMaterials: MaterialRow[] = [];
  const attachments: ChatAttachmentItem[] = [];
  const existingCount = countProjectMaterials(project.id);

  let nextOrder = existingCount + 1;

  await emitTrace({
    type: "stage",
    stage: "parse_upload",
    title: "正在读取导入的材料",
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
    insertMaterial(row);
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
    insertMaterial(row);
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
    title: "材料已读完并入库",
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
  saveChatMessage(userMsg);

  // Always mark detected people unread right away so blue dots light up even if LLM is skipped/offline
  const immediateAlerted = flagPeopleUnreadFromMaterials(project.id, createdMaterials);
  for (const ap of immediateAlerted) {
    affectedPeopleMap.set(ap.personId, ap);
  }

  const llmSettings = resolveLlmSettings(params.llmOverride);
  let runId: string | null = null;
  let assistantText = "";

  if (llmSettings.apiKey) {
    const allMaterials = orderedProjectMaterials(project.id, true);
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

    result.vault.actionRoadmap = mergeActions(
      project.id,
      result.vault.actionRoadmap.actions,
      allMaterials,
    );
    const { diffSummary, changeMap } = computeVaultDiff(previousVault, result.vault);
    runId = `run-${crypto.randomUUID().slice(0, 10)}`;
    const now = Date.now();
    saveAgentRun({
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
    });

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
      .map((d) => `- **${d.cardTitle}**：${d.summary}`);
    const peopleLines = [...affectedPeopleMap.values()].map(
      (p) => `- 🔵 [[${p.name}]]：${p.summary}`,
    );
    assistantText = [
      `新材料已入库，项目资料已更新（用时 ${(result.durationMs / 1000).toFixed(1)} 秒）：`,
      "",
      `**新增材料**：${createdMaterials.map((m) => `\`${m.title}\``).join("、")}`,
      "",
      diffLines.length > 0
        ? `**主要变化**\n${diffLines.join("\n")}`
        : "**主要变化**：核心信息没有变化",
      "",
      peopleLines.length > 0 ? `**需要留意的人**\n${peopleLines.join("\n")}` : "",
      "",
      result.assistantSummary,
    ]
      .filter(Boolean)
      .join("\n");
  } else {
    const hintLines = parsedItems.map(
      (p) =>
        `- **${p.inferredTitle}**（${p.charCount} 字，提到：${p.detectedPeople.join("、") || "无"}${p.crossProjectHints.length > 0 ? `，⚠️ 疑似别的项目：${p.crossProjectHints.join("、")}` : ""}）`,
    );
    const peopleLines = [...affectedPeopleMap.values()].map(
      (p) => `- 🔵 [[${p.name}]]：${p.summary}`,
    );
    assistantText = [
      "材料已存进原件库，相关人员已标出新消息提醒：",
      "",
      hintLines.join("\n"),
      peopleLines.length > 0 ? `\n**需要留意的人**\n${peopleLines.join("\n")}` : "",
      "",
      "> 还没配 `LLM_API_KEY`，暂时没有自动整理全库。配好后直接发消息就能重新整理或改笔记。",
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
  saveChatMessage(assistantMsg);

  await onEvent({
    type: "done",
    userMessage: userMsg,
    assistantMessage: assistantMsg,
    timestamp: Date.now(),
  });

  return { userMessage: userMsg, assistantMessage: assistantMsg };
}

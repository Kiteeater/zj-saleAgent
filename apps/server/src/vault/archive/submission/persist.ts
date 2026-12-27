import type { ChatMessage } from "@cangting/shared";
import { and, desc, eq } from "drizzle-orm";
import { db, sqlite } from "../../../db/index.js";
import {
  type ArchiveJobRow,
  archiveJobEvents,
  archiveJobs,
  chatMessages,
} from "../../../db/schema.js";
import { saveChatMessage } from "../../chat-repository.js";
import { getProjectCurrentRevisionId } from "../../publish/queries.js";
import type { PreparedSubmission } from "./input.js";
import { saveSubmissionAttachments, saveSubmissionMaterials } from "./materials.js";
import type { StagedSubmission } from "./stage.js";

export interface SubmissionRecord {
  taskId: string;
  materialId: string;
  deduplicated: boolean;
  job: ArchiveJobRow;
  userMessage: ChatMessage | null;
}

function findExistingJobForSubmission(
  projectId: string,
  idempotencyKey: string | null,
  contentHash: string,
): ArchiveJobRow | null {
  if (idempotencyKey) {
    const byKey = db
      .select()
      .from(archiveJobs)
      .where(
        and(eq(archiveJobs.projectId, projectId), eq(archiveJobs.idempotencyKey, idempotencyKey)),
      )
      .get();
    if (byKey) return byKey;
  }

  const byHash = db
    .select()
    .from(archiveJobs)
    .where(and(eq(archiveJobs.projectId, projectId), eq(archiveJobs.contentHash, contentHash)))
    .orderBy(desc(archiveJobs.createdAt))
    .limit(1)
    .get();
  if (byHash && byHash.status !== "cancelled") {
    return byHash;
  }
  return null;
}

export function findDuplicateSubmission({
  project,
  idempotencyKey,
  contentHash,
  conversationId,
}: PreparedSubmission): SubmissionRecord | null {
  const preExisting = findExistingJobForSubmission(project.id, idempotencyKey, contentHash);
  if (preExisting) {
    if (preExisting.conversationId !== conversationId)
      throw new Error("材料已在另一会话提交，请回原会话查看");
    const existingMsg =
      db.select().from(chatMessages).where(eq(chatMessages.id, preExisting.userMessageId)).get() ??
      null;
    return {
      taskId: preExisting.id,
      materialId: preExisting.materialId,
      deduplicated: true,
      job: preExisting,
      userMessage: existingMsg,
    };
  }

  return null;
}

export function persistSubmission(input: StagedSubmission): SubmissionRecord {
  const {
    project,
    normalizedInput,
    supplementNote,
    uploads,
    conversationId,
    idempotencyKey,
    contentHash,
    inputFingerprint,
    taskId,
    userMessageId,
    initialMaterialId,
    now,
    maxAttempts,
    stagedUploads,
    isTextOnlySingle,
  } = input;
  return sqlite.transaction(() => {
    const duplicate = findDuplicateSubmission(input);
    if (duplicate) return duplicate;
    const materials = saveSubmissionMaterials(input);
    const { attachmentsMeta, materialIds } = materials;
    const displayContent = normalizedInput
      ? normalizedInput
      : `提交 ${uploads.length} 份附件等待归档：${uploads.map((u) => u.fileName).join("、")}`;
    const userMsg: ChatMessage = {
      id: userMessageId,
      projectId: project.id,
      role: "user",
      mode: "ingest",
      content: supplementNote
        ? `${displayContent}\n\n[补充说明] ${supplementNote}`
        : displayContent,
      attachments: attachmentsMeta,
      traceEvents: [],
      updatedNotes: [],
      affectedPeople: [],
      citations: [],
      runId: taskId,
      createdAt: now,
    };
    saveChatMessage(userMsg, conversationId);

    const baseRevisionId = getProjectCurrentRevisionId(project.id);
    const jobMaterialId = materialIds[0] ?? initialMaterialId;
    const jobRow: ArchiveJobRow = {
      conversationId,
      id: taskId,
      projectId: project.id,
      idempotencyKey,
      contentHash,
      materialId: jobMaterialId,
      materialIdsJson: materialIds,
      supplementNote,
      userMessageId,
      assistantMessageId: null,
      status: "queued",
      stageDetail:
        uploads.length > 0
          ? `已收到 ${uploads.length} 个文件，排队处理中`
          : "已保存原件，排队整理中",
      inputText: normalizedInput,
      inputFingerprint,
      checkpointStage: uploads.length > 0 ? "parsing" : "planning",
      checkpointDataJson: { inputFingerprint },
      toolSummaryJson: [],
      waitingReason: null,
      nextRunAt: null,
      maxAttempts: Math.max(1, maxAttempts ?? 3),
      impactPlanJson: null,
      pendingConfirmationJson: null,
      baseRevisionId,
      publishedRevisionId: null,
      modelName: null,
      modelCalls: 0,
      attempts: 0,
      errorMessage: null,
      resultSummary: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };
    db.insert(archiveJobs).values(jobRow).run();

    saveSubmissionAttachments(input, materials);
    db.insert(archiveJobEvents)
      .values({
        taskId,
        seq: 1,
        eventType: "queued",
        payload: {
          taskId,
          status: "queued",
          materialId: jobMaterialId,
          attachmentCount: stagedUploads.length + (normalizedInput ? 1 : 0),
          hasSupplement: Boolean(supplementNote),
          message: isTextOnlySingle ? "原件已存好，排队整理中" : "文件已存好，排队读取并整理",
        },
        createdAt: now,
      })
      .run();

    return {
      taskId,
      deduplicated: false,
      job: jobRow,
      userMessage: userMsg,
      materialId: jobMaterialId,
    };
  })();
}

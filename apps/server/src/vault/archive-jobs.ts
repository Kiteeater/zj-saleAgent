import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  ArchiveExtractionOutput,
  ArchiveJobAttachmentItem,
  ArchiveJobEventItem,
  ArchiveJobEventType,
  ArchiveJobItem,
  ArchivePlanItem,
  ArchiveToolSummaryItem,
  ChatAttachmentItem,
  ChatMessage,
  ConfirmArchiveJobInput,
} from "@cangting/shared";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import {
  classifyArchiveError,
  redactSecrets,
  runArchiveExtractionAgent,
} from "../agent/archive-extractor.js";
import type { RuntimeLlmSettings } from "../agent/harness-runner.js";
import { explainImpact, routeAttention } from "../attention.js";
import { db, getVaultDir, sqlite } from "../db/index.js";
import {
  type ArchiveJobAttachmentRow,
  type ArchiveJobEventRow,
  type ArchiveJobRow,
  type ArchivePlanItemRow,
  type MaterialRow,
  archiveJobAttachments,
  archiveJobEvents,
  archiveJobs,
  archivePlanItems,
  chatMessages,
  peopleProfiles,
  projects,
  rawMaterials,
  sourceMaterials,
  vaultPublishRevisions,
} from "../db/schema.js";
import {
  type ZipBudgetOptions,
  parseRawTextImport,
  parseUploadedFileBuffer,
} from "./file-parser.js";
import { type ConfirmationResolution, businessEvents } from "./impact-planner.js";
import {
  type PublishCrashPoint,
  SimulatedPublishCrashError,
  applyLinkOnlyDecision,
  applyNoOpDecision,
  assertNoSymlinkEscape,
  computeTaskGroupCounts,
  getProjectCurrentRevisionId,
  normalizeRawText,
  persistRawBinaryToDisk,
  persistRawTextToDisk,
  publishArchiveCandidate,
  recordArchiveDecision,
  recordRawMaterialSource,
  recoverPendingPublications,
  registerPublishEventListener,
  removeRawFileBestEffort,
  removeUnpublishedMaterialIfOrphan,
  sha256Hex,
  validateAndPlanPublishCandidate,
  writeFileDurableSync,
} from "./publish-service.js";

type JobEventListener = (event: ArchiveJobEventItem) => void;

const taskListeners = new Map<string, Set<JobEventListener>>();
const transientLlmOverrides = new Map<string, Partial<RuntimeLlmSettings>>();
const WORKER_LEASE_OWNER = `worker-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
const LEASE_TTL_MS = 120_000;

let workerRunning = false;
let workerScheduled = false;
let retryTimer: NodeJS.Timeout | null = null;
let workerIdleResolvers: Array<() => void> = [];

registerPublishEventListener((ev) => {
  const row = db
    .select()
    .from(archiveJobEvents)
    .where(and(eq(archiveJobEvents.taskId, ev.taskId), eq(archiveJobEvents.seq, ev.seq)))
    .get();
  if (row) {
    dispatchEventToListeners(toEventItem(row));
  }
});

interface JobCheckpointData {
  inputFingerprint?: string;
  extracted?: ArchiveExtractionOutput;
  modelName?: string;
  modelCalls?: number;
}

export interface UploadAttachmentInput {
  fileName: string;
  mimeType?: string;
  buffer: Buffer;
}

function toAttachmentItem(row: ArchiveJobAttachmentRow): ArchiveJobAttachmentItem {
  return {
    id: row.id,
    taskId: row.taskId,
    projectId: row.projectId,
    ordinal: row.ordinal,
    sourceKind: row.sourceKind,
    sourceType: row.sourceType,
    fileName: row.fileName,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    contentHash: row.contentHash,
    materialId: row.materialId,
    status: row.status,
    charCount: row.charCount,
    parseVersion: row.parseVersion,
    errorMessage: row.errorMessage,
    retryCount: row.retryCount,
    updatedAt: row.updatedAt,
  };
}

function toPlanItem(row: ArchivePlanItemRow): ArchivePlanItem {
  return {
    id: row.id,
    taskId: row.taskId,
    projectId: row.projectId,
    groupId: row.groupId,
    itemKind: row.itemKind,
    status: row.status,
    waitReason: row.waitReason ?? null,
    dependsOnItemIds: row.dependsOnItemIdsJson ?? [],
    targetNotePaths: row.targetNotePathsJson ?? [],
    targetBlockIds: row.targetBlockIdsJson ?? [],
    baseRevisionId: row.baseRevisionId ?? null,
    publishedRevisionId: row.publishedRevisionId ?? null,
    blockHash: row.blockHash ?? null,
    proposalHash: row.proposalHash,
    title: row.title,
    summary: row.summary,
    beforeValue: row.beforeValue ?? null,
    afterValue: row.afterValue ?? null,
    evidence: row.evidenceJson ?? [],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toJobItem(row: ArchiveJobRow): ArchiveJobItem {
  const attachments = db
    .select()
    .from(archiveJobAttachments)
    .where(eq(archiveJobAttachments.taskId, row.id))
    .orderBy(asc(archiveJobAttachments.ordinal))
    .all()
    .map(toAttachmentItem);
  const planItems = db
    .select()
    .from(archivePlanItems)
    .where(eq(archivePlanItems.taskId, row.id))
    .orderBy(asc(archivePlanItems.createdAt))
    .all()
    .map(toPlanItem);
  const groupCounts = computeTaskGroupCounts(row.id);
  const job: ArchiveJobItem = {
    id: row.id,
    projectId: row.projectId,
    idempotencyKey: row.idempotencyKey,
    contentHash: row.contentHash,
    materialId: row.materialId,
    materialIds: row.materialIdsJson.length > 0 ? row.materialIdsJson : [row.materialId],
    supplementNote: row.supplementNote ?? null,
    attachments,
    userMessageId: row.userMessageId,
    assistantMessageId: row.assistantMessageId,
    status: row.status,
    stageDetail: row.stageDetail,
    baseRevisionId: row.baseRevisionId,
    publishedRevisionId: row.publishedRevisionId,
    modelName: row.modelName,
    modelCalls: row.modelCalls,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    inputFingerprint: row.inputFingerprint ?? null,
    checkpointStage: row.checkpointStage ?? null,
    toolSummary: row.toolSummaryJson ?? [],
    waitingReason: row.waitingReason ?? null,
    nextRunAt: row.nextRunAt ?? null,
    businessEvents:
      row.status === "succeeded" && row.publishedRevisionId
        ? businessEvents(
            row.projectId,
            row.publishedRevisionId,
            row.impactPlanJson?.businessFactIds ?? [],
            row.impactPlanJson?.decisions,
          )
        : [],
    impactPlan: row.impactPlanJson ?? null,
    pendingConfirmation: row.pendingConfirmationJson ?? null,
    planItems,
    groupCounts,
    errorMessage: row.errorMessage,
    resultSummary: row.resultSummary,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
  };
  job.conversationId = row.conversationId;
  job.attention = routeAttention(job);
  job.answer = explainImpact(job);
  return job;
}

function toEventItem(row: ArchiveJobEventRow): ArchiveJobEventItem {
  return {
    id: row.id,
    taskId: row.taskId,
    seq: row.seq,
    eventType: row.eventType,
    payload: row.payload,
    createdAt: row.createdAt,
  };
}

function dispatchEventToListeners(item: ArchiveJobEventItem): void {
  const listeners = taskListeners.get(item.taskId);
  if (!listeners) return;
  for (const listener of listeners) {
    listener(item);
  }
}

export function subscribeArchiveJobEvents(taskId: string, listener: JobEventListener): () => void {
  let set = taskListeners.get(taskId);
  if (!set) {
    set = new Set();
    taskListeners.set(taskId, set);
  }
  set.add(listener);
  return () => {
    const curr = taskListeners.get(taskId);
    if (!curr) return;
    curr.delete(listener);
    if (curr.size === 0) {
      taskListeners.delete(taskId);
    }
  };
}

function appendArchiveJobEvent(
  taskId: string,
  eventType: ArchiveJobEventType,
  payload: Record<string, unknown>,
): ArchiveJobEventItem {
  const now = Date.now();
  const inserted = sqlite.transaction(() => {
    const latest = db
      .select({ seq: archiveJobEvents.seq })
      .from(archiveJobEvents)
      .where(eq(archiveJobEvents.taskId, taskId))
      .orderBy(desc(archiveJobEvents.seq))
      .limit(1)
      .get();
    const seq = (latest?.seq ?? 0) + 1;
    return db
      .insert(archiveJobEvents)
      .values({
        taskId,
        seq,
        eventType,
        payload,
        createdAt: now,
      })
      .returning()
      .get();
  })();

  const item = toEventItem(inserted);
  dispatchEventToListeners(item);
  return item;
}

export function listArchiveJobs(projectId: string): ArchiveJobItem[] {
  return db
    .select()
    .from(archiveJobs)
    .where(eq(archiveJobs.projectId, projectId))
    .orderBy(desc(archiveJobs.createdAt))
    .all()
    .map(toJobItem);
}

export function getArchiveJob(projectId: string, taskId: string): ArchiveJobItem | null {
  const row = db
    .select()
    .from(archiveJobs)
    .where(and(eq(archiveJobs.id, taskId), eq(archiveJobs.projectId, projectId)))
    .get();
  return row ? toJobItem(row) : null;
}

export function listArchiveJobEvents(taskId: string, afterSeq = 0): ArchiveJobEventItem[] {
  return db
    .select()
    .from(archiveJobEvents)
    .where(and(eq(archiveJobEvents.taskId, taskId), gt(archiveJobEvents.seq, afterSeq)))
    .orderBy(asc(archiveJobEvents.seq))
    .all()
    .map(toEventItem);
}

export interface SubmitArchiveJobResult {
  taskId: string;
  materialId: string;
  deduplicated: boolean;
  job: ArchiveJobItem;
  userMessage: ChatMessage | null;
}

function knownPersonAliases(projectId: string): Array<{ canonical: string; aliases: string[] }> {
  return db
    .select({
      name: peopleProfiles.name,
      aliases: peopleProfiles.aliases,
      links: peopleProfiles.linkedProjects,
    })
    .from(peopleProfiles)
    .all()
    .filter((p) => p.links.some((link) => link.projectId === projectId))
    .map((p) => ({ canonical: p.name, aliases: p.aliases }));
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

function computeStagingUploadPath(
  taskId: string,
  attId: string,
  fileName: string,
): {
  relPath: string;
  fullPath: string;
} {
  const safeTask = taskId.replace(/[^a-zA-Z0-9_-]/g, "");
  const safeAtt = attId.replace(/[^a-zA-Z0-9_-]/g, "");
  const ext =
    path
      .extname(fileName)
      .replace(/[^a-zA-Z0-9.]/g, "")
      .toLowerCase() || ".bin";
  const relPath = path.posix.join("_staging", "uploads", safeTask, `${safeAtt}${ext}`);
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, relPath);
  assertNoSymlinkEscape(vaultRoot, fullPath);
  return { relPath, fullPath };
}

function cleanupJobStagingUploads(taskId: string): void {
  const safeTask = taskId.replace(/[^a-zA-Z0-9_-]/g, "");
  const dir = path.resolve(getVaultDir(), "_staging", "uploads", safeTask);
  try {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {}
}

function computeInputFingerprint(parts: {
  textHash: string | null;
  uploadHashes: Array<{ fileName: string; hash: string }>;
  supplementNote: string | null;
}): string {
  const sortedUploads = [...parts.uploadHashes].sort((a, b) =>
    `${a.fileName}:${a.hash}`.localeCompare(`${b.fileName}:${b.hash}`),
  );
  return sha256Hex(
    JSON.stringify({
      textHash: parts.textHash,
      uploads: sortedUploads,
      supplementHash: parts.supplementNote ? sha256Hex(parts.supplementNote) : null,
    }),
  );
}

function setTransientOverride(taskId: string, llmOverride?: Partial<RuntimeLlmSettings>): void {
  if (!llmOverride) return;
  if (!llmOverride.apiKey && !llmOverride.baseURL && !llmOverride.model) return;
  transientLlmOverrides.set(taskId, {
    ...(llmOverride.apiKey ? { apiKey: llmOverride.apiKey } : {}),
    ...(llmOverride.baseURL ? { baseURL: llmOverride.baseURL } : {}),
    ...(llmOverride.model ? { model: llmOverride.model } : {}),
  });
}

function computeBackoffMs(attempts: number): number {
  const rawEnv = process.env.ARCHIVE_RETRY_BACKOFF_MS?.trim();
  const baseEnv = rawEnv ? Number(rawEnv) : Number.NaN;
  const base = Number.isFinite(baseEnv) && baseEnv >= 0 ? baseEnv : 500;
  return base * 2 ** Math.max(0, attempts - 1);
}

export function submitArchiveJob(params: {
  projectId: string;
  message?: string;
  supplementNote?: string;
  conversationId?: string;
  uploads?: UploadAttachmentInput[];
  idempotencyKey?: string;
  fileName?: string;
  sourceType?: "paste" | "upload";
  maxAttempts?: number;
  llmOverride?: Partial<RuntimeLlmSettings>;
  autoSchedule?: boolean;
}): SubmitArchiveJobResult {
  const project = db.select().from(projects).where(eq(projects.id, params.projectId)).get();
  if (!project) {
    throw new Error("项目不存在");
  }

  const normalizedInput = normalizeRawText(params.message ?? "").trim();
  const supplementNote = normalizeRawText(params.supplementNote ?? "").trim() || null;
  const uploads = params.uploads ?? [];
  if (!normalizedInput && uploads.length === 0) {
    throw new Error("提交的原话内容或附件不能为空");
  }

  const conversationId = params.conversationId ?? "default";
  const idempotencyKey = params.idempotencyKey?.trim() || null;
  const textHash = normalizedInput ? sha256Hex(normalizedInput) : null;
  const uploadHashes = uploads.map((u) => ({
    fileName: u.fileName,
    hash: sha256Hex(u.buffer),
  }));
  const contentHash =
    uploads.length === 0 && !supplementNote && textHash
      ? textHash
      : computeInputFingerprint({ textHash, uploadHashes, supplementNote });
  const inputFingerprint = computeInputFingerprint({ textHash, uploadHashes, supplementNote });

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
      job: toJobItem(preExisting),
      userMessage: existingMsg,
    };
  }

  const taskId = `task-${crypto.randomUUID().slice(0, 10)}`;
  const userMessageId = `msg-u-${crypto.randomUUID().slice(0, 8)}`;
  const textFileName = params.fileName?.trim() || "聊天原话粘贴.txt";
  const isTextOnlySingle = uploads.length === 0 && Boolean(normalizedInput);
  const textMaterialId = `mat-raw-${crypto.randomUUID().slice(0, 8)}`;
  const initialMaterialId = normalizedInput ? textMaterialId : `mat-pending-${taskId}`;

  const writtenFiles: string[] = [];
  let persistedTextRaw: ReturnType<typeof persistRawTextToDisk> | null = null;
  let parsedTextMeta: ReturnType<typeof parseRawTextImport> | null = null;

  if (normalizedInput) {
    parsedTextMeta = parseRawTextImport({
      rawText: normalizedInput,
      fileName: textFileName,
      knownAliases: knownPersonAliases(project.id),
    });
    persistedTextRaw = persistRawTextToDisk({
      project,
      materialId: textMaterialId,
      rawText: normalizedInput,
      fileName: textFileName,
    });
    writtenFiles.push(persistedTextRaw.fullPath);
  }

  const stagedUploads: Array<{
    attId: string;
    ordinal: number;
    fileName: string;
    mimeType: string;
    byteSize: number;
    stagingRelPath: string;
    stagingFullPath: string;
    contentHash: string;
  }> = [];

  for (let i = 0; i < uploads.length; i++) {
    const up = uploads[i];
    if (!up) continue;
    const attId = `att-${crypto.randomUUID().slice(0, 10)}`;
    const target = computeStagingUploadPath(taskId, attId, up.fileName);
    writeFileDurableSync(target.fullPath, up.buffer, 0o644);
    writtenFiles.push(target.fullPath);
    stagedUploads.push({
      attId,
      ordinal: (normalizedInput ? 1 : 0) + i,
      fileName: up.fileName,
      mimeType: up.mimeType?.trim() || "application/octet-stream",
      byteSize: up.buffer.byteLength,
      stagingRelPath: target.relPath,
      stagingFullPath: target.fullPath,
      contentHash: sha256Hex(up.buffer),
    });
  }

  const now = Date.now();
  let createdOrExisting: {
    deduplicated: boolean;
    job: ArchiveJobRow;
    userMessage: ChatMessage | null;
    materialId: string;
  };

  try {
    createdOrExisting = sqlite.transaction(() => {
      const raceExisting = findExistingJobForSubmission(project.id, idempotencyKey, contentHash);
      if (raceExisting) {
        if (raceExisting.conversationId !== conversationId)
          throw new Error("材料已在另一会话提交，请回原会话查看");
        const msg =
          db
            .select()
            .from(chatMessages)
            .where(eq(chatMessages.id, raceExisting.userMessageId))
            .get() ?? null;
        return {
          deduplicated: true,
          job: raceExisting,
          userMessage: msg,
          materialId: raceExisting.materialId,
        };
      }

      const attachmentsMeta: ChatAttachmentItem[] = [];
      const materialIds: string[] = [];
      let effectiveTextMaterialId = textMaterialId;
      let textReused = false;

      if (normalizedInput && persistedTextRaw && parsedTextMeta) {
        const existingRaw = db
          .select()
          .from(rawMaterials)
          .where(
            and(
              eq(rawMaterials.projectId, project.id),
              eq(rawMaterials.contentHash, persistedTextRaw.contentHash),
            ),
          )
          .get();
        if (existingRaw) {
          effectiveTextMaterialId = existingRaw.materialId;
          textReused = true;
          removeRawFileBestEffort(persistedTextRaw.fullPath);
        } else {
          const existingCount = db
            .select({ id: sourceMaterials.id })
            .from(sourceMaterials)
            .where(eq(sourceMaterials.projectId, project.id))
            .all().length;
          db.insert(sourceMaterials)
            .values({
              id: textMaterialId,
              projectId: project.id,
              type: parsedTextMeta.inferredType,
              title: parsedTextMeta.inferredTitle,
              sourceAuthor: parsedTextMeta.inferredAuthor,
              recordedAt: parsedTextMeta.inferredRecordedAt,
              content: persistedTextRaw.normalizedText,
              isUserAdded: true,
              sortOrder: existingCount + 1,
              updatedAt: now,
            })
            .run();
          db.insert(rawMaterials)
            .values({
              materialId: textMaterialId,
              projectId: project.id,
              contentHash: persistedTextRaw.contentHash,
              rawPath: persistedTextRaw.rawPath,
              sourceType: params.sourceType ?? "paste",
              fileName: textFileName,
              mimeType: "text/plain; charset=utf-8",
              byteSize: persistedTextRaw.byteSize,
              parseVersion: 1,
              coordinateMap: (parsedTextMeta.coordinateMap ??
                persistedTextRaw.coordinateMap) as unknown as Record<string, unknown>,
              linkedTaskId: taskId,
              readonly: true,
              isHistoricalExtract: false,
              createdAt: now,
            })
            .run();
        }
        recordRawMaterialSource({
          materialId: effectiveTextMaterialId,
          projectId: project.id,
          contentHash: persistedTextRaw.contentHash,
          sourceType: params.sourceType ?? "paste",
          sourceKind: "evidence",
          fileName: textFileName,
          sourceAuthor: parsedTextMeta.inferredAuthor,
          mimeType: "text/plain; charset=utf-8",
          byteSize: persistedTextRaw.byteSize,
          taskId,
        });
        materialIds.push(effectiveTextMaterialId);
        attachmentsMeta.push({
          materialId: effectiveTextMaterialId,
          fileName: textFileName,
          fileType: parsedTextMeta.inferredType,
          charCount: persistedTextRaw.normalizedText.length,
        });
      }

      for (const up of stagedUploads) {
        attachmentsMeta.push({
          materialId: up.attId,
          fileName: up.fileName,
          fileType: path.extname(up.fileName).replace(".", "").toLowerCase() || "file",
          charCount: 0,
        });
      }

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
      db.insert(chatMessages)
        .values({
          conversationId,
          id: userMsg.id,
          projectId: userMsg.projectId,
          role: userMsg.role,
          mode: userMsg.mode,
          content: userMsg.content,
          attachments: userMsg.attachments,
          traceEvents: userMsg.traceEvents,
          updatedNotes: userMsg.updatedNotes,
          affectedPeople: userMsg.affectedPeople,
          citationsJson: [],
          runId: userMsg.runId,
          createdAt: userMsg.createdAt,
        })
        .run();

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
        maxAttempts: Math.max(1, params.maxAttempts ?? 3),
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

      if (normalizedInput && persistedTextRaw) {
        db.insert(archiveJobAttachments)
          .values({
            id: `att-${crypto.randomUUID().slice(0, 10)}`,
            taskId,
            projectId: project.id,
            ordinal: 0,
            sourceKind: "evidence",
            sourceType: params.sourceType ?? "paste",
            fileName: textFileName,
            mimeType: "text/plain; charset=utf-8",
            byteSize: persistedTextRaw.byteSize,
            stagingPath: null,
            contentHash: persistedTextRaw.contentHash,
            materialId: effectiveTextMaterialId,
            parsedMetaJson: parsedTextMeta
              ? {
                  inferredType: parsedTextMeta.inferredType,
                  inferredTitle: parsedTextMeta.inferredTitle,
                }
              : null,
            status: textReused ? "reused" : "parsed",
            charCount: persistedTextRaw.normalizedText.length,
            parseVersion: 1,
            errorMessage: null,
            retryCount: 0,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      for (const up of stagedUploads) {
        db.insert(archiveJobAttachments)
          .values({
            id: up.attId,
            taskId,
            projectId: project.id,
            ordinal: up.ordinal,
            sourceKind: "evidence",
            sourceType: "upload",
            fileName: up.fileName,
            mimeType: up.mimeType,
            byteSize: up.byteSize,
            stagingPath: up.stagingRelPath,
            contentHash: up.contentHash,
            materialId: null,
            parsedMetaJson: null,
            status: "queued",
            charCount: 0,
            parseVersion: 1,
            errorMessage: null,
            retryCount: 0,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

      if (supplementNote) {
        db.insert(archiveJobAttachments)
          .values({
            id: `att-${crypto.randomUUID().slice(0, 10)}`,
            taskId,
            projectId: project.id,
            ordinal: (normalizedInput ? 1 : 0) + stagedUploads.length,
            sourceKind: "supplement",
            sourceType: "paste",
            fileName: "用户补充说明.txt",
            mimeType: "text/plain; charset=utf-8",
            byteSize: Buffer.byteLength(supplementNote, "utf8"),
            stagingPath: null,
            contentHash: sha256Hex(supplementNote),
            materialId: null,
            parsedMetaJson: null,
            status: "parsed",
            charCount: supplementNote.length,
            parseVersion: 1,
            errorMessage: null,
            retryCount: 0,
            createdAt: now,
            updatedAt: now,
          })
          .run();
      }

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

      return { deduplicated: false, job: jobRow, userMessage: userMsg, materialId: jobMaterialId };
    })();
  } catch (err) {
    for (const f of writtenFiles) {
      removeRawFileBestEffort(f);
    }
    cleanupJobStagingUploads(taskId);
    throw err;
  }

  if (createdOrExisting.deduplicated) {
    for (const f of writtenFiles) {
      removeRawFileBestEffort(f);
    }
    cleanupJobStagingUploads(taskId);
    return {
      taskId: createdOrExisting.job.id,
      materialId: createdOrExisting.job.materialId,
      deduplicated: true,
      job: toJobItem(createdOrExisting.job),
      userMessage: createdOrExisting.userMessage,
    };
  }

  setTransientOverride(taskId, params.llmOverride);

  const queuedEvent = db
    .select()
    .from(archiveJobEvents)
    .where(and(eq(archiveJobEvents.taskId, taskId), eq(archiveJobEvents.seq, 1)))
    .get();
  if (queuedEvent) {
    dispatchEventToListeners(toEventItem(queuedEvent));
  }

  const shouldAutoSchedule = params.autoSchedule ?? process.env.ARCHIVE_WORKER_AUTOSTART !== "0";
  if (shouldAutoSchedule) {
    scheduleArchiveWorker();
  }

  return {
    taskId: createdOrExisting.job.id,
    materialId: createdOrExisting.materialId,
    deduplicated: false,
    job: toJobItem(createdOrExisting.job),
    userMessage: createdOrExisting.userMessage,
  };
}

function claimJobForProcessing(taskId: string): ArchiveJobRow | null {
  const now = Date.now();
  return sqlite.transaction(() => {
    const job = db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get();
    if (!job) return null;
    const isQueuedReady =
      job.status === "queued" && (job.nextRunAt === null || job.nextRunAt <= now);
    const isExpiredLease =
      job.leaseExpiresAt !== null &&
      job.leaseExpiresAt < now &&
      ["parsing", "planning", "validating", "publishing"].includes(job.status);
    if (!isQueuedReady && !isExpiredLease) return null;

    db.update(archiveJobs)
      .set({
        status: "parsing",
        stageDetail: "正在读取原件和附件",
        attempts: job.attempts + 1,
        nextRunAt: null,
        leaseOwner: WORKER_LEASE_OWNER,
        leaseExpiresAt: now + LEASE_TTL_MS,
        updatedAt: now,
      })
      .where(eq(archiveJobs.id, taskId))
      .run();

    return db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get() ?? null;
  })();
}

function refreshJobLease(taskId: string): void {
  const now = Date.now();
  db.update(archiveJobs)
    .set({
      leaseExpiresAt: now + LEASE_TTL_MS,
      updatedAt: now,
    })
    .where(and(eq(archiveJobs.id, taskId), eq(archiveJobs.leaseOwner, WORKER_LEASE_OWNER)))
    .run();
}

function isJobCancelled(taskId: string): boolean {
  const row = db
    .select({ status: archiveJobs.status })
    .from(archiveJobs)
    .where(eq(archiveJobs.id, taskId))
    .get();
  return row?.status === "cancelled";
}

function appendToolSummary(taskId: string, entry: ArchiveToolSummaryItem): void {
  const row = db
    .select({ toolSummaryJson: archiveJobs.toolSummaryJson })
    .from(archiveJobs)
    .where(eq(archiveJobs.id, taskId))
    .get();
  const next = [...(row?.toolSummaryJson ?? []), entry].slice(-40);
  db.update(archiveJobs)
    .set({ toolSummaryJson: next, updatedAt: Date.now() })
    .where(eq(archiveJobs.id, taskId))
    .run();
}

async function parsePendingAttachmentsForJob(
  job: ArchiveJobRow,
  zipBudget?: ZipBudgetOptions,
): Promise<{ ok: true; materialIds: string[] } | { ok: false; failedErrors: string[] }> {
  const project = db.select().from(projects).where(eq(projects.id, job.projectId)).get();
  if (!project) {
    return { ok: false, failedErrors: ["关联项目不存在"] };
  }

  const evidenceAtts = db
    .select()
    .from(archiveJobAttachments)
    .where(
      and(
        eq(archiveJobAttachments.taskId, job.id),
        eq(archiveJobAttachments.sourceKind, "evidence"),
      ),
    )
    .orderBy(asc(archiveJobAttachments.ordinal))
    .all();

  if (evidenceAtts.length === 0) {
    return { ok: true, materialIds: [job.materialId] };
  }

  const aliases = knownPersonAliases(job.projectId);
  const failedErrors: string[] = [];
  const vaultRoot = path.resolve(getVaultDir());

  for (const att of evidenceAtts) {
    if (att.status === "parsed" || att.status === "reused" || att.status === "skipped") {
      continue;
    }
    if (!att.stagingPath) {
      const msg = `附件「${att.fileName}」缺少暂存文件`;
      db.update(archiveJobAttachments)
        .set({
          status: "failed",
          errorMessage: msg,
          retryCount: att.retryCount + 1,
          updatedAt: Date.now(),
        })
        .where(eq(archiveJobAttachments.id, att.id))
        .run();
      failedErrors.push(msg);
      continue;
    }

    db.update(archiveJobAttachments)
      .set({ status: "parsing", errorMessage: null, updatedAt: Date.now() })
      .where(eq(archiveJobAttachments.id, att.id))
      .run();
    refreshJobLease(job.id);

    try {
      const fullPath = path.resolve(vaultRoot, att.stagingPath);
      assertNoSymlinkEscape(vaultRoot, fullPath);
      const buffer = fs.readFileSync(fullPath);
      const parsed = await parseUploadedFileBuffer({
        fileName: att.fileName,
        buffer,
        knownAliases: aliases,
        zipBudget,
      });

      const normalizedContentHash = sha256Hex(parsed.content);
      const ext = path.extname(att.fileName).toLowerCase() || ".bin";
      const now = Date.now();
      const existingRaw = db
        .select()
        .from(rawMaterials)
        .where(
          and(
            eq(rawMaterials.projectId, project.id),
            eq(rawMaterials.contentHash, normalizedContentHash),
          ),
        )
        .get();

      let materialId: string;
      let reused = false;

      if (existingRaw) {
        materialId = existingRaw.materialId;
        reused = true;
        recordRawMaterialSource({
          materialId,
          projectId: project.id,
          contentHash: normalizedContentHash,
          sourceType: "upload",
          sourceKind: "evidence",
          fileName: att.fileName,
          sourceAuthor: parsed.inferredAuthor,
          mimeType: att.mimeType,
          byteSize: buffer.byteLength,
          taskId: job.id,
        });
      } else {
        materialId = `mat-raw-${crypto.randomUUID().slice(0, 8)}`;
        const persistedBin = persistRawBinaryToDisk({
          project,
          materialId,
          buffer,
          ext,
        });
        try {
          sqlite.transaction(() => {
            const count = db
              .select({ id: sourceMaterials.id })
              .from(sourceMaterials)
              .where(eq(sourceMaterials.projectId, project.id))
              .all().length;
            db.insert(sourceMaterials)
              .values({
                id: materialId,
                projectId: project.id,
                type: parsed.inferredType,
                title: parsed.inferredTitle,
                sourceAuthor: parsed.inferredAuthor,
                recordedAt: parsed.inferredRecordedAt,
                content: parsed.content,
                isUserAdded: true,
                sortOrder: count + 1,
                updatedAt: now,
              })
              .run();
            db.insert(rawMaterials)
              .values({
                materialId,
                projectId: project.id,
                contentHash: normalizedContentHash,
                rawPath: persistedBin.rawPath,
                sourceType: "upload",
                fileName: att.fileName,
                mimeType: att.mimeType,
                byteSize: persistedBin.byteSize,
                parseVersion: parsed.coordinateMap?.parseVersion ?? 1,
                coordinateMap: (parsed.coordinateMap ?? {
                  format: "text",
                  parseVersion: 1,
                  lineCount: 1,
                  charLength: parsed.content.length,
                  lineOffsets: [0],
                }) as unknown as Record<string, unknown>,
                linkedTaskId: job.id,
                readonly: true,
                isHistoricalExtract: false,
                createdAt: now,
              })
              .run();
            recordRawMaterialSource({
              materialId,
              projectId: project.id,
              contentHash: normalizedContentHash,
              sourceType: "upload",
              sourceKind: "evidence",
              fileName: att.fileName,
              sourceAuthor: parsed.inferredAuthor,
              mimeType: att.mimeType,
              byteSize: persistedBin.byteSize,
              taskId: job.id,
            });
          })();
        } catch (err) {
          removeRawFileBestEffort(persistedBin.fullPath);
          throw err;
        }
      }

      db.update(archiveJobAttachments)
        .set({
          status: reused ? "reused" : "parsed",
          materialId,
          contentHash: normalizedContentHash,
          charCount: parsed.charCount,
          parseVersion: parsed.coordinateMap?.parseVersion ?? 1,
          parsedMetaJson: {
            inferredType: parsed.inferredType,
            inferredTitle: parsed.inferredTitle,
            detectedPeople: parsed.detectedPeople,
            crossProjectHints: parsed.crossProjectHints,
          },
          errorMessage: null,
          updatedAt: now,
        })
        .where(eq(archiveJobAttachments.id, att.id))
        .run();

      appendToolSummary(job.id, {
        step: "parsing",
        toolName: reused ? "reuse_raw_material" : "parse_attachment",
        inputFingerprint: sha256Hex(`${att.id}:${att.contentHash ?? ""}`),
        resultSummary: `${att.fileName} -> ${materialId}（${parsed.charCount} 字）`,
        timestamp: now,
      });
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      db.update(archiveJobAttachments)
        .set({
          status: "failed",
          errorMessage: msg,
          retryCount: att.retryCount + 1,
          updatedAt: Date.now(),
        })
        .where(eq(archiveJobAttachments.id, att.id))
        .run();
      failedErrors.push(`附件「${att.fileName}」：${msg}`);
    }
  }

  const finalAtts = db
    .select()
    .from(archiveJobAttachments)
    .where(
      and(
        eq(archiveJobAttachments.taskId, job.id),
        eq(archiveJobAttachments.sourceKind, "evidence"),
      ),
    )
    .orderBy(asc(archiveJobAttachments.ordinal))
    .all();

  const materialIds = [
    ...new Set(
      finalAtts
        .filter((a) => (a.status === "parsed" || a.status === "reused") && Boolean(a.materialId))
        .map((a) => a.materialId as string),
    ),
  ];

  if (materialIds.length > 0) {
    db.update(archiveJobs)
      .set({
        materialId: materialIds[0] as string,
        materialIdsJson: materialIds,
        updatedAt: Date.now(),
      })
      .where(eq(archiveJobs.id, job.id))
      .run();
  }

  if (failedErrors.length > 0) {
    return { ok: false, failedErrors };
  }
  if (materialIds.length === 0) {
    return { ok: false, failedErrors: ["无可用证据附件，已挂起等待补充或重试"] };
  }
  return { ok: true, materialIds };
}

function executeValidationAndPublish(params: {
  taskId: string;
  project: typeof projects.$inferSelect;
  materialIds: string[];
  modelName: string;
  extraction: ArchiveExtractionOutput;
  baseRevisionId: string | null;
  confirmation?: ConfirmationResolution;
  crashPoint?: PublishCrashPoint;
}): {
  ok: boolean;
  conflict?: boolean;
  status?: number;
  error?: string;
} {
  const { taskId, project, materialIds, modelName, extraction, baseRevisionId, confirmation } =
    params;
  const primaryMaterialId = materialIds[0] as string;

  db.update(archiveJobs)
    .set({
      status: "validating",
      stageDetail: "正在核对原话、红线和版本",
      checkpointStage: "validating",
      updatedAt: Date.now(),
    })
    .where(eq(archiveJobs.id, taskId))
    .run();
  appendArchiveJobEvent(taskId, "stage", {
    taskId,
    status: "validating",
    stage: "validating",
    message: "正在核对原话出处、沟通红线和档案版本",
  });

  const validation = validateAndPlanPublishCandidate({
    project,
    taskId,
    materialId: primaryMaterialId,
    materialIds,
    modelName,
    extraction,
    baseRevisionId,
    confirmation,
  });

  if (!validation.ok) {
    const now = Date.now();
    const nextStatus = validation.status === "waiting" ? "waiting" : "failed";
    const errText = validation.errors.join("；");
    const groupCounts = computeTaskGroupCounts(taskId);
    db.update(archiveJobs)
      .set({
        status: nextStatus,
        stageDetail: errText,
        checkpointStage: nextStatus === "waiting" ? "validating" : "failed",
        waitingReason:
          nextStatus === "waiting"
            ? (validation.pendingConfirmation?.kind ?? "confirmation_required")
            : null,
        impactPlanJson: validation.impactPlan ?? null,
        pendingConfirmationJson: validation.pendingConfirmation ?? null,
        errorMessage: nextStatus === "failed" ? errText : null,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
        completedAt: nextStatus === "failed" ? now : null,
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    appendArchiveJobEvent(taskId, nextStatus === "waiting" ? "waiting" : "failed", {
      taskId,
      status: nextStatus,
      message: errText,
      errors: validation.errors,
      waitingReason: validation.pendingConfirmation?.kind ?? null,
      groupCounts,
    });
    return { ok: false, status: nextStatus === "waiting" ? 202 : 422, error: errText };
  }

  if (validation.mode === "no-op") {
    applyNoOpDecision({
      taskId,
      projectId: project.id,
      materialId: primaryMaterialId,
      impactPlan: validation.impactPlan,
      assistantSummary: validation.assistantSummary,
      operator: confirmation?.operator ?? null,
    });
    const success = listArchiveJobEvents(taskId, 0).find(
      (event) => event.eventType === "succeeded",
    );
    if (success) dispatchEventToListeners(success);
    cleanupJobStagingUploads(taskId);
    return { ok: true };
  }

  if (validation.mode === "link-only") {
    applyLinkOnlyDecision({
      taskId,
      projectId: project.id,
      materialId: primaryMaterialId,
      impactPlan: validation.impactPlan,
      linkUpdates: validation.linkUpdates,
      personEvidenceUpdates: validation.personEvidenceUpdates,
      assistantSummary: validation.assistantSummary,
      operator: confirmation?.operator ?? null,
      pendingConfirmation: validation.pendingConfirmation,
      waitingReason: validation.waitingReason,
    });
    const allEvs = listArchiveJobEvents(taskId, 0);
    const terminalEv =
      allEvs.find((event) => event.eventType === "succeeded") ??
      [...allEvs].reverse().find((event) => event.eventType === "waiting");
    if (terminalEv) dispatchEventToListeners(terminalEv);
    cleanupJobStagingUploads(taskId);
    return { ok: true };
  }

  db.update(archiveJobs)
    .set({
      status: "publishing",
      stageDetail: "正在保存并更新档案",
      checkpointStage: "publishing",
      impactPlanJson: validation.impactPlan,
      pendingConfirmationJson: null,
      waitingReason: null,
      updatedAt: Date.now(),
    })
    .where(eq(archiveJobs.id, taskId))
    .run();
  appendArchiveJobEvent(taskId, "stage", {
    taskId,
    status: "publishing",
    stage: "publishing",
    message: "正在保存更新并切换最新档案",
  });

  const publishRes = publishArchiveCandidate(validation.candidate, {
    crashPoint: params.crashPoint,
  });

  if (!publishRes.ok) {
    const now = Date.now();
    const nextStatus = publishRes.conflict ? "waiting" : "failed";
    db.update(archiveJobs)
      .set({
        status: nextStatus,
        stageDetail: publishRes.error ?? "发布校验失败",
        waitingReason: publishRes.conflict ? "revision_conflict" : null,
        errorMessage: publishRes.error ?? "发布校验失败",
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
        completedAt: nextStatus === "failed" ? now : null,
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    appendArchiveJobEvent(taskId, nextStatus === "waiting" ? "waiting" : "failed", {
      taskId,
      status: nextStatus,
      conflict: Boolean(publishRes.conflict),
      httpStatus: publishRes.status,
      message: publishRes.error ?? "发布失败",
    });
    return {
      ok: false,
      conflict: publishRes.conflict,
      status: publishRes.status,
      error: publishRes.error,
    };
  }

  cleanupJobStagingUploads(taskId);
  return { ok: true };
}

export async function processArchiveJob(
  taskId: string,
  options?: {
    crashPoint?: PublishCrashPoint;
    llmOverride?: Partial<RuntimeLlmSettings>;
    zipBudget?: ZipBudgetOptions;
  },
): Promise<ArchiveJobItem | null> {
  const claimed = claimJobForProcessing(taskId);
  if (!claimed) {
    const existing = db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get();
    return existing ? toJobItem(existing) : null;
  }

  const llmOverride = options?.llmOverride ?? transientLlmOverrides.get(taskId);
  let keepTransientOverride = false;

  try {
    const project = db.select().from(projects).where(eq(projects.id, claimed.projectId)).get();
    if (!project) {
      const now = Date.now();
      db.update(archiveJobs)
        .set({
          status: "failed",
          stageDetail: "关联项目不存在",
          errorMessage: "关联项目不存在",
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: now,
          completedAt: now,
        })
        .where(eq(archiveJobs.id, taskId))
        .run();
      appendArchiveJobEvent(taskId, "failed", {
        taskId,
        status: "failed",
        message: "关联项目不存在",
      });
      return getArchiveJob(claimed.projectId, taskId);
    }

    appendArchiveJobEvent(taskId, "stage", {
      taskId,
      status: "parsing",
      stage: "parsing",
      message: "正在检查附件并读取原件",
    });

    const parseRes = await parsePendingAttachmentsForJob(claimed, options?.zipBudget);
    if (isJobCancelled(taskId)) {
      return getArchiveJob(project.id, taskId);
    }
    if (!parseRes.ok) {
      const now = Date.now();
      const errText = parseRes.failedErrors.join("；");
      db.update(archiveJobs)
        .set({
          status: "waiting",
          stageDetail: errText,
          checkpointStage: "parsing",
          waitingReason: "attachment_parse_failed",
          errorMessage: errText,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: now,
        })
        .where(eq(archiveJobs.id, taskId))
        .run();
      appendArchiveJobEvent(taskId, "waiting", {
        taskId,
        status: "waiting",
        waitingReason: "attachment_parse_failed",
        errors: parseRes.failedErrors,
        message: errText,
      });
      return getArchiveJob(project.id, taskId);
    }

    const materialIds = parseRes.materialIds;
    const materials: MaterialRow[] = [];
    for (const mid of materialIds) {
      const mat = db
        .select()
        .from(sourceMaterials)
        .where(and(eq(sourceMaterials.id, mid), eq(sourceMaterials.projectId, project.id)))
        .get();
      if (mat) materials.push(mat);
    }
    const primaryMaterial = materials[0];
    if (!primaryMaterial) {
      const now = Date.now();
      db.update(archiveJobs)
        .set({
          status: "failed",
          stageDetail: "关联只读原件不存在",
          errorMessage: "关联只读原件不存在",
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: now,
          completedAt: now,
        })
        .where(eq(archiveJobs.id, taskId))
        .run();
      appendArchiveJobEvent(taskId, "failed", {
        taskId,
        status: "failed",
        message: "关联只读原件不存在",
      });
      return getArchiveJob(project.id, taskId);
    }

    refreshJobLease(taskId);
    const refreshedJob = db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get();
    const checkpoint = (refreshedJob?.checkpointDataJson ?? null) as JobCheckpointData | null;
    const hasReusableExtraction =
      Boolean(checkpoint?.extracted) &&
      checkpoint?.inputFingerprint === refreshedJob?.inputFingerprint &&
      Boolean(checkpoint?.modelName);

    let extractedOutput: ArchiveExtractionOutput;
    let modelName: string;
    let addedModelCalls = 0;

    if (hasReusableExtraction && checkpoint?.extracted && checkpoint.modelName) {
      extractedOutput = checkpoint.extracted;
      modelName = checkpoint.modelName;
      appendToolSummary(taskId, {
        step: "planning",
        toolName: "reuse_checkpoint_extraction",
        inputFingerprint: refreshedJob?.inputFingerprint ?? "",
        resultSummary: "内容没变，直接复用上次整理结果（未重新调模型）",
        timestamp: Date.now(),
      });
    } else {
      db.update(archiveJobs)
        .set({
          status: "planning",
          stageDetail: "正在整理人物和关键事实",
          checkpointStage: "planning",
          waitingReason: null,
          errorMessage: null,
          updatedAt: Date.now(),
        })
        .where(eq(archiveJobs.id, taskId))
        .run();
      appendArchiveJobEvent(taskId, "stage", {
        taskId,
        status: "planning",
        stage: "planning",
        message: `正在从 ${materials.length} 份材料里整理人物关系和关键事实`,
      });

      const existingMaterials = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, project.id))
        .orderBy(asc(sourceMaterials.sortOrder))
        .all();

      const extracted = await runArchiveExtractionAgent({
        project,
        material: primaryMaterial,
        materials,
        supplementNote: refreshedJob?.supplementNote ?? null,
        existingMaterials,
        llmOverride,
        onTrace: (ev) => {
          if (ev.type === "tool_call" || ev.type === "tool_result") {
            appendArchiveJobEvent(taskId, ev.type, {
              taskId,
              toolName: ev.toolName,
              summary: ev.summary,
            });
          }
        },
      });

      if (isJobCancelled(taskId)) {
        return getArchiveJob(project.id, taskId);
      }

      if (extracted.waitingReason === "missing_api_key") {
        const now = Date.now();
        const reasonText = extracted.output.reason || "未检测到模型 API Key，已挂起等待配置后继续";
        db.update(archiveJobs)
          .set({
            status: "waiting",
            stageDetail: reasonText,
            checkpointStage: "planning",
            waitingReason: "missing_api_key",
            modelName: extracted.modelName,
            modelCalls: claimed.modelCalls,
            errorMessage: null,
            leaseOwner: null,
            leaseExpiresAt: null,
            updatedAt: now,
          })
          .where(eq(archiveJobs.id, taskId))
          .run();
        appendArchiveJobEvent(taskId, "waiting", {
          taskId,
          status: "waiting",
          waitingReason: "missing_api_key",
          message: reasonText,
        });
        return getArchiveJob(project.id, taskId);
      }

      extractedOutput = extracted.output;
      modelName = extracted.modelName;
      addedModelCalls = extracted.modelCalls;

      db.update(archiveJobs)
        .set({
          modelName,
          modelCalls: claimed.modelCalls + addedModelCalls,
          checkpointDataJson: {
            inputFingerprint: refreshedJob?.inputFingerprint ?? undefined,
            extracted: extractedOutput,
            modelName,
            modelCalls: claimed.modelCalls + addedModelCalls,
          } as unknown as Record<string, unknown>,
          updatedAt: Date.now(),
        })
        .where(eq(archiveJobs.id, taskId))
        .run();

      appendToolSummary(taskId, {
        step: "planning",
        toolName: "commit_archive_extraction",
        inputFingerprint: refreshedJob?.inputFingerprint ?? "",
        resultSummary: `提取 ${extractedOutput.facts.length} 条事实与 ${extractedOutput.people.length} 位人物`,
        timestamp: Date.now(),
      });
    }

    const baseRevisionId = getProjectCurrentRevisionId(project.id);
    db.update(archiveJobs)
      .set({ baseRevisionId, updatedAt: Date.now() })
      .where(eq(archiveJobs.id, taskId))
      .run();

    executeValidationAndPublish({
      taskId,
      project,
      materialIds,
      modelName,
      extraction: extractedOutput,
      baseRevisionId,
      crashPoint: options?.crashPoint,
    });

    return getArchiveJob(project.id, taskId);
  } catch (err) {
    if (err instanceof SimulatedPublishCrashError) {
      throw err;
    }
    const now = Date.now();
    const classified = classifyArchiveError(err);
    const currentJob = db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get();
    const maxAttempts = currentJob?.maxAttempts ?? claimed.maxAttempts ?? 3;
    const attempts = currentJob?.attempts ?? claimed.attempts;

    if (classified.kind === "auth") {
      db.update(archiveJobs)
        .set({
          status: "waiting",
          stageDetail: `模型 API Key 校验失败，请更新后继续：${classified.message}`,
          checkpointStage: "planning",
          waitingReason: "invalid_api_key",
          errorMessage: classified.message,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: now,
        })
        .where(eq(archiveJobs.id, taskId))
        .run();
      appendArchiveJobEvent(taskId, "waiting", {
        taskId,
        status: "waiting",
        waitingReason: "invalid_api_key",
        message: classified.message,
      });
      return getArchiveJob(claimed.projectId, taskId);
    }

    if (classified.kind === "transient" && attempts < maxAttempts) {
      const backoffMs = computeBackoffMs(attempts);
      const nextRunAt = now + backoffMs;
      keepTransientOverride = true;
      db.update(archiveJobs)
        .set({
          status: "queued",
          stageDetail: `模型或网络波动，${backoffMs}ms 后自动重试（第 ${attempts}/${maxAttempts} 次）`,
          checkpointStage: "planning",
          waitingReason: null,
          errorMessage: classified.message,
          nextRunAt,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: now,
        })
        .where(eq(archiveJobs.id, taskId))
        .run();
      appendArchiveJobEvent(taskId, "retrying", {
        taskId,
        status: "queued",
        attempts,
        maxAttempts,
        nextRunAt,
        backoffMs,
        message: classified.message,
      });
      if (process.env.ARCHIVE_WORKER_AUTOSTART !== "0") {
        scheduleRetryWakeup(backoffMs);
      }
      return getArchiveJob(claimed.projectId, taskId);
    }

    db.update(archiveJobs)
      .set({
        status: "failed",
        stageDetail: classified.message,
        errorMessage: classified.message,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
        completedAt: now,
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    appendArchiveJobEvent(taskId, "failed", {
      taskId,
      status: "failed",
      message: classified.message,
    });
    return getArchiveJob(claimed.projectId, taskId);
  } finally {
    if (!keepTransientOverride) {
      transientLlmOverrides.delete(taskId);
    }
  }
}

export function retryArchiveJob(
  projectId: string,
  taskId: string,
  options?: {
    replaceAttachments?: Array<{
      attachmentId: string;
      fileName: string;
      mimeType?: string;
      buffer: Buffer;
    }>;
    skipFailedAttachments?: boolean;
    llmOverride?: Partial<RuntimeLlmSettings>;
    autoSchedule?: boolean;
  },
): { ok: boolean; status: number; error?: string; job?: ArchiveJobItem } {
  const job = db
    .select()
    .from(archiveJobs)
    .where(and(eq(archiveJobs.id, taskId), eq(archiveJobs.projectId, projectId)))
    .get();
  if (!job) {
    return { ok: false, status: 404, error: "任务不存在" };
  }
  if (job.status === "succeeded" || job.status === "cancelled") {
    return { ok: false, status: 409, error: `任务处于终态（${job.status}），无法重试` };
  }

  const now = Date.now();
  let inputChanged = false;

  if (options?.replaceAttachments && options.replaceAttachments.length > 0) {
    for (const rep of options.replaceAttachments) {
      const att = db
        .select()
        .from(archiveJobAttachments)
        .where(
          and(
            eq(archiveJobAttachments.id, rep.attachmentId),
            eq(archiveJobAttachments.taskId, taskId),
          ),
        )
        .get();
      if (!att) continue;
      const target = computeStagingUploadPath(taskId, att.id, rep.fileName);
      writeFileDurableSync(target.fullPath, rep.buffer, 0o644);
      db.update(archiveJobAttachments)
        .set({
          fileName: rep.fileName,
          mimeType: rep.mimeType?.trim() || att.mimeType,
          byteSize: rep.buffer.byteLength,
          stagingPath: target.relPath,
          contentHash: sha256Hex(rep.buffer),
          status: "queued",
          errorMessage: null,
          updatedAt: now,
        })
        .where(eq(archiveJobAttachments.id, att.id))
        .run();
      inputChanged = true;
    }
  }

  if (options?.skipFailedAttachments) {
    const failedAtts = db
      .select()
      .from(archiveJobAttachments)
      .where(
        and(eq(archiveJobAttachments.taskId, taskId), eq(archiveJobAttachments.status, "failed")),
      )
      .all();
    for (const att of failedAtts) {
      db.update(archiveJobAttachments)
        .set({
          status: "skipped",
          updatedAt: now,
        })
        .where(eq(archiveJobAttachments.id, att.id))
        .run();
      inputChanged = true;
    }
  } else {
    const failedAtts = db
      .select()
      .from(archiveJobAttachments)
      .where(
        and(eq(archiveJobAttachments.taskId, taskId), eq(archiveJobAttachments.status, "failed")),
      )
      .all();
    for (const att of failedAtts) {
      if (att.stagingPath) {
        db.update(archiveJobAttachments)
          .set({ status: "queued", errorMessage: null, updatedAt: now })
          .where(eq(archiveJobAttachments.id, att.id))
          .run();
      }
    }
  }

  const allEvidence = db
    .select()
    .from(archiveJobAttachments)
    .where(
      and(
        eq(archiveJobAttachments.taskId, taskId),
        eq(archiveJobAttachments.sourceKind, "evidence"),
      ),
    )
    .all();
  const nextFingerprint = inputChanged
    ? computeInputFingerprint({
        textHash: job.inputText ? sha256Hex(job.inputText) : null,
        uploadHashes: allEvidence
          .filter((a) => a.sourceType === "upload" && a.status !== "skipped")
          .map((a) => ({ fileName: a.fileName, hash: a.contentHash ?? "" })),
        supplementNote: job.supplementNote ?? null,
      })
    : job.inputFingerprint;

  db.update(archiveJobs)
    .set({
      status: "queued",
      stageDetail: "已重新排队，之前读好的附件不用重来",
      waitingReason: null,
      errorMessage: null,
      nextRunAt: null,
      inputFingerprint: nextFingerprint,
      checkpointDataJson: inputChanged
        ? { inputFingerprint: nextFingerprint }
        : job.checkpointDataJson,
      maxAttempts: Math.max(job.maxAttempts, job.attempts + 1),
      leaseOwner: null,
      leaseExpiresAt: null,
      completedAt: null,
      updatedAt: now,
    })
    .where(eq(archiveJobs.id, taskId))
    .run();

  setTransientOverride(taskId, options?.llmOverride);
  appendArchiveJobEvent(taskId, "retrying", {
    taskId,
    status: "queued",
    skipFailedAttachments: Boolean(options?.skipFailedAttachments),
    message: "任务已重新入队重试",
  });

  const shouldAutoSchedule = options?.autoSchedule ?? process.env.ARCHIVE_WORKER_AUTOSTART !== "0";
  if (shouldAutoSchedule) {
    scheduleArchiveWorker();
  }

  return { ok: true, status: 202, job: getArchiveJob(projectId, taskId) ?? undefined };
}

export function resumeArchiveJob(
  projectId: string,
  taskId: string,
  options?: {
    llmOverride?: Partial<RuntimeLlmSettings>;
    autoSchedule?: boolean;
  },
): { ok: boolean; status: number; error?: string; job?: ArchiveJobItem } {
  const job = db
    .select()
    .from(archiveJobs)
    .where(and(eq(archiveJobs.id, taskId), eq(archiveJobs.projectId, projectId)))
    .get();
  if (!job) {
    return { ok: false, status: 404, error: "任务不存在" };
  }
  if (job.status === "succeeded" || job.status === "cancelled") {
    return { ok: false, status: 409, error: `任务处于终态（${job.status}），无法恢复` };
  }

  const now = Date.now();
  db.update(archiveJobs)
    .set({
      status: "queued",
      stageDetail: "已恢复，接着上次进度继续整理",
      waitingReason: null,
      errorMessage: null,
      nextRunAt: null,
      maxAttempts: Math.max(job.maxAttempts, job.attempts + 1),
      leaseOwner: null,
      leaseExpiresAt: null,
      updatedAt: now,
    })
    .where(eq(archiveJobs.id, taskId))
    .run();

  setTransientOverride(taskId, options?.llmOverride);
  appendArchiveJobEvent(taskId, "stage", {
    taskId,
    status: "queued",
    stage: job.checkpointStage ?? "planning",
    message: "任务已恢复，从检查点继续",
  });

  const shouldAutoSchedule = options?.autoSchedule ?? process.env.ARCHIVE_WORKER_AUTOSTART !== "0";
  if (shouldAutoSchedule) {
    scheduleArchiveWorker();
  }

  return { ok: true, status: 202, job: getArchiveJob(projectId, taskId) ?? undefined };
}

export function cancelArchiveJob(
  projectId: string,
  taskId: string,
): {
  ok: boolean;
  status: number;
  alreadyCompleted?: boolean;
  error?: string;
  job?: ArchiveJobItem;
} {
  const job = db
    .select()
    .from(archiveJobs)
    .where(and(eq(archiveJobs.id, taskId), eq(archiveJobs.projectId, projectId)))
    .get();
  if (!job) {
    return { ok: false, status: 404, error: "任务不存在" };
  }

  const committedRev = db
    .select()
    .from(vaultPublishRevisions)
    .where(eq(vaultPublishRevisions.taskId, taskId))
    .all()
    .find((r) => r.status === "committed" || r.status === "notified");

  if (job.status === "succeeded" || committedRev) {
    return {
      ok: true,
      status: 200,
      alreadyCompleted: true,
      job: getArchiveJob(projectId, taskId) ?? undefined,
    };
  }

  const now = Date.now();
  db.update(archiveJobs)
    .set({
      status: "cancelled",
      stageDetail: "任务已取消，已清理临时文件，原来的档案没动",
      waitingReason: null,
      pendingConfirmationJson: null,
      leaseOwner: null,
      leaseExpiresAt: null,
      nextRunAt: null,
      completedAt: now,
      updatedAt: now,
    })
    .where(eq(archiveJobs.id, taskId))
    .run();

  transientLlmOverrides.delete(taskId);
  cleanupJobStagingUploads(taskId);

  const attachedIds = new Set<string>(job.materialIdsJson);
  if (job.materialId && !job.materialId.startsWith("mat-pending-")) {
    attachedIds.add(job.materialId);
  }
  for (const att of db
    .select({ materialId: archiveJobAttachments.materialId })
    .from(archiveJobAttachments)
    .where(eq(archiveJobAttachments.taskId, taskId))
    .all()) {
    if (att.materialId) attachedIds.add(att.materialId);
  }
  for (const mid of attachedIds) {
    removeUnpublishedMaterialIfOrphan(projectId, mid, taskId);
  }

  appendArchiveJobEvent(taskId, "cancelled", {
    taskId,
    status: "cancelled",
    message: "任务已取消并清理未引用临时材料",
  });

  return {
    ok: true,
    status: 200,
    alreadyCompleted: false,
    job: getArchiveJob(projectId, taskId) ?? undefined,
  };
}

export function confirmArchiveJob(
  projectId: string,
  taskId: string,
  input: ConfirmArchiveJobInput,
): {
  ok: boolean;
  status: number;
  conflict?: boolean;
  error?: string;
  job?: ArchiveJobItem;
} {
  const job = db
    .select()
    .from(archiveJobs)
    .where(and(eq(archiveJobs.id, taskId), eq(archiveJobs.projectId, projectId)))
    .get();
  if (!job) {
    return { ok: false, status: 404, error: "任务不存在" };
  }
  if (job.status !== "waiting") {
    return { ok: false, status: 409, error: `任务当前状态为 ${job.status}，无法执行确认裁决` };
  }

  const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
  if (!project) {
    return { ok: false, status: 404, error: "项目不存在" };
  }

  const currentRevId = getProjectCurrentRevisionId(projectId);
  const checkpoint = (job.checkpointDataJson ?? null) as JobCheckpointData | null;
  const materialIds = job.materialIdsJson.length > 0 ? job.materialIdsJson : [job.materialId];

  if (input.expectedBaseRevisionId !== currentRevId) {
    let refreshedPlan = job.impactPlanJson ?? null;
    let refreshedPending = job.pendingConfirmationJson ?? null;
    if (checkpoint?.extracted && checkpoint.modelName) {
      const replan = validateAndPlanPublishCandidate({
        project,
        taskId,
        materialId: materialIds[0] as string,
        materialIds,
        modelName: checkpoint.modelName,
        extraction: checkpoint.extracted,
        baseRevisionId: currentRevId,
      });
      if (replan.impactPlan) refreshedPlan = replan.impactPlan;
      if (!replan.ok && replan.pendingConfirmation !== undefined) {
        refreshedPending = replan.pendingConfirmation;
      }
    }
    db.update(archiveJobs)
      .set({
        baseRevisionId: currentRevId,
        impactPlanJson: refreshedPlan,
        pendingConfirmationJson: refreshedPending,
        stageDetail: "档案刚有新变化，请核对最新影响后再确认",
        updatedAt: Date.now(),
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    return {
      ok: false,
      status: 409,
      conflict: true,
      error: `确认基线已过期：期望 ${input.expectedBaseRevisionId ?? "none"}，当前为 ${currentRevId ?? "none"}`,
      job: getArchiveJob(projectId, taskId) ?? undefined,
    };
  }

  if (input.action === "reject") {
    recordArchiveDecision({
      taskId,
      projectId,
      baseRevisionId: currentRevId,
      decision: "defer",
      reason: input.reason || "用户拒绝本次归档",
      targets: (job.impactPlanJson?.targets ?? []) as unknown as Array<Record<string, unknown>>,
      operator: input.operator || "local-user",
      userAction: "reject",
    });
    const cancelRes = cancelArchiveJob(projectId, taskId);
    return {
      ok: cancelRes.ok,
      status: cancelRes.status,
      error: cancelRes.error,
      job: cancelRes.job,
    };
  }

  if (input.action === "supplement") {
    const supplementText = normalizeRawText(input.supplementText ?? "").trim();
    if (!supplementText) {
      return { ok: false, status: 400, error: "补充说明内容不能为空" };
    }
    const mergedSupplement = job.supplementNote
      ? `${job.supplementNote}\n${supplementText}`
      : supplementText;
    const now = Date.now();
    const attCount = db
      .select({ id: archiveJobAttachments.id })
      .from(archiveJobAttachments)
      .where(eq(archiveJobAttachments.taskId, taskId))
      .all().length;
    db.insert(archiveJobAttachments)
      .values({
        id: `att-${crypto.randomUUID().slice(0, 10)}`,
        taskId,
        projectId,
        ordinal: attCount,
        sourceKind: "supplement",
        sourceType: "paste",
        fileName: "确认补充说明.txt",
        mimeType: "text/plain; charset=utf-8",
        byteSize: Buffer.byteLength(supplementText, "utf8"),
        stagingPath: null,
        contentHash: sha256Hex(supplementText),
        materialId: null,
        parsedMetaJson: null,
        status: "parsed",
        charCount: supplementText.length,
        parseVersion: 1,
        errorMessage: null,
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const nextFingerprint = computeInputFingerprint({
      textHash: job.inputText ? sha256Hex(job.inputText) : null,
      uploadHashes: db
        .select()
        .from(archiveJobAttachments)
        .where(
          and(
            eq(archiveJobAttachments.taskId, taskId),
            eq(archiveJobAttachments.sourceKind, "evidence"),
            eq(archiveJobAttachments.sourceType, "upload"),
          ),
        )
        .all()
        .filter((a) => a.status !== "skipped")
        .map((a) => ({ fileName: a.fileName, hash: a.contentHash ?? "" })),
      supplementNote: mergedSupplement,
    });

    db.update(archiveJobs)
      .set({
        supplementNote: mergedSupplement,
        inputFingerprint: nextFingerprint,
        checkpointDataJson: { inputFingerprint: nextFingerprint },
        status: "queued",
        waitingReason: null,
        pendingConfirmationJson: null,
        stageDetail: "已收到补充说明，重新规划归档",
        updatedAt: now,
      })
      .where(eq(archiveJobs.id, taskId))
      .run();

    appendArchiveJobEvent(taskId, "confirmed", {
      taskId,
      action: "supplement",
      operator: input.operator || "local-user",
      message: "已补充说明，重新进入规划队列",
    });

    if (process.env.ARCHIVE_WORKER_AUTOSTART !== "0") {
      scheduleArchiveWorker();
    }
    return { ok: true, status: 202, job: getArchiveJob(projectId, taskId) ?? undefined };
  }

  if (!checkpoint?.extracted || !checkpoint.modelName) {
    return { ok: false, status: 409, error: "缺少可确认的提取结果，请先重试任务" };
  }

  appendArchiveJobEvent(taskId, "confirmed", {
    taskId,
    action: input.action,
    selectedCandidateId: input.selectedCandidateId ?? null,
    operator: input.operator || "local-user",
    message: `已按你的选择处理：${input.action}`,
  });

  const confirmation: ConfirmationResolution = {
    action: input.action,
    selectedCandidateId: input.selectedCandidateId,
    keepFactIndices: input.keepFactIndices,
    operator: input.operator || "local-user",
    reason: input.reason || `用户确认裁决（${input.action}）`,
  };

  const execRes = executeValidationAndPublish({
    taskId,
    project,
    materialIds,
    modelName: checkpoint.modelName,
    extraction: checkpoint.extracted,
    baseRevisionId: currentRevId,
    confirmation,
  });

  const updatedJob = getArchiveJob(projectId, taskId) ?? undefined;
  if (!execRes.ok) {
    return {
      ok: false,
      status: execRes.status ?? 422,
      conflict: execRes.conflict,
      error: execRes.error,
      job: updatedJob,
    };
  }
  return { ok: true, status: 200, job: updatedJob };
}

export async function takeoverExpiredArchiveJobs(): Promise<{
  recoveredPublications: ReturnType<typeof recoverPendingPublications>;
  takenOverTaskIds: string[];
}> {
  const recoveredPublications = recoverPendingPublications();
  const now = Date.now();
  const expired = db
    .select({ id: archiveJobs.id })
    .from(archiveJobs)
    .where(gt(archiveJobs.leaseExpiresAt, 0))
    .all()
    .map((r) => db.select().from(archiveJobs).where(eq(archiveJobs.id, r.id)).get())
    .filter((j): j is ArchiveJobRow => {
      if (!j || j.leaseExpiresAt === null || j.leaseExpiresAt >= now) return false;
      return ["parsing", "planning", "validating", "publishing"].includes(j.status);
    });

  const takenOverTaskIds: string[] = [];
  for (const job of expired) {
    const processed = await processArchiveJob(job.id);
    if (processed) {
      takenOverTaskIds.push(job.id);
    }
  }
  return { recoveredPublications, takenOverTaskIds };
}

function scheduleRetryWakeup(delayMs: number): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  retryTimer = setTimeout(
    () => {
      retryTimer = null;
      scheduleArchiveWorker();
    },
    Math.max(10, delayMs),
  );
}

async function drainArchiveQueue(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (true) {
      const now = Date.now();
      const queuedRows = db
        .select({
          id: archiveJobs.id,
          nextRunAt: archiveJobs.nextRunAt,
          createdAt: archiveJobs.createdAt,
        })
        .from(archiveJobs)
        .where(eq(archiveJobs.status, "queued"))
        .orderBy(asc(archiveJobs.createdAt))
        .all();
      const ready = queuedRows.find((r) => r.nextRunAt === null || r.nextRunAt <= now);
      if (!ready) {
        const soonestFuture = queuedRows
          .map((r) => r.nextRunAt)
          .filter((t): t is number => t !== null && t > now)
          .sort((a, b) => a - b)[0];
        if (soonestFuture !== undefined) {
          scheduleRetryWakeup(soonestFuture - now);
        }
        break;
      }
      try {
        await processArchiveJob(ready.id);
      } catch {}
    }
  } finally {
    workerRunning = false;
    workerScheduled = false;
    const resolvers = workerIdleResolvers;
    workerIdleResolvers = [];
    for (const resolve of resolvers) {
      resolve();
    }
  }
}

export function scheduleArchiveWorker(): void {
  if (workerRunning || workerScheduled) return;
  workerScheduled = true;
  setImmediate(() => {
    void drainArchiveQueue();
  });
}

export function waitForArchiveWorkerIdle(): Promise<void> {
  if (!workerRunning && !workerScheduled) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    workerIdleResolvers.push(resolve);
  });
}

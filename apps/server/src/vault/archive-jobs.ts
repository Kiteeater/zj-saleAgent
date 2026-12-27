import crypto from "node:crypto";
import type {
  ArchiveJobEventItem,
  ArchiveJobEventType,
  ArchiveJobItem,
  ChatMessage,
} from "@cangting/shared";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import { runArchiveExtractionAgent } from "../agent/archive-extractor.js";
import type { RuntimeLlmSettings } from "../agent/harness-runner.js";
import { db, sqlite } from "../db/index.js";
import {
  type ArchiveJobEventRow,
  type ArchiveJobRow,
  type MaterialRow,
  archiveJobEvents,
  archiveJobs,
  chatMessages,
  projects,
  rawMaterials,
  sourceMaterials,
} from "../db/schema.js";
import { parseRawTextImport } from "./file-parser.js";
import {
  type PublishCrashPoint,
  SimulatedPublishCrashError,
  getProjectCurrentRevisionId,
  normalizeRawText,
  persistRawTextToDisk,
  publishArchiveCandidate,
  registerPublishEventListener,
  removeRawFileBestEffort,
  sha256Hex,
  validateAndBuildPublishCandidate,
} from "./publish-service.js";

type JobEventListener = (event: ArchiveJobEventItem) => void;

const taskListeners = new Map<string, Set<JobEventListener>>();
const transientLlmOverrides = new Map<string, Partial<RuntimeLlmSettings>>();
const WORKER_LEASE_OWNER = `worker-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
const LEASE_TTL_MS = 120_000;

let workerRunning = false;
let workerScheduled = false;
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

function toJobItem(row: ArchiveJobRow): ArchiveJobItem {
  return {
    id: row.id,
    projectId: row.projectId,
    idempotencyKey: row.idempotencyKey,
    contentHash: row.contentHash,
    materialId: row.materialId,
    userMessageId: row.userMessageId,
    assistantMessageId: row.assistantMessageId,
    status: row.status,
    stageDetail: row.stageDetail,
    baseRevisionId: row.baseRevisionId,
    publishedRevisionId: row.publishedRevisionId,
    modelName: row.modelName,
    modelCalls: row.modelCalls,
    attempts: row.attempts,
    errorMessage: row.errorMessage,
    resultSummary: row.resultSummary,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
  };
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
    const res = db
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
    return res;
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

export function submitArchiveJob(params: {
  projectId: string;
  message: string;
  idempotencyKey?: string;
  fileName?: string;
  sourceType?: "paste" | "upload";
  llmOverride?: Partial<RuntimeLlmSettings>;
  autoSchedule?: boolean;
}): SubmitArchiveJobResult {
  const project = db.select().from(projects).where(eq(projects.id, params.projectId)).get();
  if (!project) {
    throw new Error("项目不存在");
  }

  const normalizedInput = normalizeRawText(params.message).trim();
  if (!normalizedInput) {
    throw new Error("提交的原话内容不能为空");
  }

  const idempotencyKey = params.idempotencyKey?.trim() || null;
  const contentHash = sha256Hex(normalizedInput);

  const preExisting = findExistingJobForSubmission(project.id, idempotencyKey, contentHash);
  if (preExisting) {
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

  const materialId = `mat-raw-${crypto.randomUUID().slice(0, 8)}`;
  const taskId = `task-${crypto.randomUUID().slice(0, 10)}`;
  const userMessageId = `msg-u-${crypto.randomUUID().slice(0, 8)}`;
  const fileName = params.fileName?.trim() || "聊天原话粘贴.txt";
  const parsed = parseRawTextImport({ rawText: normalizedInput, fileName });

  const persistedRaw = persistRawTextToDisk({
    project,
    materialId,
    rawText: normalizedInput,
    fileName,
  });

  const now = Date.now();
  let createdOrExisting: {
    deduplicated: boolean;
    job: ArchiveJobRow;
    userMessage: ChatMessage | null;
  };

  try {
    createdOrExisting = sqlite.transaction(() => {
      const raceExisting = findExistingJobForSubmission(
        project.id,
        idempotencyKey,
        persistedRaw.contentHash,
      );
      if (raceExisting) {
        const msg =
          db
            .select()
            .from(chatMessages)
            .where(eq(chatMessages.id, raceExisting.userMessageId))
            .get() ?? null;
        return { deduplicated: true, job: raceExisting, userMessage: msg };
      }

      const existingCount = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, project.id))
        .all().length;

      const matRow: MaterialRow = {
        id: materialId,
        projectId: project.id,
        type: parsed.inferredType,
        title: parsed.inferredTitle,
        sourceAuthor: parsed.inferredAuthor,
        recordedAt: parsed.inferredRecordedAt,
        content: persistedRaw.normalizedText,
        isUserAdded: true,
        sortOrder: existingCount + 1,
        updatedAt: now,
      };
      db.insert(sourceMaterials).values(matRow).run();

      db.insert(rawMaterials)
        .values({
          materialId,
          projectId: project.id,
          contentHash: persistedRaw.contentHash,
          rawPath: persistedRaw.rawPath,
          sourceType: params.sourceType ?? "paste",
          fileName,
          mimeType: "text/plain; charset=utf-8",
          byteSize: persistedRaw.byteSize,
          parseVersion: 1,
          coordinateMap: persistedRaw.coordinateMap,
          linkedTaskId: taskId,
          readonly: true,
          createdAt: now,
        })
        .run();

      const userMsg: ChatMessage = {
        id: userMessageId,
        projectId: project.id,
        role: "user",
        mode: "ingest",
        content: persistedRaw.normalizedText,
        attachments: [
          {
            materialId,
            fileName,
            fileType: parsed.inferredType,
            charCount: persistedRaw.normalizedText.length,
          },
        ],
        traceEvents: [],
        updatedNotes: [],
        affectedPeople: [],
        runId: taskId,
        createdAt: now,
      };
      db.insert(chatMessages).values(userMsg).run();

      const baseRevisionId = getProjectCurrentRevisionId(project.id);
      const jobRow: ArchiveJobRow = {
        id: taskId,
        projectId: project.id,
        idempotencyKey,
        contentHash: persistedRaw.contentHash,
        materialId,
        userMessageId,
        assistantMessageId: null,
        status: "queued",
        stageDetail: "已保存只读原件，待整理",
        inputText: persistedRaw.normalizedText,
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

      db.insert(archiveJobEvents)
        .values({
          taskId,
          seq: 1,
          eventType: "queued",
          payload: {
            taskId,
            status: "queued",
            materialId,
            message: "已持久保存只读原件，进入后台待整理队列",
          },
          createdAt: now,
        })
        .run();

      return { deduplicated: false, job: jobRow, userMessage: userMsg };
    })();
  } catch (err) {
    removeRawFileBestEffort(persistedRaw.fullPath);
    throw err;
  }

  if (createdOrExisting.deduplicated) {
    removeRawFileBestEffort(persistedRaw.fullPath);
    return {
      taskId: createdOrExisting.job.id,
      materialId: createdOrExisting.job.materialId,
      deduplicated: true,
      job: toJobItem(createdOrExisting.job),
      userMessage: createdOrExisting.userMessage,
    };
  }

  if (params.llmOverride?.apiKey || params.llmOverride?.baseURL || params.llmOverride?.model) {
    transientLlmOverrides.set(taskId, {
      ...(params.llmOverride.apiKey ? { apiKey: params.llmOverride.apiKey } : {}),
      ...(params.llmOverride.baseURL ? { baseURL: params.llmOverride.baseURL } : {}),
      ...(params.llmOverride.model ? { model: params.llmOverride.model } : {}),
    });
  }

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
    materialId: createdOrExisting.job.materialId,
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
    const isClaimable =
      job.status === "queued" ||
      (job.leaseExpiresAt !== null &&
        job.leaseExpiresAt < now &&
        ["parsing", "planning", "validating", "publishing"].includes(job.status));
    if (!isClaimable) return null;

    db.update(archiveJobs)
      .set({
        status: "parsing",
        stageDetail: "正在读取原件并解析上下文",
        attempts: job.attempts + 1,
        leaseOwner: WORKER_LEASE_OWNER,
        leaseExpiresAt: now + LEASE_TTL_MS,
        updatedAt: now,
      })
      .where(eq(archiveJobs.id, taskId))
      .run();

    return db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get() ?? null;
  })();
}

export async function processArchiveJob(
  taskId: string,
  options?: {
    crashPoint?: PublishCrashPoint;
    llmOverride?: Partial<RuntimeLlmSettings>;
  },
): Promise<ArchiveJobItem | null> {
  const claimed = claimJobForProcessing(taskId);
  if (!claimed) {
    const existing = db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get();
    return existing ? toJobItem(existing) : null;
  }

  const llmOverride = options?.llmOverride ?? transientLlmOverrides.get(taskId);

  try {
    const project = db.select().from(projects).where(eq(projects.id, claimed.projectId)).get();
    const material = db
      .select()
      .from(sourceMaterials)
      .where(
        and(
          eq(sourceMaterials.id, claimed.materialId),
          eq(sourceMaterials.projectId, claimed.projectId),
        ),
      )
      .get();

    if (!project || !material) {
      const now = Date.now();
      db.update(archiveJobs)
        .set({
          status: "failed",
          stageDetail: "关联项目或只读原件不存在",
          errorMessage: "关联项目或只读原件不存在",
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
        message: "关联项目或只读原件不存在",
      });
      return getArchiveJob(claimed.projectId, taskId);
    }

    appendArchiveJobEvent(taskId, "stage", {
      taskId,
      status: "parsing",
      stage: "parsing",
      message: `已读取原件 ${material.id}，准备调用归档 Agent 提取人物与事实`,
    });

    db.update(archiveJobs)
      .set({
        status: "planning",
        stageDetail: "调用 Agent 提取人物与逐字证据事实",
        updatedAt: Date.now(),
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    appendArchiveJobEvent(taskId, "stage", {
      taskId,
      status: "planning",
      stage: "planning",
      message: "正在提取人物关系与可核实事实",
    });

    const existingMaterials = db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, project.id))
      .orderBy(asc(sourceMaterials.sortOrder))
      .all();

    const extracted = await runArchiveExtractionAgent({
      project,
      material,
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

    db.update(archiveJobs)
      .set({
        status: "validating",
        stageDetail: "正在执行逐字证据、链接、口径与基线校验",
        modelName: extracted.modelName,
        modelCalls: claimed.modelCalls + extracted.modelCalls,
        updatedAt: Date.now(),
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    appendArchiveJobEvent(taskId, "stage", {
      taskId,
      status: "validating",
      stage: "validating",
      message: "正在校验原句偏移、受众红线与版本基线",
    });

    const baseRevisionId = getProjectCurrentRevisionId(project.id);
    const validation = validateAndBuildPublishCandidate({
      project,
      taskId,
      materialId: material.id,
      modelName: extracted.modelName,
      extraction: extracted.output,
      baseRevisionId,
    });

    if (!validation.ok) {
      const now = Date.now();
      const nextStatus = validation.status === "waiting" ? "waiting" : "failed";
      const errText = validation.errors.join("；");
      db.update(archiveJobs)
        .set({
          status: nextStatus,
          stageDetail: errText,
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
      });
      return getArchiveJob(project.id, taskId);
    }

    db.update(archiveJobs)
      .set({
        status: "publishing",
        stageDetail: "正在原子写入不可变版本并切换指针",
        updatedAt: Date.now(),
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    appendArchiveJobEvent(taskId, "stage", {
      taskId,
      status: "publishing",
      stage: "publishing",
      message: "正在暂存版本清单并执行原子切换",
    });

    const publishRes = publishArchiveCandidate(validation.candidate, {
      crashPoint: options?.crashPoint,
    });

    if (!publishRes.ok) {
      const now = Date.now();
      const nextStatus = publishRes.conflict ? "waiting" : "failed";
      db.update(archiveJobs)
        .set({
          status: nextStatus,
          stageDetail: publishRes.error ?? "发布校验失败",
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
    }

    return getArchiveJob(project.id, taskId);
  } catch (err) {
    if (err instanceof SimulatedPublishCrashError) {
      throw err;
    }
    const now = Date.now();
    const message = err instanceof Error ? err.message : String(err);
    db.update(archiveJobs)
      .set({
        status: "failed",
        stageDetail: message,
        errorMessage: message,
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
      message,
    });
    return getArchiveJob(claimed.projectId, taskId);
  } finally {
    transientLlmOverrides.delete(taskId);
  }
}

async function drainArchiveQueue(): Promise<void> {
  if (workerRunning) return;
  workerRunning = true;
  try {
    while (true) {
      const next = db
        .select({ id: archiveJobs.id })
        .from(archiveJobs)
        .where(eq(archiveJobs.status, "queued"))
        .orderBy(asc(archiveJobs.createdAt))
        .limit(1)
        .get();
      if (!next) break;
      try {
        await processArchiveJob(next.id);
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

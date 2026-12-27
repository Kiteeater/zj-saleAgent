import type { ArchiveJobItem } from "@cangting/shared";
import { and, eq } from "drizzle-orm";
import type { RuntimeLlmSettings } from "../../agent/runtime/settings.js";
import { db } from "../../db/index.js";
import { archiveJobAttachments, archiveJobs } from "../../db/schema.js";
import { sha256Hex, writeFileDurableSync } from "../storage/files.js";
import { appendArchiveJobEvent } from "./events.js";
import { computeInputFingerprint } from "./fingerprint.js";
import { getArchiveJob } from "./queries.js";
import { setTransientOverride } from "./settings.js";
import { computeStagingUploadPath } from "./staging.js";
import { scheduleArchiveWorker } from "./worker.js";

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

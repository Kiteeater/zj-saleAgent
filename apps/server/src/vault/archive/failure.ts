import { eq } from "drizzle-orm";
import { classifyArchiveError } from "../../agent/agents/archive-extractor.js";
import { db } from "../../db/index.js";
import { type ArchiveJobRow, archiveJobs } from "../../db/schema.js";
import { SimulatedPublishCrashError } from "../publish/errors.js";
import { appendArchiveJobEvent } from "./events.js";

function computeBackoffMs(attempts: number): number {
  const rawEnv = process.env.ARCHIVE_RETRY_BACKOFF_MS?.trim();
  const baseEnv = rawEnv ? Number(rawEnv) : Number.NaN;
  const base = Number.isFinite(baseEnv) && baseEnv >= 0 ? baseEnv : 500;
  return base * 2 ** Math.max(0, attempts - 1);
}

export function handleJobFailure(claimed: ArchiveJobRow, err: unknown): number | null {
  const taskId = claimed.id;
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
    return null;
  }

  if (classified.kind === "transient" && attempts < maxAttempts) {
    const backoffMs = computeBackoffMs(attempts);
    const nextRunAt = now + backoffMs;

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
    return backoffMs;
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
  return null;
}

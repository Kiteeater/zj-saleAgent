import type { ArchiveJobItem } from "@cangting/shared";
import { asc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { archiveJobs } from "../../db/schema.js";
import { type ProcessingOptions, executeClaimedJob } from "./execute.js";
import { handleJobFailure } from "./failure.js";
import { claimJobForProcessing } from "./lease.js";
import { getArchiveJob, toJobItem } from "./queries.js";
import { clearTransientOverride } from "./settings.js";

let workerRunning = false;
let workerScheduled = false;
let retryTimer: NodeJS.Timeout | null = null;
let workerIdleResolvers: Array<() => void> = [];

export async function processArchiveJob(
  taskId: string,
  options?: ProcessingOptions,
): Promise<ArchiveJobItem | null> {
  const claimed = claimJobForProcessing(taskId);
  if (!claimed) {
    const existing = db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get();
    return existing ? toJobItem(existing) : null;
  }

  let keepTransientOverride = false;

  try {
    return await executeClaimedJob(claimed, options);
  } catch (err) {
    const backoffMs = handleJobFailure(claimed, err);
    if (backoffMs !== null) {
      keepTransientOverride = true;
      if (process.env.ARCHIVE_WORKER_AUTOSTART !== "0") {
        scheduleRetryWakeup(backoffMs);
      }
    }
    return getArchiveJob(claimed.projectId, taskId);
  } finally {
    if (!keepTransientOverride) {
      clearTransientOverride(taskId);
    }
  }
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

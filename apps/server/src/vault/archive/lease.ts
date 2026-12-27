import crypto from "node:crypto";
import { and, eq, gt, inArray, lt } from "drizzle-orm";
import { db, sqlite } from "../../db/index.js";
import { type ArchiveJobRow, archiveJobs } from "../../db/schema.js";

const WORKER_LEASE_OWNER = `worker-${process.pid}-${crypto.randomUUID().slice(0, 6)}`;
const LEASE_TTL_MS = 120_000;

const activeStatuses = ["parsing", "planning", "validating", "publishing"] as const;

export function listExpiredLeases(now: number) {
  return db
    .select({ id: archiveJobs.id })
    .from(archiveJobs)
    .where(
      and(
        gt(archiveJobs.leaseExpiresAt, 0),
        lt(archiveJobs.leaseExpiresAt, now),
        inArray(archiveJobs.status, [...activeStatuses]),
      ),
    )
    .all();
}

export function claimJobForProcessing(taskId: string): ArchiveJobRow | null {
  const now = Date.now();
  return sqlite.transaction(() => {
    const job = db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get();
    if (!job) return null;
    const isQueuedReady =
      job.status === "queued" && (job.nextRunAt === null || job.nextRunAt <= now);
    const isExpiredLease =
      job.leaseExpiresAt !== null &&
      job.leaseExpiresAt < now &&
      activeStatuses.some((status) => status === job.status);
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

export function refreshJobLease(taskId: string): void {
  const now = Date.now();
  db.update(archiveJobs)
    .set({
      leaseExpiresAt: now + LEASE_TTL_MS,
      updatedAt: now,
    })
    .where(and(eq(archiveJobs.id, taskId), eq(archiveJobs.leaseOwner, WORKER_LEASE_OWNER)))
    .run();
}

export function isJobCancelled(taskId: string): boolean {
  const row = db
    .select({ status: archiveJobs.status })
    .from(archiveJobs)
    .where(eq(archiveJobs.id, taskId))
    .get();
  return row?.status === "cancelled";
}

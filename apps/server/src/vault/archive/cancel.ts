import type { ArchiveJobItem } from "@cangting/shared";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { archiveJobAttachments, archiveJobs, vaultPublishRevisions } from "../../db/schema.js";
import { removeUnpublishedMaterialIfOrphan } from "../storage/materials.js";
import { appendArchiveJobEvent } from "./events.js";
import { getArchiveJob } from "./queries.js";
import { clearTransientOverride } from "./settings.js";
import { cleanupJobStagingUploads } from "./staging.js";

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

  clearTransientOverride(taskId);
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

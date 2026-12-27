import type { ArchiveJobAttachmentItem, ArchiveJobItem } from "@cangting/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { explainImpact, routeAttention } from "../../attention.js";
import { db } from "../../db/index.js";
import {
  type ArchiveJobAttachmentRow,
  type ArchiveJobRow,
  archiveJobAttachments,
  archiveJobs,
  peopleProfiles,
} from "../../db/schema.js";
import { businessEvents } from "../impact-planner.js";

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

export function toJobItem(row: ArchiveJobRow): ArchiveJobItem {
  const attachments = db
    .select()
    .from(archiveJobAttachments)
    .where(eq(archiveJobAttachments.taskId, row.id))
    .orderBy(asc(archiveJobAttachments.ordinal))
    .all()
    .map(toAttachmentItem);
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

export function knownPersonAliases(
  projectId: string,
): Array<{ canonical: string; aliases: string[] }> {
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

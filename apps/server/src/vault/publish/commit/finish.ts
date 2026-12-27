import crypto from "node:crypto";
import type {
  ArchiveJobResultSummary,
  ChatNoteChange,
  ChatPersonAlertChange,
} from "@cangting/shared";
import { and, inArray } from "drizzle-orm";
import { eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { archivePlanItems } from "../../../db/schema.js";
import { archiveJobs, chatMessages, vaultPublishRevisions } from "../../../db/schema.js";
import { recordArchiveDecision } from "../decisions.js";
import { appendJobEventTx } from "../events.js";
import { computeTaskGroupCounts } from "../groups.js";
import type { CommitContext } from "./context.js";

export function finishPublication(
  { candidate, revisionId, now }: CommitContext,
  {
    businessFactIds,
    affectedPeople,
    updatedNotes,
  }: {
    businessFactIds: string[];
    affectedPeople: ChatPersonAlertChange[];
    updatedNotes: ChatNoteChange[];
  },
) {
  if ((candidate.publishedPlanItemIds ?? []).length > 0) {
    db.update(archivePlanItems)
      .set({
        status: "published",
        publishedRevisionId: revisionId,
        updatedAt: now,
      })
      .where(inArray(archivePlanItems.id, candidate.publishedPlanItemIds ?? []))
      .run();
  }
  db.update(archivePlanItems)
    .set({
      publishedRevisionId: revisionId,
      updatedAt: now,
    })
    .where(
      and(eq(archivePlanItems.taskId, candidate.taskId), eq(archivePlanItems.status, "link_only")),
    )
    .run();

  const partial = candidate.partialPublishPending ?? null;
  if (partial && partial.pendingPlanItemIds.length > 0) {
    db.update(archivePlanItems)
      .set({
        baseRevisionId: revisionId,
        updatedAt: now,
      })
      .where(inArray(archivePlanItems.id, partial.pendingPlanItemIds))
      .run();
  }

  const groupCounts = computeTaskGroupCounts(candidate.taskId);

  const jobRow = db.select().from(archiveJobs).where(eq(archiveJobs.id, candidate.taskId)).get();
  let assistantMessageId = jobRow?.assistantMessageId ?? null;
  if (!assistantMessageId) {
    assistantMessageId = `msg-a-${crypto.randomUUID().slice(0, 8)}`;
    db.insert(chatMessages)
      .values({
        id: assistantMessageId,
        conversationId: jobRow?.conversationId,
        projectId: candidate.projectId,
        role: "assistant",
        mode: "ingest",
        content: candidate.assistantSummary,
        attachments: [],
        traceEvents: [],
        updatedNotes,
        affectedPeople,
        runId: candidate.taskId,
        createdAt: now,
      })
      .run();
  }

  const prevSummary = jobRow?.resultSummary ?? null;
  const mergedFactIds = [
    ...new Set([...(prevSummary?.factIds ?? []), ...candidate.facts.map((f) => f.id)]),
  ];
  const mergedPersonIds = [
    ...new Set([...(prevSummary?.personIds ?? []), ...candidate.people.map((p) => p.id)]),
  ];

  const resultSummary: ArchiveJobResultSummary = {
    materialId: candidate.materialId,
    revisionId,
    factIds: mergedFactIds,
    personIds: mergedPersonIds,
    updatedNotes,
    affectedPeople,
    assistantMessageId,
    summaryText: candidate.assistantSummary,
    decision: candidate.decision ?? "update",
    groupCounts,
  };

  if (candidate.impactPlan) {
    recordArchiveDecision({
      taskId: candidate.taskId,
      projectId: candidate.projectId,
      baseRevisionId: candidate.parentRevisionId,
      decision: candidate.impactPlan.overallDecision,
      reason: partial
        ? `分组自动发布 ${revisionId}，保留 ${partial.pendingPlanItemIds.length} 项待确认`
        : `发布版本 ${revisionId}`,
      targets: candidate.impactPlan.targets as unknown as Array<Record<string, unknown>>,
      operator: candidate.confirmationOperator ?? null,
      userAction: candidate.confirmationAction ?? null,
    });
  }

  if (partial) {
    appendJobEventTx(
      candidate.taskId,
      "vault_updated",
      {
        taskId: candidate.taskId,
        status: "waiting",
        materialId: candidate.materialId,
        revisionId,
        factIds: resultSummary.factIds,
        personIds: resultSummary.personIds,
        updatedNotes,
        affectedPeople,
        groupCounts,
        assistantMessageId,
      },
      now,
    );
    appendJobEventTx(
      candidate.taskId,
      "waiting",
      {
        taskId: candidate.taskId,
        status: "waiting",
        materialId: candidate.materialId,
        revisionId,
        waitingReason: partial.waitingReason,
        groupCounts,
        message: `独立项已自动发布（${revisionId}），其余 ${partial.pendingPlanItemIds.length} 项待确认`,
      },
      now,
    );

    db.update(archiveJobs)
      .set({
        status: "waiting",
        stageDetail: `独立项已自动发布（${revisionId}），其余 ${partial.pendingPlanItemIds.length} 项待确认`,
        checkpointStage: "validating",
        baseRevisionId: revisionId,
        publishedRevisionId: revisionId,
        waitingReason: partial.waitingReason,
        pendingConfirmationJson: partial.pendingConfirmation,
        impactPlanJson: candidate.impactPlan ? { ...candidate.impactPlan, businessFactIds } : null,
        assistantMessageId,
        resultSummary,
        errorMessage: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRunAt: null,
        updatedAt: now,
        completedAt: null,
      })
      .where(eq(archiveJobs.id, candidate.taskId))
      .run();
  } else {
    const succeededPayload = {
      taskId: candidate.taskId,
      status: "succeeded",
      materialId: candidate.materialId,
      revisionId,
      decision: resultSummary.decision,
      factIds: resultSummary.factIds,
      personIds: resultSummary.personIds,
      updatedNotes,
      affectedPeople,
      groupCounts,
      assistantMessageId,
    };
    appendJobEventTx(candidate.taskId, "succeeded", succeededPayload, now);

    db.update(archiveJobs)
      .set({
        status: "succeeded",
        stageDetail: groupCounts.failedCount
          ? `已部分发布，${groupCounts.failedCount} 项未通过核验`
          : `已发布版本 ${revisionId}`,
        checkpointStage: "succeeded",
        waitingReason: null,
        pendingConfirmationJson: null,
        impactPlanJson: candidate.impactPlan ? { ...candidate.impactPlan, businessFactIds } : null,
        publishedRevisionId: revisionId,
        assistantMessageId,
        resultSummary,
        errorMessage: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRunAt: null,
        updatedAt: now,
        completedAt: now,
      })
      .where(eq(archiveJobs.id, candidate.taskId))
      .run();
  }

  db.update(vaultPublishRevisions)
    .set({
      status: "committed",
      committedAt: now,
    })
    .where(eq(vaultPublishRevisions.id, revisionId))
    .run();

  return { ok: true as const, summary: resultSummary };
}

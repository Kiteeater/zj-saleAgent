import crypto from "node:crypto";
import type {
  ArchiveJobResultSummary,
  ChatNoteChange,
  ChatPersonAlertChange,
} from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { archiveJobs, chatMessages, vaultPublishRevisions } from "../../../db/schema.js";
import { recordArchiveDecision } from "../decisions.js";
import { appendJobEventTx } from "../events.js";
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

  const resultSummary: ArchiveJobResultSummary = {
    materialId: candidate.materialId,
    revisionId,
    factIds: candidate.facts.map((f) => f.id),
    personIds: candidate.people.map((p) => p.id),
    updatedNotes,
    affectedPeople,
    assistantMessageId,
    summaryText: candidate.assistantSummary,
    decision: candidate.decision ?? "update",
  };

  if (candidate.impactPlan) {
    recordArchiveDecision({
      taskId: candidate.taskId,
      projectId: candidate.projectId,
      baseRevisionId: candidate.parentRevisionId,
      decision: candidate.impactPlan.overallDecision,
      reason: `发布版本 ${revisionId}`,
      targets: candidate.impactPlan.targets as unknown as Array<Record<string, unknown>>,
      operator: candidate.confirmationOperator ?? null,
      userAction: candidate.confirmationAction ?? null,
    });
  }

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
    assistantMessageId,
  };
  appendJobEventTx(candidate.taskId, "succeeded", succeededPayload, now);

  db.update(archiveJobs)
    .set({
      status: "succeeded",
      stageDetail: `已发布版本 ${revisionId}`,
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

  db.update(vaultPublishRevisions)
    .set({
      status: "committed",
      committedAt: now,
    })
    .where(eq(vaultPublishRevisions.id, revisionId))
    .run();

  return { ok: true as const, summary: resultSummary };
}

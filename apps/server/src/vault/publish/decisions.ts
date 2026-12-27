import crypto from "node:crypto";
import type {
  AnchoredEvidenceLocation,
  ArchiveDecisionKind,
  ArchiveImpactPlan,
  ArchiveJobResultSummary,
  FactSourceRecord,
} from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db, sqlite } from "../../db/index.js";
import {
  archiveJobDecisions,
  archiveJobs,
  chatMessages,
  personProjectMemberships,
  structuredFacts,
} from "../../db/schema.js";
import { indexProjectDerivedData } from "../derived-index.js";
import { linkActionEvidence } from "../sales-actions.js";
import { sha256Hex } from "../storage/files.js";
import { appendJobEventTx } from "./events.js";
import { mergeAnchors, mergeFactSources } from "./merge.js";
import { getProjectCurrentRevisionId } from "./queries.js";

export function recordArchiveDecision(params: {
  taskId: string;
  projectId: string;
  baseRevisionId?: string | null;
  decision: ArchiveDecisionKind;
  reason: string;
  targets?: Array<Record<string, unknown>>;
  operator?: string | null;
  userAction?: string | null;
}): void {
  const targets = params.targets ?? [];
  const id = `dec-${sha256Hex(`${params.taskId}:${params.decision}:${params.reason}:${JSON.stringify(targets)}`).slice(0, 14)}`;
  const existing = db
    .select({ id: archiveJobDecisions.id })
    .from(archiveJobDecisions)
    .where(eq(archiveJobDecisions.id, id))
    .get();
  if (existing) return;
  db.insert(archiveJobDecisions)
    .values({
      id,
      taskId: params.taskId,
      projectId: params.projectId,
      baseRevisionId: params.baseRevisionId ?? null,
      decision: params.decision,
      reason: params.reason,
      targetsJson: targets,
      operator: params.operator ?? null,
      userAction: params.userAction ?? null,
      createdAt: Date.now(),
    })
    .run();
}

export function applyLinkOnlyDecision(params: {
  taskId: string;
  projectId: string;
  materialId: string;
  impactPlan: ArchiveImpactPlan;
  linkUpdates: Array<{
    existingFactId: string;
    anchors: AnchoredEvidenceLocation[];
    sources: FactSourceRecord[];
  }>;
  personEvidenceUpdates: Array<{
    personId: string;
    anchors: AnchoredEvidenceLocation[];
  }>;
  assistantSummary: string;
  operator?: string | null;
}): ArchiveJobResultSummary {
  const now = Date.now();
  const summary = sqlite.transaction(() => {
    const linkedFactIds: string[] = [];
    for (const lu of params.linkUpdates) {
      const existing = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.id, lu.existingFactId))
        .get();
      if (!existing) continue;
      db.update(structuredFacts)
        .set({
          evidenceJson: mergeAnchors(existing.evidenceJson, lu.anchors),
          sourcesJson: mergeFactSources(existing.sourcesJson ?? [], lu.sources),
        })
        .where(eq(structuredFacts.id, existing.id))
        .run();
      if (existing.category === "confirmed_action") {
        linkActionEvidence(
          params.projectId,
          existing.id,
          mergeAnchors(existing.evidenceJson, lu.anchors),
        );
      }
      linkedFactIds.push(existing.id);
    }
    const linkedPersonIds: string[] = [];
    for (const pu of params.personEvidenceUpdates) {
      const membershipId = `mem-${pu.personId}-${params.projectId}`;
      const mem = db
        .select()
        .from(personProjectMemberships)
        .where(eq(personProjectMemberships.id, membershipId))
        .get();
      if (!mem) continue;
      db.update(personProjectMemberships)
        .set({
          evidenceJson: mergeAnchors(mem.evidenceJson, pu.anchors),
          updatedAt: now,
        })
        .where(eq(personProjectMemberships.id, membershipId))
        .run();
      linkedPersonIds.push(pu.personId);
    }
    recordArchiveDecision({
      taskId: params.taskId,
      projectId: params.projectId,
      baseRevisionId: params.impactPlan.baseRevisionId,
      decision: "link-only",
      reason: params.assistantSummary,
      targets: params.impactPlan.targets as unknown as Array<Record<string, unknown>>,
      operator: params.operator ?? null,
    });
    const currentRevId = getProjectCurrentRevisionId(params.projectId);
    const jobRow = db.select().from(archiveJobs).where(eq(archiveJobs.id, params.taskId)).get();
    let assistantMessageId = jobRow?.assistantMessageId ?? null;
    if (!assistantMessageId) {
      assistantMessageId = `msg-a-${crypto.randomUUID().slice(0, 8)}`;
      db.insert(chatMessages)
        .values({
          id: assistantMessageId,
          conversationId: jobRow?.conversationId,
          projectId: params.projectId,
          role: "assistant",
          mode: "ingest",
          content: params.assistantSummary,
          attachments: [],
          traceEvents: [],
          updatedNotes: [],
          affectedPeople: [],
          citationsJson: [],
          runId: params.taskId,
          createdAt: now,
        })
        .run();
    }
    const resultSummary: ArchiveJobResultSummary = {
      materialId: params.materialId,
      revisionId: currentRevId ?? "link-only",
      factIds: linkedFactIds,
      personIds: linkedPersonIds,
      updatedNotes: [],
      affectedPeople: [],
      assistantMessageId,
      summaryText: params.assistantSummary,
      decision: "link-only",
    };
    appendJobEventTx(
      params.taskId,
      "succeeded",
      {
        taskId: params.taskId,
        status: "succeeded",
        decision: "link-only",
        materialId: params.materialId,
        revisionId: currentRevId,
        factIds: linkedFactIds,
        personIds: linkedPersonIds,
        assistantMessageId,
      },
      now,
    );
    db.update(archiveJobs)
      .set({
        status: "succeeded",
        stageDetail: "已补链出处，正文未变更（link-only）",
        checkpointStage: "succeeded",
        waitingReason: null,
        pendingConfirmationJson: null,
        impactPlanJson: params.impactPlan,
        assistantMessageId,
        resultSummary,
        errorMessage: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRunAt: null,
        updatedAt: now,
        completedAt: now,
      })
      .where(eq(archiveJobs.id, params.taskId))
      .run();
    return resultSummary;
  })();
  try {
    indexProjectDerivedData(params.projectId, getProjectCurrentRevisionId(params.projectId));
  } catch {}
  return summary;
}

export function applyNoOpDecision(params: {
  taskId: string;
  projectId: string;
  materialId: string;
  impactPlan: ArchiveImpactPlan;
  assistantSummary: string;
  operator?: string | null;
}): ArchiveJobResultSummary {
  const now = Date.now();
  return sqlite.transaction(() => {
    recordArchiveDecision({
      taskId: params.taskId,
      projectId: params.projectId,
      baseRevisionId: params.impactPlan.baseRevisionId,
      decision: "no-op",
      reason: params.assistantSummary,
      targets: params.impactPlan.targets as unknown as Array<Record<string, unknown>>,
      operator: params.operator ?? null,
    });
    const currentRevId = getProjectCurrentRevisionId(params.projectId);
    const jobRow = db.select().from(archiveJobs).where(eq(archiveJobs.id, params.taskId)).get();
    let assistantMessageId = jobRow?.assistantMessageId ?? null;
    if (!assistantMessageId) {
      assistantMessageId = `msg-a-${crypto.randomUUID().slice(0, 8)}`;
      db.insert(chatMessages)
        .values({
          id: assistantMessageId,
          conversationId: jobRow?.conversationId,
          projectId: params.projectId,
          role: "assistant",
          mode: "ingest",
          content: params.assistantSummary,
          attachments: [],
          traceEvents: [],
          updatedNotes: [],
          affectedPeople: [],
          citationsJson: [],
          runId: params.taskId,
          createdAt: now,
        })
        .run();
    }
    const resultSummary: ArchiveJobResultSummary = {
      materialId: params.materialId,
      revisionId: currentRevId ?? "no-op",
      factIds: [],
      personIds: [],
      updatedNotes: [],
      affectedPeople: [],
      assistantMessageId,
      summaryText: params.assistantSummary,
      decision: "no-op",
    };
    appendJobEventTx(
      params.taskId,
      "succeeded",
      {
        taskId: params.taskId,
        status: "succeeded",
        decision: "no-op",
        materialId: params.materialId,
        revisionId: currentRevId,
        factIds: [],
        personIds: [],
        assistantMessageId,
      },
      now,
    );
    db.update(archiveJobs)
      .set({
        status: "succeeded",
        stageDetail: "内容与现状完全一致，跳过发布（no-op）",
        checkpointStage: "succeeded",
        waitingReason: null,
        pendingConfirmationJson: null,
        impactPlanJson: params.impactPlan,
        assistantMessageId,
        resultSummary,
        errorMessage: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRunAt: null,
        updatedAt: now,
        completedAt: now,
      })
      .where(eq(archiveJobs.id, params.taskId))
      .run();
    return resultSummary;
  })();
}

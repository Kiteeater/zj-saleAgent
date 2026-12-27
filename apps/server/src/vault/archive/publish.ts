import type { ArchiveExtractionOutput } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { archiveJobs, type projects } from "../../db/schema.js";
import type { ConfirmationResolution } from "../impact-planner.js";
import { validateAndPlanPublishCandidate } from "../publish/candidate/plan.js";
import { applyLinkOnlyDecision, applyNoOpDecision } from "../publish/decisions.js";
import type { PublishCrashPoint } from "../publish/errors.js";
import { computeTaskGroupCounts } from "../publish/groups.js";
import { publishArchiveCandidate } from "../publish/stage.js";
import { appendArchiveJobEvent, dispatchEventToListeners, listArchiveJobEvents } from "./events.js";
import { cleanupJobStagingUploads } from "./staging.js";

export function executeValidationAndPublish(params: {
  taskId: string;
  project: typeof projects.$inferSelect;
  materialIds: string[];
  modelName: string;
  extraction: ArchiveExtractionOutput;
  baseRevisionId: string | null;
  confirmation?: ConfirmationResolution;
  crashPoint?: PublishCrashPoint;
}): {
  ok: boolean;
  conflict?: boolean;
  status?: number;
  error?: string;
} {
  const { taskId, project, materialIds, modelName, extraction, baseRevisionId, confirmation } =
    params;
  const primaryMaterialId = materialIds[0] as string;

  db.update(archiveJobs)
    .set({
      status: "validating",
      stageDetail: "正在核对原话、红线和版本",
      checkpointStage: "validating",
      updatedAt: Date.now(),
    })
    .where(eq(archiveJobs.id, taskId))
    .run();
  appendArchiveJobEvent(taskId, "stage", {
    taskId,
    status: "validating",
    stage: "validating",
    message: "正在核对原话出处、沟通红线和档案版本",
  });

  const validation = validateAndPlanPublishCandidate({
    project,
    taskId,
    materialId: primaryMaterialId,
    materialIds,
    modelName,
    extraction,
    baseRevisionId,
    confirmation,
  });

  if (!validation.ok) {
    const now = Date.now();
    const nextStatus = validation.status === "waiting" ? "waiting" : "failed";
    const errText = validation.errors.join("；");
    db.update(archiveJobs)
      .set({
        status: nextStatus,
        stageDetail: errText,
        checkpointStage: nextStatus === "waiting" ? "validating" : "failed",
        waitingReason:
          nextStatus === "waiting"
            ? (validation.pendingConfirmation?.kind ?? "confirmation_required")
            : null,
        impactPlanJson: validation.impactPlan ?? null,
        pendingConfirmationJson: validation.pendingConfirmation ?? null,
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
      waitingReason: validation.pendingConfirmation?.kind ?? null,
      groupCounts: computeTaskGroupCounts(taskId),
    });
    return { ok: false, status: nextStatus === "waiting" ? 202 : 422, error: errText };
  }

  if (validation.mode === "no-op") {
    applyNoOpDecision({
      taskId,
      projectId: project.id,
      materialId: primaryMaterialId,
      impactPlan: validation.impactPlan,
      assistantSummary: validation.assistantSummary,
      operator: confirmation?.operator ?? null,
    });
    const success = listArchiveJobEvents(taskId, 0).find(
      (event) => event.eventType === "succeeded",
    );
    if (success) dispatchEventToListeners(success);
    cleanupJobStagingUploads(taskId);
    return { ok: true };
  }

  if (validation.mode === "link-only") {
    applyLinkOnlyDecision({
      taskId,
      projectId: project.id,
      materialId: primaryMaterialId,
      impactPlan: validation.impactPlan,
      linkUpdates: validation.linkUpdates,
      personEvidenceUpdates: validation.personEvidenceUpdates,
      assistantSummary: validation.assistantSummary,
      operator: confirmation?.operator ?? null,
      pendingConfirmation: validation.pendingConfirmation,
      waitingReason: validation.waitingReason,
    });
    const allEvs = listArchiveJobEvents(taskId, 0);
    const terminalEv =
      allEvs.find((event) => event.eventType === "succeeded") ??
      [...allEvs].reverse().find((event) => event.eventType === "waiting");
    if (terminalEv) dispatchEventToListeners(terminalEv);
    cleanupJobStagingUploads(taskId);
    return { ok: true };
  }

  db.update(archiveJobs)
    .set({
      status: "publishing",
      stageDetail: "正在保存并更新档案",
      checkpointStage: "publishing",
      impactPlanJson: validation.impactPlan,
      pendingConfirmationJson: null,
      waitingReason: null,
      updatedAt: Date.now(),
    })
    .where(eq(archiveJobs.id, taskId))
    .run();
  appendArchiveJobEvent(taskId, "stage", {
    taskId,
    status: "publishing",
    stage: "publishing",
    message: "正在保存更新并切换最新档案",
  });

  const publishRes = publishArchiveCandidate(validation.candidate, {
    crashPoint: params.crashPoint,
  });

  if (!publishRes.ok) {
    const now = Date.now();
    const nextStatus = publishRes.conflict ? "waiting" : "failed";
    db.update(archiveJobs)
      .set({
        status: nextStatus,
        stageDetail: publishRes.error ?? "发布校验失败",
        waitingReason: publishRes.conflict ? "revision_conflict" : null,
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
    return {
      ok: false,
      conflict: publishRes.conflict,
      status: publishRes.status,
      error: publishRes.error,
    };
  }

  cleanupJobStagingUploads(taskId);
  return { ok: true };
}

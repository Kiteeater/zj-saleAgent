import crypto from "node:crypto";
import type { ArchiveJobItem, ConfirmArchiveJobInput } from "@cangting/shared";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { archiveJobAttachments, archiveJobs, archivePlanItems, projects } from "../../db/schema.js";
import {
  type ConfirmationResolution,
  refreshWaitingArchiveJobProjection,
} from "../impact-planner.js";
import { validateAndPlanPublishCandidate } from "../publish/candidate/plan.js";
import { recordArchiveDecision } from "../publish/decisions.js";
import { getProjectCurrentRevisionId } from "../publish/queries.js";
import { sha256Hex } from "../storage/files.js";
import { normalizeRawText } from "../storage/raw-text.js";
import { cancelArchiveJob } from "./cancel.js";
import { appendArchiveJobEvent } from "./events.js";
import type { JobCheckpointData } from "./extraction.js";
import { computeInputFingerprint } from "./fingerprint.js";
import { executeValidationAndPublish } from "./publish.js";
import { getArchiveJob } from "./queries.js";
import { scheduleArchiveWorker } from "./worker.js";

export function confirmArchiveJob(
  projectId: string,
  taskId: string,
  input: ConfirmArchiveJobInput,
): {
  ok: boolean;
  status: number;
  conflict?: boolean;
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
  if (job.status !== "waiting") {
    return { ok: false, status: 409, error: `任务当前状态为 ${job.status}，无法执行确认裁决` };
  }

  const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
  if (!project) {
    return { ok: false, status: 404, error: "项目不存在" };
  }

  const currentRevId = getProjectCurrentRevisionId(projectId);
  const checkpoint = (job.checkpointDataJson ?? null) as JobCheckpointData | null;
  const materialIds = job.materialIdsJson.length > 0 ? job.materialIdsJson : [job.materialId];

  if (input.expectedBaseRevisionId !== currentRevId) {
    let refreshedPlan = job.impactPlanJson ?? null;
    let refreshedPending = job.pendingConfirmationJson ?? null;
    if (checkpoint?.extracted && checkpoint.modelName) {
      const replan = validateAndPlanPublishCandidate({
        project,
        taskId,
        materialId: materialIds[0] as string,
        materialIds,
        modelName: checkpoint.modelName,
        extraction: checkpoint.extracted,
        baseRevisionId: currentRevId,
      });
      if (replan.impactPlan) refreshedPlan = replan.impactPlan;
      if (!replan.ok && replan.pendingConfirmation !== undefined) {
        refreshedPending = replan.pendingConfirmation;
      }
    }
    db.update(archiveJobs)
      .set({
        baseRevisionId: currentRevId,
        impactPlanJson: refreshedPlan,
        pendingConfirmationJson: refreshedPending,
        stageDetail: "档案刚有新变化，请核对最新影响后再确认",
        updatedAt: Date.now(),
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    return {
      ok: false,
      status: 409,
      conflict: true,
      error: `确认基线已过期：期望 ${input.expectedBaseRevisionId ?? "none"}，当前为 ${currentRevId ?? "none"}`,
      job: getArchiveJob(projectId, taskId) ?? undefined,
    };
  }

  if (input.action === "reject") {
    recordArchiveDecision({
      taskId,
      projectId,
      baseRevisionId: currentRevId,
      decision: "defer",
      reason: input.reason || "用户拒绝本次归档",
      targets: (job.impactPlanJson?.targets ?? []) as unknown as Array<Record<string, unknown>>,
      operator: input.operator || "local-user",
      userAction: "reject",
    });
    const cancelRes = cancelArchiveJob(projectId, taskId);
    return {
      ok: cancelRes.ok,
      status: cancelRes.status,
      error: cancelRes.error,
      job: cancelRes.job,
    };
  }

  if (input.action === "supplement") {
    const supplementText = normalizeRawText(input.supplementText ?? "").trim();
    if (!supplementText) {
      return { ok: false, status: 400, error: "补充说明内容不能为空" };
    }
    const mergedSupplement = job.supplementNote
      ? `${job.supplementNote}\n${supplementText}`
      : supplementText;
    const now = Date.now();
    const attCount = db
      .select({ id: archiveJobAttachments.id })
      .from(archiveJobAttachments)
      .where(eq(archiveJobAttachments.taskId, taskId))
      .all().length;
    db.insert(archiveJobAttachments)
      .values({
        id: `att-${crypto.randomUUID().slice(0, 10)}`,
        taskId,
        projectId,
        ordinal: attCount,
        sourceKind: "supplement",
        sourceType: "paste",
        fileName: "确认补充说明.txt",
        mimeType: "text/plain; charset=utf-8",
        byteSize: Buffer.byteLength(supplementText, "utf8"),
        stagingPath: null,
        contentHash: sha256Hex(supplementText),
        materialId: null,
        parsedMetaJson: null,
        status: "parsed",
        charCount: supplementText.length,
        parseVersion: 1,
        errorMessage: null,
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const nextFingerprint = computeInputFingerprint({
      textHash: job.inputText ? sha256Hex(job.inputText) : null,
      uploadHashes: db
        .select()
        .from(archiveJobAttachments)
        .where(
          and(
            eq(archiveJobAttachments.taskId, taskId),
            eq(archiveJobAttachments.sourceKind, "evidence"),
            eq(archiveJobAttachments.sourceType, "upload"),
          ),
        )
        .all()
        .filter((a) => a.status !== "skipped")
        .map((a) => ({ fileName: a.fileName, hash: a.contentHash ?? "" })),
      supplementNote: mergedSupplement,
    });

    db.update(archiveJobs)
      .set({
        supplementNote: mergedSupplement,
        inputFingerprint: nextFingerprint,
        checkpointDataJson: { inputFingerprint: nextFingerprint },
        status: "queued",
        waitingReason: null,
        pendingConfirmationJson: null,
        stageDetail: "已收到补充说明，重新规划归档",
        updatedAt: now,
      })
      .where(eq(archiveJobs.id, taskId))
      .run();

    appendArchiveJobEvent(taskId, "confirmed", {
      taskId,
      action: "supplement",
      operator: input.operator || "local-user",
      message: "已补充说明，重新进入规划队列",
    });

    if (process.env.ARCHIVE_WORKER_AUTOSTART !== "0") {
      scheduleArchiveWorker();
    }
    return { ok: true, status: 202, job: getArchiveJob(projectId, taskId) ?? undefined };
  }

  if (!checkpoint?.extracted || !checkpoint.modelName) {
    return { ok: false, status: 409, error: "缺少可确认的提取结果，请先重试任务" };
  }

  const storedPlanItems = db
    .select()
    .from(archivePlanItems)
    .where(eq(archivePlanItems.taskId, taskId))
    .orderBy(asc(archivePlanItems.createdAt))
    .all();
  const refreshedWaiting = refreshWaitingArchiveJobProjection({ row: job, storedPlanItems });
  const allowedCandidates =
    refreshedWaiting?.pendingConfirmation.candidates ??
    job.pendingConfirmationJson?.candidates ??
    [];

  if (
    input.action === "select_candidate" &&
    (input.selectedCandidateId?.startsWith("override:") ||
      input.selectedCandidateId?.startsWith("adopt:")) &&
    !allowedCandidates.some((c) => c.id === input.selectedCandidateId)
  ) {
    return { ok: false, status: 409, error: "待替换的事实已变化，请重新核对" };
  }

  appendArchiveJobEvent(taskId, "confirmed", {
    taskId,
    action: input.action,
    selectedCandidateId: input.selectedCandidateId ?? null,
    operator: input.operator || "local-user",
    message: `已按你的选择处理：${input.action}`,
  });

  const confirmation: ConfirmationResolution = {
    action: input.action,
    selectedCandidateId: input.selectedCandidateId,
    keepFactIndices: input.keepFactIndices,
    operator: input.operator || "local-user",
    reason: input.reason || `用户确认裁决（${input.action}）`,
  };

  const execRes = executeValidationAndPublish({
    taskId,
    project,
    materialIds,
    modelName: checkpoint.modelName,
    extraction: checkpoint.extracted,
    baseRevisionId: currentRevId,
    confirmation,
  });

  const updatedJob = getArchiveJob(projectId, taskId) ?? undefined;
  if (!execRes.ok) {
    return {
      ok: false,
      status: execRes.status ?? 422,
      conflict: execRes.conflict,
      error: execRes.error,
      job: updatedJob,
    };
  }
  return { ok: true, status: 200, job: updatedJob };
}

import type { ArchiveJobItem } from "@cangting/shared";
import { and, eq } from "drizzle-orm";
import type { RuntimeLlmSettings } from "../../agent/runtime/settings.js";
import { db } from "../../db/index.js";
import {
  type ArchiveJobRow,
  type MaterialRow,
  archiveJobs,
  projects,
  sourceMaterials,
} from "../../db/schema.js";
import type { ZipBudgetOptions } from "../file-parser.js";
import type { PublishCrashPoint } from "../publish/errors.js";
import { getProjectCurrentRevisionId } from "../publish/queries.js";
import { parsePendingAttachmentsForJob } from "./attachments.js";
import { appendArchiveJobEvent } from "./events.js";
import { extractJobMaterials } from "./extraction.js";
import { isJobCancelled } from "./lease.js";
import { executeValidationAndPublish } from "./publish.js";
import { getArchiveJob } from "./queries.js";
import { getTransientOverride } from "./settings.js";

export interface ProcessingOptions {
  crashPoint?: PublishCrashPoint;
  llmOverride?: Partial<RuntimeLlmSettings>;
  zipBudget?: ZipBudgetOptions;
}

export async function executeClaimedJob(
  claimed: ArchiveJobRow,
  options?: ProcessingOptions,
): Promise<ArchiveJobItem | null> {
  const taskId = claimed.id;
  const llmOverride = options?.llmOverride ?? getTransientOverride(taskId);
  const project = db.select().from(projects).where(eq(projects.id, claimed.projectId)).get();
  if (!project) {
    const now = Date.now();
    db.update(archiveJobs)
      .set({
        status: "failed",
        stageDetail: "关联项目不存在",
        errorMessage: "关联项目不存在",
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
      message: "关联项目不存在",
    });
    return getArchiveJob(claimed.projectId, taskId);
  }

  appendArchiveJobEvent(taskId, "stage", {
    taskId,
    status: "parsing",
    stage: "parsing",
    message: "正在检查附件并读取原件",
  });

  const parseRes = await parsePendingAttachmentsForJob(claimed, options?.zipBudget);
  if (isJobCancelled(taskId)) {
    return getArchiveJob(project.id, taskId);
  }
  if (!parseRes.ok) {
    const now = Date.now();
    const errText = parseRes.failedErrors.join("；");
    db.update(archiveJobs)
      .set({
        status: "waiting",
        stageDetail: errText,
        checkpointStage: "parsing",
        waitingReason: "attachment_parse_failed",
        errorMessage: errText,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    appendArchiveJobEvent(taskId, "waiting", {
      taskId,
      status: "waiting",
      waitingReason: "attachment_parse_failed",
      errors: parseRes.failedErrors,
      message: errText,
    });
    return getArchiveJob(project.id, taskId);
  }

  const materialIds = parseRes.materialIds;
  const materials: MaterialRow[] = [];
  for (const mid of materialIds) {
    const mat = db
      .select()
      .from(sourceMaterials)
      .where(and(eq(sourceMaterials.id, mid), eq(sourceMaterials.projectId, project.id)))
      .get();
    if (mat) materials.push(mat);
  }
  const primaryMaterial = materials[0];
  if (!primaryMaterial) {
    const now = Date.now();
    db.update(archiveJobs)
      .set({
        status: "failed",
        stageDetail: "关联只读原件不存在",
        errorMessage: "关联只读原件不存在",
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
      message: "关联只读原件不存在",
    });
    return getArchiveJob(project.id, taskId);
  }

  const extraction = await extractJobMaterials(
    claimed,
    project,
    materials,
    primaryMaterial,
    llmOverride,
  );
  if (!extraction || isJobCancelled(taskId)) return getArchiveJob(project.id, taskId);
  const { extractedOutput, modelName } = extraction;
  const baseRevisionId = getProjectCurrentRevisionId(project.id);
  db.update(archiveJobs)
    .set({ baseRevisionId, updatedAt: Date.now() })
    .where(eq(archiveJobs.id, taskId))
    .run();

  executeValidationAndPublish({
    taskId,
    project,
    materialIds,
    modelName,
    extraction: extractedOutput,
    baseRevisionId,
    crashPoint: options?.crashPoint,
  });

  return getArchiveJob(project.id, taskId);
}

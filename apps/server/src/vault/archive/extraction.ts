import type { ArchiveExtractionOutput } from "@cangting/shared";
import { asc, eq } from "drizzle-orm";
import { runArchiveExtractionAgent } from "../../agent/agents/archive-extractor.js";
import type { RuntimeLlmSettings } from "../../agent/runtime/settings.js";
import { db } from "../../db/index.js";
import {
  type ArchiveJobRow,
  type MaterialRow,
  type ProjectRow,
  archiveJobs,
  sourceMaterials,
} from "../../db/schema.js";
import { appendArchiveJobEvent, appendToolSummary } from "./events.js";
import { isJobCancelled, refreshJobLease } from "./lease.js";

export interface JobCheckpointData {
  inputFingerprint?: string;
  extracted?: ArchiveExtractionOutput;
  modelName?: string;
  modelCalls?: number;
}

export async function extractJobMaterials(
  claimed: ArchiveJobRow,
  project: ProjectRow,
  materials: MaterialRow[],
  primaryMaterial: MaterialRow,
  llmOverride?: Partial<RuntimeLlmSettings>,
) {
  const taskId = claimed.id;
  refreshJobLease(taskId);
  const refreshedJob = db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get();
  const checkpoint = (refreshedJob?.checkpointDataJson ?? null) as JobCheckpointData | null;
  const hasReusableExtraction =
    Boolean(checkpoint?.extracted) &&
    checkpoint?.inputFingerprint === refreshedJob?.inputFingerprint &&
    Boolean(checkpoint?.modelName);

  let extractedOutput: ArchiveExtractionOutput;
  let modelName: string;
  let addedModelCalls = 0;

  if (hasReusableExtraction && checkpoint?.extracted && checkpoint.modelName) {
    extractedOutput = checkpoint.extracted;
    modelName = checkpoint.modelName;
    appendToolSummary(taskId, {
      step: "planning",
      toolName: "reuse_checkpoint_extraction",
      inputFingerprint: refreshedJob?.inputFingerprint ?? "",
      resultSummary: "内容没变，直接复用上次整理结果（未重新调模型）",
      timestamp: Date.now(),
    });
  } else {
    db.update(archiveJobs)
      .set({
        status: "planning",
        stageDetail: "正在整理人物和关键事实",
        checkpointStage: "planning",
        waitingReason: null,
        errorMessage: null,
        updatedAt: Date.now(),
      })
      .where(eq(archiveJobs.id, taskId))
      .run();
    appendArchiveJobEvent(taskId, "stage", {
      taskId,
      status: "planning",
      stage: "planning",
      message: `正在从 ${materials.length} 份材料里整理人物关系和关键事实`,
    });

    const existingMaterials = db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, project.id))
      .orderBy(asc(sourceMaterials.sortOrder))
      .all();

    const extracted = await runArchiveExtractionAgent({
      project,
      material: primaryMaterial,
      materials,
      supplementNote: refreshedJob?.supplementNote ?? null,
      existingMaterials,
      llmOverride,
      onTrace: (ev) => {
        if (ev.type === "tool_call" || ev.type === "tool_result") {
          appendArchiveJobEvent(taskId, ev.type, {
            taskId,
            toolName: ev.toolName,
            summary: ev.summary,
          });
        }
      },
    });

    if (isJobCancelled(taskId)) {
      return null;
    }

    if (extracted.waitingReason === "missing_api_key") {
      const now = Date.now();
      const reasonText = extracted.output.reason || "未检测到模型 API Key，已挂起等待配置后继续";
      db.update(archiveJobs)
        .set({
          status: "waiting",
          stageDetail: reasonText,
          checkpointStage: "planning",
          waitingReason: "missing_api_key",
          modelName: extracted.modelName,
          modelCalls: claimed.modelCalls,
          errorMessage: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          updatedAt: now,
        })
        .where(eq(archiveJobs.id, taskId))
        .run();
      appendArchiveJobEvent(taskId, "waiting", {
        taskId,
        status: "waiting",
        waitingReason: "missing_api_key",
        message: reasonText,
      });
      return null;
    }

    extractedOutput = extracted.output;
    modelName = extracted.modelName;
    addedModelCalls = extracted.modelCalls;

    db.update(archiveJobs)
      .set({
        modelName,
        modelCalls: claimed.modelCalls + addedModelCalls,
        checkpointDataJson: {
          inputFingerprint: refreshedJob?.inputFingerprint ?? undefined,
          extracted: extractedOutput,
          modelName,
          modelCalls: claimed.modelCalls + addedModelCalls,
        } as unknown as Record<string, unknown>,
        updatedAt: Date.now(),
      })
      .where(eq(archiveJobs.id, taskId))
      .run();

    appendToolSummary(taskId, {
      step: "planning",
      toolName: "commit_archive_extraction",
      inputFingerprint: refreshedJob?.inputFingerprint ?? "",
      resultSummary: `提取 ${extractedOutput.facts.length} 条事实与 ${extractedOutput.people.length} 位人物`,
      timestamp: Date.now(),
    });
  }

  return { extractedOutput, modelName };
}

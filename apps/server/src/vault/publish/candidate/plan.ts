import fs from "node:fs";
import path from "node:path";
import type {
  AnchoredEvidenceLocation,
  ArchiveExtractionOutput,
  ArchiveImpactPlan,
  FactSourceRecord,
  PendingConfirmation,
} from "@cangting/shared";
import { and, asc, eq } from "drizzle-orm";
import { db, getVaultDir } from "../../../db/index.js";
import { type ProjectRow, rawMaterials, sourceMaterials } from "../../../db/schema.js";
import { type ConfirmationResolution, buildArchiveImpactPlan } from "../../impact-planner.js";
import { buildCandidateFiles } from "./files.js";
import type { CandidateInput, PublishCandidatePayload } from "./types.js";
import { extractStrictAnchoredEvidence, validateChanges } from "./validate.js";

export function validateAndPlanPublishCandidate(params: CandidateInput):
  | {
      ok: true;
      mode: "publish";
      candidate: PublishCandidatePayload;
      impactPlan: ArchiveImpactPlan;
    }
  | {
      ok: true;
      mode: "link-only";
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
    }
  | {
      ok: true;
      mode: "no-op";
      impactPlan: ArchiveImpactPlan;
      assistantSummary: string;
    }
  | {
      ok: false;
      status: "waiting" | "conflict" | "rejected";
      errors: string[];
      impactPlan?: ArchiveImpactPlan;
      pendingConfirmation?: PendingConfirmation | null;
    } {
  const { project, taskId, materialId, modelName, extraction, baseRevisionId, confirmation } =
    params;
  const targetMaterialIds =
    params.materialIds && params.materialIds.length > 0 ? params.materialIds : [materialId];

  const materials = db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, project.id))
    .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
    .all();
  const materialMap = new Map(materials.map((m) => [m.id, m]));

  for (const mid of targetMaterialIds) {
    if (!materialMap.has(mid)) {
      return {
        ok: false,
        status: "rejected",
        errors: [`原件不存在或不属于当前项目：${mid}`],
      };
    }
    const rawRow = db
      .select()
      .from(rawMaterials)
      .where(and(eq(rawMaterials.materialId, mid), eq(rawMaterials.projectId, project.id)))
      .get();
    if (rawRow && !rawRow.isHistoricalExtract) {
      const rawDiskPath = path.resolve(getVaultDir(), rawRow.rawPath);
      if (!fs.existsSync(rawDiskPath)) {
        return {
          ok: false,
          status: "rejected",
          errors: [`原件物理文件缺失，阻断发布：${rawRow.rawPath}`],
        };
      }
    }
  }

  const impact = buildArchiveImpactPlan({
    taskId,
    project,
    materials,
    targetMaterialIds,
    extraction,
    baseRevisionId,
    confirmation,
  });

  if (impact.pendingConfirmation) {
    return {
      ok: false,
      status: "waiting",
      errors: [impact.pendingConfirmation.prompt],
      impactPlan: impact.plan,
      pendingConfirmation: impact.pendingConfirmation,
    };
  }

  if (impact.effectiveFacts.length === 0) {
    return {
      ok: false,
      status: "waiting",
      errors: ["未提取到带逐字证据的确定性事实，已挂起等待确认"],
      impactPlan: impact.plan,
    };
  }

  const changes = validateChanges(params, impact, materialMap);
  const { errors, validatedFacts, validatedPeople, actions, buildSources } = changes;
  if (errors.length > 0) {
    return {
      ok: false,
      status: "rejected",
      errors,
      impactPlan: impact.plan,
    };
  }

  if (!params.forcePublishCandidate && impact.plan.overallDecision === "no-op") {
    return {
      ok: true,
      mode: "no-op",
      impactPlan: impact.plan,
      assistantSummary:
        "本次内容与当前已归档事实及出处完全一致，已记决策日志（no-op），未产生新版本或未读提醒。",
    };
  }

  if (!params.forcePublishCandidate && impact.plan.overallDecision === "link-only") {
    const linkUpdates = impact.linkOnlyPairs.map((pair) => {
      const evCheck = extractStrictAnchoredEvidence(
        pair.extractedFact.evidence,
        materialMap,
        project.id,
      );
      return {
        existingFactId: pair.existingFactId,
        anchors: evCheck.anchors,
        sources: buildSources(evCheck.anchors, Boolean(confirmation)),
      };
    });
    const personEvidenceUpdates = validatedPeople.map((p) => ({
      personId: p.id,
      anchors: p.anchors,
    }));
    return {
      ok: true,
      mode: "link-only",
      impactPlan: impact.plan,
      linkUpdates,
      personEvidenceUpdates,
      assistantSummary: `已为 ${linkUpdates.length} 条已知事实补充新的原句出处（link-only），正文与文件哈希保持不变。`,
    };
  }

  const {
    errors: fileErrors,
    candidateFiles,
    projectSummary,
    projectStage,
  } = buildCandidateFiles(params, impact, materials, changes);
  if (fileErrors.length)
    return { ok: false, status: "rejected", errors: fileErrors, impactPlan: impact.plan };
  const factSummaryLine = validatedFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n");
  const peopleSummaryLine = validatedPeople
    .map((p) => `- 🔵 [[${p.name}]]：${p.unreadSummary}`)
    .join("\n");

  const assistantSummary = [
    `已整理并更新「${project.name}${project.code ? ` ${project.code}` : ""}」的项目资料：`,
    "",
    actions.length ? "**更新的要点与待办**" : "**新增核实要点**",
    factSummaryLine,
    actions.length ? `请去「待办」核对 ${actions.length} 件事的负责人、对接人和截止时间。` : "",
    validatedPeople.length > 0 ? `\n**相关人员动态**\n${peopleSummaryLine}` : "",
    "",
    "点下面的标签可以直接看项目背景、原话出处或人物档案。",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    ok: true,
    mode: "publish",
    impactPlan: impact.plan,
    candidate: {
      actions,
      projectId: project.id,
      taskId,
      materialId,
      parentRevisionId: baseRevisionId,
      projectSummary,
      projectStage,
      modelName,
      facts: validatedFacts,
      people: validatedPeople,
      files: candidateFiles,
      assistantSummary,
      decision: impact.plan.overallDecision,
      impactPlan: impact.plan,
      allowManualOverridePaths: [...impact.allowManualOverridePaths],
      confirmationOperator: confirmation?.operator,
      confirmationAction: confirmation?.action,
      confirmationReason: confirmation?.reason,
    },
  };
}

export function validateAndBuildPublishCandidate(params: {
  project: ProjectRow;
  taskId: string;
  materialId: string;
  materialIds?: string[];
  modelName: string;
  extraction: ArchiveExtractionOutput;
  baseRevisionId: string | null;
  confirmation?: ConfirmationResolution;
}):
  | {
      ok: true;
      candidate: PublishCandidatePayload;
      impactPlan: ArchiveImpactPlan;
    }
  | {
      ok: false;
      status: "waiting" | "conflict" | "rejected";
      errors: string[];
      impactPlan?: ArchiveImpactPlan;
      pendingConfirmation?: PendingConfirmation | null;
    } {
  const planned = validateAndPlanPublishCandidate({
    ...params,
    forcePublishCandidate: true,
  });
  if (!planned.ok) {
    return planned;
  }
  if (planned.mode === "publish") {
    return {
      ok: true,
      candidate: planned.candidate,
      impactPlan: planned.impactPlan,
    };
  }
  return {
    ok: false,
    status: "waiting",
    errors: [planned.assistantSummary],
    impactPlan: planned.impactPlan,
  };
}

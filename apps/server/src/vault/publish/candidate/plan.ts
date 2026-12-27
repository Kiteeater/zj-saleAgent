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
import { type ConfirmationResolution, planGroupedArchiveExtraction } from "../../impact-planner.js";
import { computeTaskGroupCounts, persistTaskPlanItems } from "../groups.js";
import { buildCandidateFiles } from "./files.js";
import type { PartialPublishPendingMeta } from "./types.js";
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
      pendingConfirmation?: PendingConfirmation | null;
      waitingReason?: string | null;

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

  const grouped = planGroupedArchiveExtraction({
    taskId,
    project,
    materials,
    targetMaterialIds,
    extraction,
    baseRevisionId,
    confirmation,
  });

  const savedPlanItems = persistTaskPlanItems(taskId, grouped.planItems);
  const groupCounts = computeTaskGroupCounts(taskId);
  const pendingRows = savedPlanItems.filter((r) => r.status === "pending_confirmation");
  const autoRows = savedPlanItems.filter((r) => r.status === "auto_approved");

  if (
    grouped.autoFacts.length === 0 &&
    grouped.autoPeople.length === 0 &&
    grouped.linkOnlyPairs.length === 0
  ) {
    if (pendingRows.length > 0) {
      return {
        ok: false,
        status: "waiting",
        errors: [grouped.pendingConfirmation?.prompt ?? "存在待确认提案，等待人工裁决"],
        impactPlan: grouped.impactPlan,
        pendingConfirmation: grouped.pendingConfirmation,
      };
    }

    if (grouped.hardErrors.length > 0) {
      return {
        ok: false,
        status: "rejected",
        errors: grouped.hardErrors,
        impactPlan: grouped.impactPlan,
      };
    }

    if (
      !params.forcePublishCandidate &&
      (groupCounts.noOpCount > 0 ||
        savedPlanItems.some((r) => r.status === "published" || r.status === "rejected"))
    ) {
      return {
        ok: true,
        mode: "no-op",
        impactPlan: grouped.impactPlan,
        assistantSummary:
          confirmation?.action === "split"
            ? "已完成跨项目噪声剥离，独立本项目事实保持已发布版本。"
            : "本次内容与当前已归档事实及出处完全一致，已记决策日志（no-op），未产生新版本或未读提醒。",
      };
    }

    return {
      ok: false,
      status: "waiting",
      errors: ["未提取到带逐字证据的确定性事实，已挂起等待确认"],
      impactPlan: grouped.impactPlan,
    };
  }

  const changes = validateChanges(params, grouped, materialMap);
  const { errors, validatedFacts, validatedPeople, actions, buildSources } = changes;
  if (errors.length > 0) {
    return {
      ok: false,
      status: "rejected",
      errors,
      impactPlan: grouped.impactPlan,
    };
  }

  const linkUpdates = grouped.linkOnlyPairs.map((pair) => {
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

  if (
    !params.forcePublishCandidate &&
    validatedFacts.length === 0 &&
    validatedPeople.length === 0 &&
    linkUpdates.length > 0
  ) {
    return {
      ok: true,
      mode: "link-only",
      impactPlan: grouped.impactPlan,
      linkUpdates,
      personEvidenceUpdates: [],
      assistantSummary:
        pendingRows.length > 0
          ? `已为 ${linkUpdates.length} 条已知事实补充新的原句出处（link-only），其余 ${pendingRows.length} 项待确认。`
          : `已为 ${linkUpdates.length} 条已知事实补充新的原句出处（link-only），正文与文件哈希保持不变。`,
      pendingConfirmation: pendingRows.length > 0 ? grouped.pendingConfirmation : null,
      waitingReason:
        pendingRows.length > 0
          ? (grouped.firstWaitingReason ??
            grouped.pendingConfirmation?.kind ??
            "confirmation_required")
          : null,
    };
  }

  const {
    candidateFiles,
    projectSummary,
    projectStage,
    errors: fileErrors,
  } = buildCandidateFiles(params, grouped, materials, pendingRows, changes);
  errors.push(...fileErrors);
  if (errors.length > 0) {
    return {
      ok: false,
      status: "rejected",
      errors,
      impactPlan: grouped.impactPlan,
    };
  }

  const factSummaryLine = validatedFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n");
  const peopleSummaryLine = validatedPeople
    .map((p) => `- 🔵 [[${p.name}]]：${p.unreadSummary}`)
    .join("\n");
  const pendingSummaryLine =
    pendingRows.length > 0
      ? `\n**已挂起待确认项（${pendingRows.length} 项）**\n${pendingRows
          .map((p) => `- ⏳ **${p.title}**：${p.summary}`)
          .join("\n")}`
      : "";

  const assistantSummary = [
    pendingRows.length > 0
      ? `已完成项目「${project.name}${project.code ? ` ${project.code}` : ""}」独立组自动发布，其余 ${pendingRows.length} 项保留待确认：`
      : `已完成项目「${project.name}${project.code ? ` ${project.code}` : ""}」的后台核实与发布：`,
    groupCounts.failedCount
      ? `有 ${groupCounts.failedCount} 项未通过核验，未写入档案，请查看处理详情。`
      : "",
    validatedFacts.length > 0 ? `**新增记录**\n${factSummaryLine}` : "",
    validatedPeople.length > 0 ? `\n**人物动态更新**\n${peopleSummaryLine}` : "",
    actions.length ? `请去「待办」核对 ${actions.length} 件事的负责人、对接人和截止时间。` : "",
    pendingSummaryLine,
  ]
    .filter(Boolean)
    .join("\n");

  const partialPublishPending: PartialPublishPendingMeta | null =
    pendingRows.length > 0 && grouped.pendingConfirmation
      ? {
          waitingReason: grouped.firstWaitingReason ?? grouped.pendingConfirmation.kind,
          pendingConfirmation: grouped.pendingConfirmation,
          groupCounts,
          publishedPlanItemIds: autoRows.map((r) => r.id),
          pendingPlanItemIds: pendingRows.map((r) => r.id),
        }
      : null;

  return {
    ok: true,
    mode: "publish",
    impactPlan: grouped.impactPlan,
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
      linkUpdates,
      files: candidateFiles,
      assistantSummary,
      decision: grouped.impactPlan.overallDecision,
      impactPlan: grouped.impactPlan,
      groupCounts,
      publishedPlanItemIds: autoRows.map((r) => r.id),
      partialPublishPending,
      allowManualOverridePaths: [...grouped.allowManualOverridePaths],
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

import crypto from "node:crypto";
import { firstAction } from "@cangting/shared";
import type {
  ActionRoadmapPayload,
  ProjectCreateInput,
  TruthReconciliationPayload,
} from "@cangting/shared";
import { allowed } from "../../attention.js";
import { recentRuns } from "../../db/agent-run-repository.js";
import { listKnowledgeCards } from "../../db/knowledge-repository.js";
import { materialCountsByProject, projectMaterialsByUpdate } from "../../db/material-repository.js";
import {
  findProject,
  insertProject,
  listProjectCodes,
  projectsByUpdate,
} from "../../db/project-repository.js";
import { seedSceneC } from "../../db/seed.js";
import { attentionEnabled } from "../../vault/impact-planner.js";
import { getProjectCurrentRevisionId } from "../../vault/publish-service.js";
import { getPeopleGraph, getVaultTree } from "../../vault/vault-manager.js";

export { findProject as getProject } from "../../db/project-repository.js";

function computeProjectPipelineMeta(params: {
  stageText: string;
  materialCount: number;
  totalActions: number;
  completedActions: number;
}): {
  stageIndex: number;
  stageLabel: string;
  readinessPct: number;
} {
  const { stageText, materialCount, totalActions, completedActions } = params;
  if (materialCount === 0) {
    return { stageIndex: 1, stageLabel: "初次摸底", readinessPct: 10 };
  }
  let stageIndex = 2;
  if (/(签约|合同|交付|验收|成交)/.test(stageText)) {
    stageIndex = 5;
  } else if (/(排期|借测|进场|演示)/.test(stageText)) {
    stageIndex = 4;
  } else if (/(报价|估价|商务)/.test(stageText) && !/暂缓/.test(stageText)) {
    stageIndex = 3;
  } else if (totalActions > 0 && completedActions === totalActions) {
    stageIndex = 3;
  } else {
    stageIndex = 2;
  }
  const labels = ["", "初次摸底", "核实纠偏", "分项报价", "工程排期", "签约交付"];
  const actionRatio = totalActions > 0 ? completedActions / totalActions : 0;
  const stageBase = (stageIndex - 1) * 20;
  const withinStage = Math.round(actionRatio * 20);
  const readinessPct = Math.min(98, Math.max(12, stageBase + withinStage));
  return {
    stageIndex,
    stageLabel: labels[stageIndex] ?? "核实纠偏",
    readinessPct,
  };
}

export function listProjects(scope: ReadonlySet<string>) {
  const list = projectsByUpdate();
  const allCards = listKnowledgeCards();
  const materialCountByProject = materialCountsByProject();

  const cardsByProject = new Map<string, typeof allCards>();
  for (const card of allCards) {
    const bucket = cardsByProject.get(card.projectId);
    if (bucket) bucket.push(card);
    else cardsByProject.set(card.projectId, [card]);
  }

  return list
    .filter((p) => allowed(p.id) && scope.has(p.id))
    .map((p) => {
      const pCards = cardsByProject.get(p.id) ?? [];
      const truthCard = pCards.find((card) => card.cardType === "truth_reconciliation");
      const roadmapCard = pCards.find((card) => card.cardType === "action_roadmap");

      const truth = truthCard?.payload as unknown as TruthReconciliationPayload | undefined;
      const roadmap = roadmapCard?.payload as unknown as ActionRoadmapPayload | undefined;

      const actions = Array.isArray(roadmap?.actions) ? roadmap.actions : [];
      const pendingActions = actions.filter((a) => !a.completed);
      const pendingActionCount = pendingActions.length;
      const totalActionCount = actions.length;
      const completedActionCount = totalActionCount - pendingActionCount;
      const highConflictCount = Array.isArray(truth?.conflicts)
        ? truth.conflicts.filter((conflict) => conflict.severity === "high").length
        : 0;
      const materialCount = materialCountByProject.get(p.id) ?? 0;

      const topPending = firstAction(actions);
      const stageText = truth?.projectStage || p.currentStage;
      const pipeline = computeProjectPipelineMeta({
        stageText,
        materialCount,
        totalActions: totalActionCount,
        completedActions: completedActionCount,
      });

      const urgentCount = pendingActions.filter((a) => a.urgency === "urgent").length;

      return {
        ...p,
        attentionEnabled: attentionEnabled(p.id),
        materialCount,
        noteCount: getVaultTree(p.id).filter((n) => n.category === "projects").length,
        peopleCount: getPeopleGraph({ projectId: p.id, excludeSales: true }).people.length,
        currentRevisionId: getProjectCurrentRevisionId(p.id),
        stats: {
          pendingActionCount,
          totalActionCount,
          completedActionCount,
          highConflictCount,
          blockerCount: highConflictCount,
          urgentCount,
          materialCount,
          nextDeadline: topPending?.deadline ?? null,
          nextActionTitle: topPending?.title ?? null,
          stageIndex: pipeline.stageIndex,
          stageLabel: pipeline.stageLabel,
          readinessPct: pipeline.readinessPct,
          summary: typeof truth?.summary === "string" ? truth.summary : "",
        },
      };
    })
    .sort((a, b) => {
      const aUrg =
        (a.stats.urgentCount ?? 0) * 10 +
        (a.stats.highConflictCount ?? 0) * 3 +
        (a.stats.pendingActionCount ?? 0);
      const bUrg =
        (b.stats.urgentCount ?? 0) * 10 +
        (b.stats.highConflictCount ?? 0) * 3 +
        (b.stats.pendingActionCount ?? 0);
      if (bUrg !== aUrg) return bUrg - aUrg;
      return b.updatedAt - a.updatedAt;
    });
}

export function createProject(body: ProjectCreateInput) {
  const now = Date.now();
  const id = `proj-${crypto.randomUUID().slice(0, 8)}`;
  const maxCode = listProjectCodes().reduce(
    (n, p) => Math.max(n, Number(/^CT-(\d{1,10})$/i.exec(p.code)?.[1] ?? 0)),
    26114,
  );
  const created = {
    id,
    code: body.code || `CT-${maxCode + 1}`,
    name: body.name,
    sceneTag: body.sceneTag,
    ownerOrg: body.ownerOrg,
    channelOrg: body.channelOrg ?? null,
    salesRep: body.salesRep,
    companyBackground: body.companyBackground,
    currentStage: body.currentStage,
    estimatedAmount: body.estimatedAmount,
    updatedAt: now,
  };
  insertProject(created);
  return {
    ...created,
    materialCount: 0,
    noteCount: 0,
    peopleCount: 0,
    currentRevisionId: null,
  };
}

export function getProjectDetail(projectId: string) {
  const project = findProject(projectId);
  if (!project) return null;
  const materials = projectMaterialsByUpdate(projectId);

  const cards = listKnowledgeCards(projectId);

  const runs = recentRuns(projectId, 10);
  return {
    project,
    materials,
    cards,
    latestRun: runs[0] ?? null,
    runHistory: runs.map((r) => ({
      id: r.id,
      status: r.status,
      triggerReason: r.triggerReason,
      modelName: r.modelName,
      policyViolationsIntercepted: r.policyViolationsIntercepted,
      durationMs: r.durationMs,
      diffSummary: r.diffSummary,
      createdAt: r.createdAt,
    })),
  };
}

export function resetDemoProject(projectId: string, demoEnabled: boolean) {
  if (!["scene-c-yanhu", "cross-ct-26110", "scene-a-wanyu"].includes(projectId)) {
    return { error: "仅支持重置预置演示项目", status: 400 as const };
  }
  const existingDemo = findProject(projectId);
  if (!demoEnabled && !existingDemo) {
    return { error: "未启用演示模式，禁止通过 reset 注入预置数据", status: 403 as const };
  }
  seedSceneC(true);
  return { ok: true as const, message: "已重置场景 C 至初始状态" };
}

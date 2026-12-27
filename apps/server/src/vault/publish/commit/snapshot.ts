import type { KnowledgeVault } from "@cangting/shared";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { agentRuns, knowledgeCards, structuredFacts } from "../../../db/schema.js";
import { invalidateDrafts } from "../../draft-review.js";
import { applyReplies } from "../../follow-up.js";
import { attentionEnabled, moneyField } from "../../impact-planner.js";
import { actionEvidence, applyScopeChanges, mergeActions } from "../../sales-actions.js";
import type { CommitContext } from "./context.js";

export function commitSnapshot(
  { candidate, revisionId, now, project }: CommitContext,
  businessFactIds: string[],
) {
  const allProjectFacts = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, candidate.projectId))
    .all();
  const activeVerifiedFacts = allProjectFacts.filter(
    (f) => !f.supersededByFactId && !f.validUntil && f.status === "verified",
  );
  const activeLimitFact = [...activeVerifiedFacts].reverse().find((f) => moneyField(f) === "limit");
  const activeEstimateFact = [...activeVerifiedFacts]
    .reverse()
    .find((f) => moneyField(f) === "estimate");
  const primaryBudgetFact = activeLimitFact ?? activeEstimateFact;
  const approvalFacts = activeVerifiedFacts.filter((f) =>
    /审批|批复|批准|预算/.test(`${f.predicate} ${f.title} ${f.statement} ${f.value}`),
  );
  const hasExplicitApproved = approvalFacts.some((f) => {
    const blob = `${f.value} ${f.statement}`;
    return (
      /(?:已|已经|正式|完成)(?:批复|批准|审批|获批)/.test(blob) &&
      !/(?:还未|仍未|尚未|暂未|未|还没)(?:批复|批准|审批|获批)/.test(blob)
    );
  });
  const isBudgetUnapproved =
    !hasExplicitApproved &&
    approvalFacts.some((f) =>
      /(?:还未|仍未|尚未|暂未|未|还没)(?:批复|批准|审批|获批)/.test(`${f.value} ${f.statement}`),
    );
  const derivedBudgetStatus = primaryBudgetFact
    ? `${primaryBudgetFact.value}${
        isBudgetUnapproved && !/未批复|未批准|未审批/.test(primaryBudgetFact.value)
          ? "（仍未批复）"
          : ""
      }`
    : project.estimatedAmount || "待补充";
  const compatVault: KnowledgeVault = {
    truthReconciliation: {
      summary: candidate.projectSummary,
      projectStage: candidate.projectStage,
      budgetStatus: derivedBudgetStatus,
      timelineOverview: "已接入首条实测事实",
      conflicts: [],
      crossProjectNoise: [],
    },
    stakeholderProtocol: {
      stakeholders: candidate.people.map((p) => ({
        id: p.id,
        name: p.name,
        org: p.org,
        roleType: p.roleType,
        stance: p.stance,
        coreConcerns: p.coreConcerns,
        evidence: p.anchors.map((a) => ({
          materialId: a.materialId,
          materialTitle: a.materialTitle,
          quote: a.quote,
          speaker: a.speaker,
          timestamp: a.timestamp,
        })),
      })),
      communicationRedlines: [],
    },
    techBoundary: {
      asrCorrections: [],
      capabilityItems: [],
      missingParameters: [],
    },
    actionRoadmap: mergeActions(candidate.projectId, candidate.actions ?? []),
    isolatedDrafts: { drafts: [] },
  };

  if (attentionEnabled(candidate.projectId)) {
    const prior = db
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.projectId, candidate.projectId), eq(agentRuns.status, "completed")))
      .orderBy(desc(agentRuns.createdAt))
      .get()?.vaultSnapshot;
    if (prior) {
      compatVault.techBoundary = prior.techBoundary;
      compatVault.isolatedDrafts = prior.isolatedDrafts;
      compatVault.stakeholderProtocol = {
        ...prior.stakeholderProtocol,
        stakeholders: [
          ...prior.stakeholderProtocol.stakeholders.filter(
            (s) => !candidate.people.some((p) => p.id === s.id),
          ),
          ...compatVault.stakeholderProtocol.stakeholders,
        ],
      };
      compatVault.truthReconciliation = {
        ...prior.truthReconciliation,
        projectStage: candidate.projectStage,
      };
    }
    invalidateDrafts(
      compatVault,
      candidate.facts.filter((f) => businessFactIds.includes(f.id)).map((f) => f.predicate),
    );
    const missing = compatVault.techBoundary.missingParameters;
    for (const f of candidate.facts) {
      if (f.category === "missing_param" && !missing.some((m) => m.id === f.id))
        missing.push({
          id: f.id,
          paramName: f.title,
          blockingStep: "研发评估",
          whyCritical: f.statement,
          askWhom: f.relatedPeople[0] ?? "待确认",
          evidence: f.anchors.map(actionEvidence),
        });
      if (
        f.predicate === "业务原话/原估" &&
        !prior?.truthReconciliation.budgetStatus.includes("上限")
      )
        compatVault.truthReconciliation.budgetStatus = `原估 ${f.value}`;
      if (f.supersedesFactId && f.predicate.endsWith("水深范围")) {
        const index = missing.findIndex((m) => m.id === f.supersedesFactId);
        if (index >= 0) missing.splice(index, 1);
      }
    }
    const newLimit = candidate.facts.find(
      (f) => f.predicate.startsWith("业务原话/新上限") && f.status === "pending",
    );
    if (newLimit) {
      const current = compatVault.truthReconciliation.budgetStatus.split(" · 待确认上限")[0];
      compatVault.truthReconciliation.budgetStatus = `${current} · 待确认上限 ${newLimit.value}`;
    }
    applyReplies(
      candidate.projectId,
      compatVault.actionRoadmap.actions,
      candidate.facts
        .filter((f) => businessFactIds.includes(f.id))
        .flatMap((f) => f.anchors.map(actionEvidence)),
      now,
    );
    applyScopeChanges(
      compatVault.actionRoadmap,
      candidate.facts.map((f) => ({ ...f, evidence: f.anchors.map(actionEvidence) })),
    );
  }
  const runId = `run-${revisionId}`;
  const existingRun = db.select().from(agentRuns).where(eq(agentRuns.id, runId)).get();
  if (!existingRun) {
    db.insert(agentRuns)
      .values({
        id: runId,
        projectId: candidate.projectId,
        status: "completed",
        triggerReason: `后台归档任务 ${candidate.taskId}`,
        modelName: candidate.modelName,
        traceEvents: [],
        diffSummary: [
          {
            cardType: "truth_reconciliation",
            cardTitle: "项目背景与事实索引",
            changeType: "added",
            summary: `发布 ${allProjectFacts.length} 条核实事实`,
            details: candidate.facts.map((f) => f.statement),
          },
        ],
        vaultSnapshot: compatVault,
        policyViolationsIntercepted: 0,
        durationMs: 0,
        createdAt: now,
      })
      .run();
  }

  if (attentionEnabled(candidate.projectId)) {
    db.update(knowledgeCards)
      .set({ payload: compatVault.isolatedDrafts, runId, updatedAt: now })
      .where(
        and(
          eq(knowledgeCards.projectId, candidate.projectId),
          eq(knowledgeCards.cardType, "isolated_drafts"),
        ),
      )
      .run();
    const payload = compatVault.techBoundary;
    const change = {
      runId,
      payload,
      updatedAt: now,
      changeStatus: "updated" as const,
      changeSummary: "同步参数",
    };
    db.insert(knowledgeCards)
      .values({
        id: `${candidate.projectId}:tech_boundary`,
        projectId: candidate.projectId,
        cardType: "tech_boundary",
        title: "技术边界",
        ...change,
      })
      .onConflictDoUpdate({ target: knowledgeCards.id, set: change })
      .run();
  }
  if (
    candidate.actions?.length ||
    (attentionEnabled(candidate.projectId) && compatVault.actionRoadmap.actions.length)
  ) {
    const payload = compatVault.actionRoadmap;
    const change = {
      runId,
      payload,
      updatedAt: now,
      changeStatus: "updated" as const,
      changeSummary: "归档销售待办",
    };
    db.insert(knowledgeCards)
      .values({
        id: `${candidate.projectId}:action_roadmap`,
        projectId: candidate.projectId,
        cardType: "action_roadmap",
        title: "分阶段推进路线卡",
        ...change,
      })
      .onConflictDoUpdate({ target: knowledgeCards.id, set: change })
      .run();
  }

  db.delete(knowledgeCards)
    .where(
      and(
        eq(knowledgeCards.projectId, candidate.projectId),
        eq(knowledgeCards.cardType, "truth_reconciliation"),
      ),
    )
    .run();
  db.insert(knowledgeCards)
    .values({
      id: `${candidate.projectId}:truth_reconciliation`,
      projectId: candidate.projectId,
      runId,
      cardType: "truth_reconciliation",
      title: "项目背景与核实事实",
      payload: compatVault.truthReconciliation as unknown as Record<string, unknown>,
      changeStatus: "updated",
      changeSummary: candidate.projectSummary,
      updatedAt: now,
    })
    .run();
}

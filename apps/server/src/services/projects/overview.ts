import { recentRuns } from "../../db/agent-run-repository.js";
import { recentUserRevisions } from "../../db/knowledge-repository.js";
import { projectMaterialsByUpdate } from "../../db/material-repository.js";
import { findProject } from "../../db/project-repository.js";
import { getDecisionChain } from "../../vault/decision-chain.js";
import { attentionEnabled } from "../../vault/impact-planner.js";
import {
  getProjectCurrentRevisionId,
  listStructuredFactsForProject,
} from "../../vault/publish-service.js";
import {
  buildDeterministicFactsWithAnchors,
  getLatestCompletedVault,
  getPeopleGraph,
  getVaultTree,
} from "../../vault/vault-manager.js";

export function getVaultOverview(projectId: string, scope?: ReadonlySet<string>) {
  const project = findProject(projectId);
  if (!project) return null;
  const notes = getVaultTree(projectId);
  const people = getPeopleGraph({ projectId, scope }).people;

  const materials = projectMaterialsByUpdate(projectId);
  const runs = recentRuns(projectId, 20);
  const latestVault = getLatestCompletedVault(projectId);
  const structuredProjectFacts = listStructuredFactsForProject(projectId);
  const legacyFacts = latestVault ? buildDeterministicFactsWithAnchors(latestVault, materials) : [];
  const mergedFactMap = new Map(structuredProjectFacts.map((f) => [f.id, f]));
  for (const lf of legacyFacts) {
    if (!mergedFactMap.has(lf.id)) {
      mergedFactMap.set(lf.id, lf);
    }
  }
  const deterministicFacts = [...mergedFactMap.values()];

  return {
    project,
    decisionProgress: getDecisionChain(projectId)?.progress,
    attentionEnabled: attentionEnabled(projectId),
    currentRevisionId: getProjectCurrentRevisionId(projectId),
    notes,
    people,
    snapshots: [
      ...recentUserRevisions(projectId, 20).map((r) => ({
        id: r.id,
        status: "completed",
        triggerReason: r.summary,
        modelName: "手动修订",
        diffSummary: [{ cardType: "manual", cardTitle: r.notePath, summary: r.afterExcerpt }],
        policyViolationsIntercepted: 0,
        durationMs: null,
        createdAt: r.createdAt,
      })),
      ...runs.map((r) => ({
        id: r.id,
        status: r.status,
        triggerReason: r.triggerReason,
        modelName: r.modelName,
        diffSummary: r.diffSummary,
        policyViolationsIntercepted: r.policyViolationsIntercepted,
        durationMs: r.durationMs,
        createdAt: r.createdAt,
      })),
    ]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 20),
    deterministicFacts,
    materials,
  };
}

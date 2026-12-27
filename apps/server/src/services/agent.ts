import crypto from "node:crypto";
import type { AgentTraceEvent } from "@cangting/shared";
import { askVaultAdvisor } from "../agent/agents/advisor.js";
import { runKnowledgeVaultAgent } from "../agent/agents/vault-builder.js";
import { type RuntimeLlmSettings, resolveLlmSettings } from "../agent/runtime/settings.js";
import { insertAgentRun, lastCompletedRun } from "../db/agent-run-repository.js";
import { orderedProjectMaterials, projectMaterialsByUpdate } from "../db/material-repository.js";
import { findProject, updateProjectStage } from "../db/project-repository.js";
import type { ProjectRow } from "../db/schema.js";
import { persistVaultCards } from "../vault/cards.js";
import { computeVaultDiff } from "../vault/diff-engine.js";
import { mergeActions } from "../vault/sales-actions.js";
import { getLatestCompletedVault, syncObsidianVaultFromRun } from "../vault/vault-manager.js";

export function prepareProjectRun(projectId: string) {
  const project = findProject(projectId);
  if (!project) return null;
  return {
    project,
    materials: projectMaterialsByUpdate(projectId),
    previousRun: lastCompletedRun(projectId),
  };
}

export async function runProjectAgent(
  { project, materials, previousRun }: NonNullable<ReturnType<typeof prepareProjectRun>>,
  body: { triggerReason?: string; llmOverride?: Partial<RuntimeLlmSettings> },
  signal: AbortSignal,
  sendEvent: (event: AgentTraceEvent) => Promise<void>,
) {
  const projectId = project.id;
  const runId = `run-${crypto.randomUUID().slice(0, 10)}`;
  const triggerReason = body.triggerReason ?? "用户手动触发重新整理知识卡片仓库";

  try {
    const result = await runKnowledgeVaultAgent({
      project,
      materials,
      triggerReason,
      llmOverride: body.llmOverride,
      signal,
      onTrace: (ev) => {
        void sendEvent(ev);
      },
    });

    result.vault.actionRoadmap = mergeActions(
      projectId,
      result.vault.actionRoadmap.actions,
      materials,
    );
    const { diffSummary, changeMap } = computeVaultDiff(previousRun?.vaultSnapshot, result.vault);

    const now = Date.now();
    insertAgentRun({
      id: runId,
      projectId,
      status: "completed",
      triggerReason,
      modelName: result.modelName,
      traceEvents: result.traceEvents,
      diffSummary,
      vaultSnapshot: result.vault,
      policyViolationsIntercepted: result.policyViolationsIntercepted,
      durationMs: result.durationMs,
      createdAt: now,
    });

    persistVaultCards({
      projectId,
      runId,
      vault: result.vault,
      changeMap,
    });

    syncObsidianVaultFromRun({
      project,
      materials,
      vault: result.vault,
      previousVault: previousRun?.vaultSnapshot ?? null,
      source: "agent_ingest",
      resetVault: false,
    });

    updateProjectStage(projectId, result.vault.truthReconciliation.projectStage, now);

    await sendEvent({
      type: "complete",
      runId,
      durationMs: result.durationMs,
      diffSummary,
      timestamp: Date.now(),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    insertAgentRun({
      id: runId,
      projectId,
      status: "failed",
      triggerReason,
      modelName: resolveLlmSettings(body.llmOverride).model,
      traceEvents: [
        {
          type: "error",
          message,
          timestamp: Date.now(),
        },
      ],
      diffSummary: [],
      vaultSnapshot: null,
      policyViolationsIntercepted: 0,
      durationMs: 0,
      createdAt: Date.now(),
    });

    await sendEvent({
      type: "error",
      message,
      timestamp: Date.now(),
    });
  }
}

export function askProjectAdvisor(
  project: ProjectRow,
  input: Omit<Parameters<typeof askVaultAdvisor>[0], "project" | "materials" | "currentVault">,
) {
  return askVaultAdvisor({
    ...input,
    project,
    materials: orderedProjectMaterials(project.id),
    currentVault: getLatestCompletedVault(project.id),
  });
}

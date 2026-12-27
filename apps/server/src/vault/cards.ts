import type { KnowledgeCardType, KnowledgeVault } from "@cangting/shared";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { agentRuns, knowledgeCards } from "../db/schema.js";
import { readRoadmap } from "./sales-actions.js";

const CARD_META: Array<{
  cardType: KnowledgeCardType;
  key: keyof KnowledgeVault;
  title: string;
}> = [
  {
    cardType: "truth_reconciliation",
    key: "truthReconciliation",
    title: "项目现状与冲突",
  },
  {
    cardType: "stakeholder_protocol",
    key: "stakeholderProtocol",
    title: "相关人员与沟通红线",
  },
  {
    cardType: "tech_boundary",
    key: "techBoundary",
    title: "技术评估与能力边界",
  },
  {
    cardType: "action_roadmap",
    key: "actionRoadmap",
    title: "下一步待办",
  },
  {
    cardType: "isolated_drafts",
    key: "isolatedDrafts",
    title: "沟通草稿",
  },
];

export function persistVaultCards(params: {
  projectId: string;
  runId: string;
  vault: KnowledgeVault;
  changeMap?: Record<
    KnowledgeCardType,
    { changeType: "added" | "updated" | "resolved" | "unchanged"; summary: string }
  >;
}): void {
  const now = Date.now();
  db.delete(knowledgeCards).where(eq(knowledgeCards.projectId, params.projectId)).run();

  for (const meta of CARD_META) {
    const change = params.changeMap?.[meta.cardType];
    db.insert(knowledgeCards)
      .values({
        id: `${params.projectId}:${meta.cardType}`,
        projectId: params.projectId,
        runId: params.runId,
        cardType: meta.cardType,
        title: meta.title,
        payload: params.vault[meta.key] as unknown as Record<string, unknown>,
        changeStatus: change?.changeType ?? "unchanged",
        changeSummary: change?.summary ?? null,
        updatedAt: now,
      })
      .run();
  }
}

export function getLatestCompletedVault(projectId: string): KnowledgeVault | null {
  const latestRun = db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.projectId, projectId), eq(agentRuns.status, "completed")))
    .orderBy(desc(agentRuns.createdAt))
    .limit(1)
    .get();
  return latestRun?.vaultSnapshot
    ? { ...latestRun.vaultSnapshot, actionRoadmap: readRoadmap(projectId) }
    : null;
}

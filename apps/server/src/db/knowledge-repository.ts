import type { ActionRoadmapPayload } from "@cangting/shared";
import { and, desc, eq } from "drizzle-orm";
import { db, sqlite } from "./index.js";
import { knowledgeCards, vaultRevisions } from "./schema.js";

export function listKnowledgeCards(projectId?: string) {
  return db
    .select()
    .from(knowledgeCards)
    .where(projectId === undefined ? undefined : eq(knowledgeCards.projectId, projectId))
    .all();
}

export function recentUserRevisions(projectId: string, limit: number) {
  return db
    .select()
    .from(vaultRevisions)
    .where(and(eq(vaultRevisions.projectId, projectId), eq(vaultRevisions.source, "user_edit")))
    .orderBy(desc(vaultRevisions.createdAt))
    .limit(limit)
    .all();
}

function findActionRoadmap(projectId: string) {
  const card = db
    .select()
    .from(knowledgeCards)
    .where(
      and(eq(knowledgeCards.projectId, projectId), eq(knowledgeCards.cardType, "action_roadmap")),
    )
    .get();
  if (!card) return undefined;
  return {
    id: card.id,
    runId: card.runId,
    payload: card.payload as unknown as ActionRoadmapPayload,
  };
}

export function withActionRoadmap<T>(
  projectId: string,
  edit: (card: ReturnType<typeof findActionRoadmap>) => T,
) {
  return sqlite.transaction(() => edit(findActionRoadmap(projectId))).immediate();
}

export function saveActionRoadmap(cardId: string, runId: string, payload: ActionRoadmapPayload) {
  db.update(knowledgeCards)
    .set({ runId, payload: payload as unknown as Record<string, unknown>, updatedAt: Date.now() })
    .where(eq(knowledgeCards.id, cardId))
    .run();
}

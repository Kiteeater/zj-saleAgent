import type { ChatMessage } from "@cangting/shared";
import { and, asc, count, desc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  type MaterialRow,
  agentRuns,
  chatMessages,
  peopleProfiles,
  sourceMaterials,
  structuredFacts,
  vaultNotes,
} from "../db/schema.js";

export function listProjectMaterials(projectId: string) {
  return db.select().from(sourceMaterials).where(eq(sourceMaterials.projectId, projectId)).all();
}

export function orderedProjectMaterials(projectId: string, breakTiesByDate = false) {
  const order = [asc(sourceMaterials.sortOrder)];
  if (breakTiesByDate) order.push(asc(sourceMaterials.updatedAt));
  return db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, projectId))
    .orderBy(...order)
    .all();
}

export function countProjectMaterials(projectId: string) {
  return (
    db
      .select({ total: count() })
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, projectId))
      .get()?.total ?? 0
  );
}

export function insertMaterial(row: MaterialRow) {
  db.insert(sourceMaterials).values(row).run();
}

export function findProjectMaterial(projectId: string, id: string) {
  return db
    .select()
    .from(sourceMaterials)
    .where(and(eq(sourceMaterials.id, id), eq(sourceMaterials.projectId, projectId)))
    .get();
}

export function materialExists(id: string) {
  return !!db
    .select({ id: sourceMaterials.id })
    .from(sourceMaterials)
    .where(eq(sourceMaterials.id, id))
    .get();
}

export function listLinkedPeople(ids: ReadonlySet<string>) {
  return db
    .select()
    .from(peopleProfiles)
    .all()
    .filter((p) => ids.has(p.id));
}

export function listProjectFacts(projectId: string) {
  return db.select().from(structuredFacts).where(eq(structuredFacts.projectId, projectId)).all();
}

export function saveChatMessage(
  { citations, ...message }: ChatMessage,
  conversationId = "default",
) {
  db.insert(chatMessages)
    .values({ ...message, conversationId, citationsJson: citations ?? [] })
    .run();
}

export function saveAgentRun(row: typeof agentRuns.$inferInsert) {
  db.insert(agentRuns).values(row).run();
}

export function recentChatHistory(projectId: string, currentId: string, conversationId: string) {
  return db
    .select()
    .from(chatMessages)
    .where(
      and(eq(chatMessages.projectId, projectId), eq(chatMessages.conversationId, conversationId)),
    )
    .orderBy(desc(chatMessages.createdAt))
    .limit(9)
    .all()
    .reverse()
    .filter((m) => m.id !== currentId)
    .slice(-8);
}

export function listNoteVersions(projectId: string) {
  return db
    .select({ path: vaultNotes.path, version: vaultNotes.version })
    .from(vaultNotes)
    .where(eq(vaultNotes.projectId, projectId))
    .orderBy(asc(vaultNotes.path))
    .all();
}

export function getLinkedPersonIdsForProject(projectId: string, projectCode: string): Set<string> {
  return new Set(
    db
      .select()
      .from(peopleProfiles)
      .all()
      .filter((p) =>
        p.linkedProjects.some((lp) => lp.projectId === projectId || lp.projectCode === projectCode),
      )
      .map((p) => p.id),
  );
}

export function queryProjectFacts(
  projectId: string,
  args: { keyword?: string; status?: string; includeSuperseded?: boolean },
) {
  const kw = args.keyword?.trim().toLowerCase() ?? "";
  return db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, projectId))
    .orderBy(desc(structuredFacts.createdAt))
    .all()
    .filter((f) => {
      if (!args.includeSuperseded && f.supersededByFactId) return false;
      if (args.status && f.status !== args.status) return false;
      if (kw) {
        const hay =
          `${f.subject} ${f.predicate} ${f.value} ${f.title} ${f.statement}`.toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
}

import type { ChatMessage } from "@cangting/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { chatMessages, peopleProfiles, structuredFacts, vaultNotes } from "../db/schema.js";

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

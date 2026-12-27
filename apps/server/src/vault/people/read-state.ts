import type { ChatPersonAlertChange, PersonProfile } from "@cangting/shared";
import { and, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  type MaterialRow,
  type PersonProfileRow,
  peopleProfiles,
  personProjectMemberships,
  vaultNotes,
} from "../../db/schema.js";
import { inferMaterialMetadata } from "../file-parser.js";
import { writeDiskNote } from "../notes/write.js";
import { findPersonRow, resolveCanonicalPersonIdentity } from "./identity.js";

export function flagPeopleUnreadFromMaterials(
  projectId: string,
  newMaterials: MaterialRow[],
): ChatPersonAlertChange[] {
  const allPeople = db.select().from(peopleProfiles).all();
  const changed: ChatPersonAlertChange[] = [];
  const now = Date.now();

  for (const mat of newMaterials) {
    const meta = inferMaterialMetadata({ fileName: mat.title, content: mat.content });
    const detectedIds = new Set(
      meta.detectedPeople.map((name) => resolveCanonicalPersonIdentity(name).id),
    );

    for (const person of allPeople) {
      const matched =
        detectedIds.has(person.id) ||
        person.aliases.some((alias) => alias.length >= 2 && mat.content.includes(alias));
      if (!matched) continue;

      const summary = `新导入材料「${mat.title}」提及 ${person.name}`;
      db.update(peopleProfiles)
        .set({ hasUnreadUpdate: true, unreadSummary: summary, updatedAt: now })
        .where(eq(peopleProfiles.id, person.id))
        .run();

      // Sync unread badge in person markdown frontmatter on disk & DB
      const note = db.select().from(vaultNotes).where(eq(vaultNotes.path, person.notePath)).get();
      if (note) {
        const nextContent = note.content
          .replace(/^unread:\s*(true|false)$/m, "unread: true")
          .replace(/- \*\*状态标记\*\*：.*/, (line) =>
            line.replace("⚪ 已阅", "🔵 有新信息待查阅"),
          );
        if (nextContent !== note.content) {
          db.update(vaultNotes)
            .set({ content: nextContent, updatedAt: now })
            .where(eq(vaultNotes.path, note.path))
            .run();
          writeDiskNote(note.path, nextContent);
        }
      }

      if (!changed.some((c) => c.personId === person.id)) {
        changed.push({
          personId: person.id,
          name: person.name,
          hasUnreadUpdate: true,
          hasRedlineAlert: person.hasRedlineAlert,
          summary,
        });
      }
    }
  }

  // Keep project reference validated cleanly if needed later
  void projectId;
  return changed;
}

export function setPersonReadState(
  person: PersonProfileRow,
  unread: boolean,
  summary: string | null,
  projectId?: string,
) {
  const now = Date.now();
  db.update(peopleProfiles)
    .set({
      hasUnreadUpdate: unread,
      unreadSummary: summary,
      updatedAt: now,
    })
    .where(eq(peopleProfiles.id, person.id))
    .run();

  if (projectId) {
    db.update(personProjectMemberships)
      .set({
        hasUnreadUpdate: unread,
        unreadSummary: summary,
        updatedAt: now,
      })
      .where(
        and(
          eq(personProjectMemberships.personId, person.id),
          eq(personProjectMemberships.projectId, projectId),
        ),
      )
      .run();
  } else {
    db.update(personProjectMemberships)
      .set({
        hasUnreadUpdate: unread,
        unreadSummary: summary,
        updatedAt: now,
      })
      .where(eq(personProjectMemberships.personId, person.id))
      .run();
  }

  const note = db.select().from(vaultNotes).where(eq(vaultNotes.path, person.notePath)).get();
  if (note && !note.releaseFilePath) {
    const nextContent = note.content
      .replace(/^unread:\s*(true|false)$/m, `unread: ${unread}`)
      .replace(/- \*\*状态标记\*\*：.*/, (line) =>
        unread
          ? line.replace("⚪ 已阅", "🔵 有新信息待查阅")
          : line.replace("🔵 有新信息待查阅", "⚪ 已阅"),
      );
    if (nextContent !== note.content) {
      db.update(vaultNotes)
        .set({ content: nextContent, updatedAt: now })
        .where(eq(vaultNotes.path, note.path))
        .run();
      writeDiskNote(note.path, nextContent);
    }
  }
}

export function markPersonRead(
  personIdOrSlug: string,
  scope?: ReadonlySet<string>,
): PersonProfile | null {
  const person = findPersonRow(personIdOrSlug);
  if (!person || person.linkedProjects.some((l) => scope && !scope.has(l.projectId))) return null;
  setPersonReadState(person, false, null);
  return db.select().from(peopleProfiles).where(eq(peopleProfiles.id, person.id)).get() ?? null;
}

export function markAllPeopleRead(
  projectId?: string,
  scope?: ReadonlySet<string>,
): { clearedCount: number } {
  const all = db.select().from(peopleProfiles).all();
  let clearedCount = 0;
  for (const p of all) {
    if (!p.hasUnreadUpdate || p.linkedProjects.some((l) => scope && !scope.has(l.projectId)))
      continue;
    if (
      projectId &&
      !p.linkedProjects.some((lp) => lp.projectId === projectId || lp.projectCode === projectId)
    ) {
      continue;
    }
    setPersonReadState(p, false, null, projectId);
    clearedCount++;
  }
  return { clearedCount };
}

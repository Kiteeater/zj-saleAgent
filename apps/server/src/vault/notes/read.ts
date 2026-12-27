import type { VaultNoteDetail, VaultNoteMeta, VaultSearchHit } from "@cangting/shared";
import { asc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  type VaultNoteRow,
  peopleProfiles,
  vaultNotes,
  vaultPathAliases,
} from "../../db/schema.js";
import { queryScopedVaultIndex } from "../derived-index.js";
import { readVerifiedPublishedNoteContent } from "../publish/integrity.js";
import { isReservedInternalVaultPath } from "../storage/files.js";
import { inferModuleKeyFromPath, stableNoteIdForPath } from "../storage/paths.js";
import { normalizeVaultPath } from "./paths.js";

function toNoteMeta(row: VaultNoteRow): VaultNoteMeta {
  const { content: _c, releaseFilePath: _r, ...rest } = row;
  return {
    ...rest,
    noteId: row.noteId ?? stableNoteIdForPath(row.path, row.category, row.projectId, row.personId),
    moduleKey: row.moduleKey ?? inferModuleKeyFromPath(row.path, row.category),
    contentHash: row.contentHash ?? null,
    publishedRevisionId: row.publishedRevisionId ?? null,
    frozen: Boolean(row.frozen),
  };
}

export function getVaultTree(projectId?: string): VaultNoteMeta[] {
  const rows = db
    .select()
    .from(vaultNotes)
    .orderBy(asc(vaultNotes.path))
    .all()
    .filter((r) => !isReservedInternalVaultPath(r.path));

  if (!projectId) {
    return rows.map(toNoteMeta);
  }

  const linkedPersonIds = new Set(
    db
      .select()
      .from(peopleProfiles)
      .all()
      .filter((p) =>
        p.linkedProjects.some((lp) => lp.projectId === projectId || lp.projectCode === projectId),
      )
      .map((p) => p.id),
  );

  const filtered = rows.filter((r) => {
    if (r.category === "rules") return r.projectId === null;
    if (r.category === "projects") return r.projectId === projectId;
    if (r.category === "people") {
      return Boolean(r.personId && linkedPersonIds.has(r.personId));
    }
    return r.projectId === projectId;
  });
  return filtered.map(toNoteMeta);
}

export function getVaultNote(relPathOrId: string): VaultNoteDetail | null {
  let row: VaultNoteRow | undefined;
  if (relPathOrId.startsWith("note-") && !relPathOrId.includes("/")) {
    row = db.select().from(vaultNotes).where(eq(vaultNotes.noteId, relPathOrId)).get();
  } else {
    const normalized = normalizeVaultPath(relPathOrId);
    row = db.select().from(vaultNotes).where(eq(vaultNotes.path, normalized)).get();
    if (!row) {
      const alias = db
        .select()
        .from(vaultPathAliases)
        .where(eq(vaultPathAliases.aliasPath, normalized))
        .get();
      if (alias) {
        row = db.select().from(vaultNotes).where(eq(vaultNotes.path, alias.canonicalPath)).get();
      }
    }
  }
  if (!row) return null;
  const content = readVerifiedPublishedNoteContent(row);
  return {
    ...toNoteMeta(row),
    content,
  };
}

export function searchVault(params: {
  query: string;
  projectId?: string;
  category?: "all" | "notes" | "materials" | "people";
  limit?: number;
}): VaultSearchHit[] {
  return queryScopedVaultIndex(params).hits;
}

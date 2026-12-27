import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { type VaultNoteRow, vaultNotes, vaultRevisions } from "../../db/schema.js";
import { indexProjectDerivedData } from "../derived-index.js";
import { readVerifiedPublishedNoteContent } from "../publish/integrity.js";
import { sha256Hex } from "../storage/files.js";

export function reviseBlock(note: VaultNoteRow, content: string, summary: string) {
  const id = crypto.randomUUID();
  const contentHash = sha256Hex(content);
  const now = Date.now();
  readVerifiedPublishedNoteContent(note);
  db.update(vaultNotes)
    .set({
      content,
      contentHash,
      version: note.version + 1,
      updatedAt: now,
      releaseFilePath: null,
      publishedRevisionId: null,
    })
    .where(eq(vaultNotes.path, note.path))
    .run();
  db.insert(vaultRevisions)
    .values({
      id,
      notePath: note.path,
      projectId: note.projectId,
      source: "user_edit",
      summary,
      contentHash,
      beforeExcerpt: note.content,
      afterExcerpt: content,
      excerptOnly: false,
      createdAt: now,
    })
    .run();
  if (note.projectId) indexProjectDerivedData(note.projectId);
  return id;
}

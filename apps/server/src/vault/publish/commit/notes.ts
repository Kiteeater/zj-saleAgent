import crypto from "node:crypto";
import path from "node:path";
import type { ChatNoteChange } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { vaultNotes, vaultRevisions } from "../../../db/schema.js";
import { persistNoteBlocksInTx } from "../../note-blocks.js";
import type { CommitContext } from "./context.js";

export function commitNotes({ candidate, revisionId, now, releaseDir }: CommitContext) {
  const allowedOverrideSet = new Set(candidate.allowManualOverridePaths ?? []);
  const updatedNotes: ChatNoteChange[] = [];
  for (const fileEntry of candidate.files) {
    const releaseRelPath = path.posix.join(releaseDir, fileEntry.meta.relFilePath);
    const existingNote = db
      .select()
      .from(vaultNotes)
      .where(eq(vaultNotes.path, fileEntry.meta.logicalPath))
      .get();
    if (!existingNote) {
      db.insert(vaultNotes)
        .values({
          path: fileEntry.meta.logicalPath,
          noteId: fileEntry.meta.noteId,
          projectId: fileEntry.meta.projectId,
          personId: fileEntry.meta.personId,
          category: fileEntry.meta.category,
          moduleKey: fileEntry.meta.moduleKey,
          title: fileEntry.meta.title,
          content: fileEntry.content,
          contentHash: fileEntry.meta.sha256,
          publishedRevisionId: revisionId,
          releaseFilePath: releaseRelPath,
          frozen: false,
          tags: fileEntry.tags,
          wikilinks: fileEntry.wikilinks,
          manualOverride: false,
          version: fileEntry.meta.nextVersion,
          updatedAt: now,
        })
        .run();
      updatedNotes.push({
        notePath: fileEntry.meta.logicalPath,
        action: "created",
        summary: `发布 ${fileEntry.meta.title} (${revisionId})`,
      });
    } else {
      db.update(vaultNotes)
        .set({
          manualOverride: allowedOverrideSet.has(fileEntry.meta.logicalPath)
            ? false
            : existingNote.manualOverride,

          noteId: fileEntry.meta.noteId,
          projectId: fileEntry.meta.projectId,
          personId: fileEntry.meta.personId,
          category: fileEntry.meta.category,
          moduleKey: fileEntry.meta.moduleKey,
          title: fileEntry.meta.title,
          content: fileEntry.content,
          contentHash: fileEntry.meta.sha256,
          publishedRevisionId: revisionId,
          releaseFilePath: releaseRelPath,
          frozen: false,
          tags: fileEntry.tags,
          wikilinks: fileEntry.wikilinks,
          version: fileEntry.meta.nextVersion,
          updatedAt: now,
        })
        .where(eq(vaultNotes.path, fileEntry.meta.logicalPath))
        .run();
      updatedNotes.push({
        notePath: fileEntry.meta.logicalPath,
        action: "updated",
        summary: `更新 ${fileEntry.meta.title} (${revisionId})`,
      });
    }

    if (fileEntry.blocks && fileEntry.blocks.length > 0) {
      persistNoteBlocksInTx({
        projectId: candidate.projectId,
        notePath: fileEntry.meta.logicalPath,
        revisionId,
        blocks: fileEntry.blocks,
        now,
      });
    }

    db.insert(vaultRevisions)
      .values({
        id: `vrev-${crypto.randomUUID().slice(0, 10)}`,
        revisionId,
        notePath: fileEntry.meta.logicalPath,
        projectId: fileEntry.meta.projectId,
        source: "agent_ingest",
        summary: `原子发布 ${revisionId}`,
        contentHash: fileEntry.meta.sha256,
        beforeExcerpt: existingNote ? existingNote.content.slice(0, 260) : "",
        afterExcerpt: fileEntry.content.slice(0, 260),
        createdAt: now,
      })
      .run();
  }

  return updatedNotes;
}

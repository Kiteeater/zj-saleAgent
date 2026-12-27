import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ChatNoteChange, VaultFolderCategory, VaultRevisionSource } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { vaultNotes, vaultRevisions } from "../../db/schema.js";
import { sha256Hex } from "../storage/files.js";
import { inferModuleKeyFromPath, stableNoteIdForPath } from "../storage/paths.js";
import { extractWikilinks, preserveManualAnnotation } from "./markdown.js";
import { normalizeVaultPath, resolveDiskVaultPath } from "./paths.js";

export function writeDiskNote(relPath: string, content: string): void {
  const fullPath = resolveDiskVaultPath(relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
}

export function upsertVaultNote(params: {
  relPath: string;
  projectId: string | null;
  personId: string | null;
  category: VaultFolderCategory;
  title: string;
  content: string;
  tags: string[];
  source: VaultRevisionSource;
  summary: string;
  preserveManual?: boolean;
  manualOverride?: boolean;
}): ChatNoteChange | null {
  const normalizedPath = normalizeVaultPath(params.relPath);
  const existing = db.select().from(vaultNotes).where(eq(vaultNotes.path, normalizedPath)).get();
  const finalContent =
    params.preserveManual && existing
      ? preserveManualAnnotation(existing.content, params.content)
      : params.content;
  const wikilinks = extractWikilinks(finalContent);
  const now = Date.now();

  if (!existing) {
    const moduleKey = inferModuleKeyFromPath(normalizedPath, params.category);
    const noteId = stableNoteIdForPath(
      normalizedPath,
      params.category,
      params.projectId,
      params.personId,
    );
    const contentHash = sha256Hex(finalContent);
    db.insert(vaultNotes)
      .values({
        path: normalizedPath,
        noteId,
        projectId: params.projectId,
        personId: params.personId,
        category: params.category,
        moduleKey,
        title: params.title,
        content: finalContent,
        contentHash,
        tags: params.tags,
        wikilinks,
        manualOverride: params.manualOverride ?? false,
        version: 1,
        updatedAt: now,
      })
      .run();
    writeDiskNote(normalizedPath, finalContent);
    db.insert(vaultRevisions)
      .values({
        id: `rev-${crypto.randomUUID().slice(0, 10)}`,
        notePath: normalizedPath,
        projectId: params.projectId,
        source: params.source,
        summary: params.summary,
        contentHash,
        beforeExcerpt: "",
        afterExcerpt: finalContent.slice(0, 260),
        createdAt: now,
      })
      .run();
    return { notePath: normalizedPath, action: "created", summary: params.summary };
  }

  if (existing.content === finalContent && existing.title === params.title) {
    const fullPath = resolveDiskVaultPath(normalizedPath);
    if (!fs.existsSync(fullPath)) {
      writeDiskNote(normalizedPath, finalContent);
    }
    return null;
  }

  const nextVersion = existing.version + 1;
  const contentHash = sha256Hex(finalContent);
  db.update(vaultNotes)
    .set({
      projectId: params.projectId,
      personId: params.personId,
      category: params.category,
      moduleKey: existing.moduleKey ?? inferModuleKeyFromPath(normalizedPath, params.category),
      title: params.title,
      content: finalContent,
      contentHash,
      tags: params.tags,
      wikilinks,
      manualOverride: params.manualOverride ?? false,
      version: nextVersion,
      updatedAt: now,
    })
    .where(eq(vaultNotes.path, normalizedPath))
    .run();
  writeDiskNote(normalizedPath, finalContent);

  db.insert(vaultRevisions)
    .values({
      id: `rev-${crypto.randomUUID().slice(0, 10)}`,
      notePath: normalizedPath,
      projectId: params.projectId,
      source: params.source,
      summary: params.summary,
      contentHash,
      beforeExcerpt: existing.content.slice(0, 260),
      afterExcerpt: finalContent.slice(0, 260),
      createdAt: now,
    })
    .run();

  return {
    notePath: normalizedPath,
    action:
      params.source === "agent_patch" || params.source === "user_edit" ? "patched" : "updated",
    summary: params.summary,
  };
}

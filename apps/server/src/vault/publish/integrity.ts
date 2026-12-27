import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db, getVaultDir } from "../../db/index.js";
import { type VaultNoteRow, vaultNotes, vaultPublishRevisions } from "../../db/schema.js";
import { assertNoSymlinkEscape, sha256Hex } from "../storage/files.js";
import { VaultIntegrityError } from "./errors.js";

export function readVerifiedPublishedNoteContent(note: VaultNoteRow): string {
  if (!note.releaseFilePath || !note.contentHash) {
    return note.content;
  }
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, note.releaseFilePath);
  assertNoSymlinkEscape(vaultRoot, fullPath);

  if (note.frozen) {
    throw new VaultIntegrityError(
      `文档版本已冻结，需从一致备份恢复：${note.path}`,
      note.path,
      note.publishedRevisionId ?? null,
    );
  }

  if (!fs.existsSync(fullPath)) {
    freezeRevisionForCorruptNote(note);
    throw new VaultIntegrityError(
      `已发布文件缺失，已冻结版本：${note.path}`,
      note.path,
      note.publishedRevisionId ?? null,
    );
  }

  const rawBytes = fs.readFileSync(fullPath);
  const actualHash = sha256Hex(rawBytes);
  if (actualHash !== note.contentHash) {
    freezeRevisionForCorruptNote(note);
    throw new VaultIntegrityError(
      `已发布文件校验和不一致，已冻结版本：${note.path}`,
      note.path,
      note.publishedRevisionId ?? null,
    );
  }

  return note.manualOverride ? note.content : rawBytes.toString("utf8");
}

function freezeRevisionForCorruptNote(note: VaultNoteRow): void {
  db.update(vaultNotes).set({ frozen: true }).where(eq(vaultNotes.path, note.path)).run();
  if (note.publishedRevisionId) {
    db.update(vaultPublishRevisions)
      .set({ status: "frozen" })
      .where(eq(vaultPublishRevisions.id, note.publishedRevisionId))
      .run();
    db.update(vaultNotes)
      .set({ frozen: true })
      .where(eq(vaultNotes.publishedRevisionId, note.publishedRevisionId))
      .run();
  }
}

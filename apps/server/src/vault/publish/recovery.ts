import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { asc, eq, inArray } from "drizzle-orm";
import { db, getVaultDir } from "../../db/index.js";
import { vaultNotes, vaultPublishRevisions } from "../../db/schema.js";
import { fsyncDirSync, writeFileDurableSync } from "../storage/files.js";
import { commitStagedRevision } from "./commit/apply.js";
import { notifyCommittedRevision } from "./events.js";
import { copyDirToBackup, makeTreeWritable, verifyDirAgainstManifest } from "./manifest.js";

export function recoverPendingPublications(): {
  resumed: string[];
  notified: string[];
  cleaned: string[];
  frozen: string[];
} {
  const resumed: string[] = [];
  const notified: string[] = [];
  const cleaned: string[] = [];
  const frozen: string[] = [];
  const vaultRoot = path.resolve(getVaultDir());

  const pending = db
    .select()
    .from(vaultPublishRevisions)
    .where(inArray(vaultPublishRevisions.status, ["preparing", "staged", "committed"]))
    .orderBy(asc(vaultPublishRevisions.createdAt))
    .all();

  for (const rev of pending) {
    const stageAbs = path.resolve(vaultRoot, rev.stageDir);
    const releaseAbs = path.resolve(vaultRoot, rev.releaseDir);
    const backupAbs = path.resolve(vaultRoot, "_backups", rev.projectId, rev.id);

    if (rev.status === "committed") {
      notifyCommittedRevision(rev.id);
      notified.push(rev.id);
      continue;
    }

    if (rev.status === "preparing") {
      if (fs.existsSync(releaseAbs) && verifyDirAgainstManifest(releaseAbs, rev.manifestJson)) {
        copyDirToBackup(releaseAbs, backupAbs, rev.manifestJson);
        db.update(vaultPublishRevisions)
          .set({ status: "staged" })
          .where(eq(vaultPublishRevisions.id, rev.id))
          .run();
      } else if (fs.existsSync(stageAbs) && verifyDirAgainstManifest(stageAbs, rev.manifestJson)) {
        fs.mkdirSync(path.dirname(releaseAbs), { recursive: true });
        fs.renameSync(stageAbs, releaseAbs);
        fsyncDirSync(path.dirname(releaseAbs));
        copyDirToBackup(releaseAbs, backupAbs, rev.manifestJson);
        db.update(vaultPublishRevisions)
          .set({ status: "staged" })
          .where(eq(vaultPublishRevisions.id, rev.id))
          .run();
      } else {
        if (fs.existsSync(stageAbs)) {
          fs.rmSync(stageAbs, { recursive: true, force: true });
        }
        db.update(vaultPublishRevisions)
          .set({ status: "aborted" })
          .where(eq(vaultPublishRevisions.id, rev.id))
          .run();
        cleaned.push(rev.id);
        continue;
      }
    }

    if (verifyDirAgainstManifest(releaseAbs, rev.manifestJson)) {
      const commitRes = commitStagedRevision(rev.id);
      if (commitRes.ok) {
        notifyCommittedRevision(rev.id);
        resumed.push(rev.id);
      }
    } else {
      db.update(vaultPublishRevisions)
        .set({ status: "frozen" })
        .where(eq(vaultPublishRevisions.id, rev.id))
        .run();
      frozen.push(rev.id);
    }
  }

  const stagingRoot = path.join(vaultRoot, "_staging");
  if (fs.existsSync(stagingRoot)) {
    const activePreparing = new Set(
      db
        .select({ id: vaultPublishRevisions.id })
        .from(vaultPublishRevisions)
        .where(eq(vaultPublishRevisions.status, "preparing"))
        .all()
        .map((r) => r.id),
    );
    for (const entry of fs.readdirSync(stagingRoot, { withFileTypes: true })) {
      if (!activePreparing.has(entry.name)) {
        fs.rmSync(path.join(stagingRoot, entry.name), { recursive: true, force: true });
        cleaned.push(`orphan:${entry.name}`);
      }
    }
  }

  return { resumed, notified, cleaned, frozen };
}

export function restoreFrozenRevision(revisionId: string): {
  ok: boolean;
  error?: string;
  revisionId: string;
} {
  const rev = db
    .select()
    .from(vaultPublishRevisions)
    .where(eq(vaultPublishRevisions.id, revisionId))
    .get();
  if (!rev) {
    return { ok: false, error: `版本不存在：${revisionId}`, revisionId };
  }
  const vaultRoot = path.resolve(getVaultDir());
  const backupAbs = path.resolve(vaultRoot, "_backups", rev.projectId, rev.id);
  const releaseAbs = path.resolve(vaultRoot, rev.releaseDir);

  if (!verifyDirAgainstManifest(backupAbs, rev.manifestJson)) {
    return { ok: false, error: "备份校验失败，无法恢复冻结版本", revisionId };
  }

  const restoreTmp = `${releaseAbs}.restore-${crypto.randomUUID().slice(0, 8)}`;
  fs.mkdirSync(restoreTmp, { recursive: true });
  for (const entry of rev.manifestJson) {
    const src = path.resolve(backupAbs, entry.relFilePath);
    const dst = path.resolve(restoreTmp, entry.relFilePath);
    writeFileDurableSync(dst, fs.readFileSync(src), 0o444);
  }
  const manifestSrc = path.join(backupAbs, "manifest.json");
  if (fs.existsSync(manifestSrc)) {
    writeFileDurableSync(
      path.join(restoreTmp, "manifest.json"),
      fs.readFileSync(manifestSrc),
      0o444,
    );
  }

  if (fs.existsSync(releaseAbs)) {
    makeTreeWritable(releaseAbs);
    fs.rmSync(releaseAbs, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(releaseAbs), { recursive: true });
  fs.renameSync(restoreTmp, releaseAbs);
  fsyncDirSync(path.dirname(releaseAbs));

  if (!verifyDirAgainstManifest(releaseAbs, rev.manifestJson)) {
    return { ok: false, error: "恢复后复核失败", revisionId };
  }

  db.update(vaultNotes)
    .set({ frozen: false })
    .where(eq(vaultNotes.publishedRevisionId, revisionId))
    .run();
  db.update(vaultPublishRevisions)
    .set({ status: "notified" })
    .where(eq(vaultPublishRevisions.id, revisionId))
    .run();

  return { ok: true, revisionId };
}

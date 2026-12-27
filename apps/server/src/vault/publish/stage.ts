import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ArchiveJobResultSummary } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db, getVaultDir } from "../../db/index.js";
import { vaultPublishRevisions } from "../../db/schema.js";
import { assertNoSymlinkEscape, fsyncDirSync, writeFileDurableSync } from "../storage/files.js";
import type { PublishCandidatePayload } from "./candidate/types.js";
import { commitStagedRevision } from "./commit/apply.js";
import { type PublishCrashPoint, SimulatedPublishCrashError } from "./errors.js";
import { notifyCommittedRevision } from "./events.js";
import { copyDirToBackup, verifyDirAgainstManifest } from "./manifest.js";

export function publishArchiveCandidate(
  candidate: PublishCandidatePayload,
  options?: { crashPoint?: PublishCrashPoint },
): {
  ok: boolean;
  conflict?: boolean;
  status?: number;
  error?: string;
  revisionId: string;
  summary?: ArchiveJobResultSummary;
} {
  const revisionId = `rev-${crypto.randomUUID().slice(0, 10)}`;
  const vaultRoot = path.resolve(getVaultDir());
  const stageRel = path.posix.join("_staging", revisionId);
  const releaseRel = path.posix.join("_releases", candidate.projectId, revisionId);
  const backupRel = path.posix.join("_backups", candidate.projectId, revisionId);
  const stageAbs = path.resolve(vaultRoot, stageRel);
  const releaseAbs = path.resolve(vaultRoot, releaseRel);
  const backupAbs = path.resolve(vaultRoot, backupRel);

  const manifest = candidate.files.map((f) => f.meta);
  const now = Date.now();

  db.insert(vaultPublishRevisions)
    .values({
      id: revisionId,
      projectId: candidate.projectId,
      taskId: candidate.taskId,
      parentRevisionId: candidate.parentRevisionId,
      status: "preparing",
      stageDir: stageRel,
      releaseDir: releaseRel,
      manifestJson: manifest,
      candidatePayloadJson: candidate as unknown as Record<string, unknown>,
      createdAt: now,
      committedAt: null,
      notifiedAt: null,
    })
    .run();

  fs.mkdirSync(stageAbs, { recursive: true });
  for (const fileEntry of candidate.files) {
    const fileAbs = path.resolve(stageAbs, fileEntry.meta.relFilePath);
    assertNoSymlinkEscape(stageAbs, fileAbs);
    writeFileDurableSync(fileAbs, fileEntry.content, 0o444);
  }
  const manifestContent = JSON.stringify(
    {
      revisionId,
      projectId: candidate.projectId,
      taskId: candidate.taskId,
      createdAt: now,
      files: manifest,
    },
    null,
    2,
  );
  writeFileDurableSync(path.join(stageAbs, "manifest.json"), manifestContent, 0o444);
  fsyncDirSync(stageAbs);

  if (!verifyDirAgainstManifest(stageAbs, manifest)) {
    fs.rmSync(stageAbs, { recursive: true, force: true });
    db.update(vaultPublishRevisions)
      .set({ status: "aborted" })
      .where(eq(vaultPublishRevisions.id, revisionId))
      .run();
    return { ok: false, status: 500, error: "暂存版本文件校验失败", revisionId };
  }

  if (options?.crashPoint === "before_rename") {
    throw new SimulatedPublishCrashError("before_rename", revisionId);
  }

  fs.mkdirSync(path.dirname(releaseAbs), { recursive: true });
  fs.renameSync(stageAbs, releaseAbs);
  fsyncDirSync(path.dirname(releaseAbs));
  copyDirToBackup(releaseAbs, backupAbs, manifest);

  db.update(vaultPublishRevisions)
    .set({ status: "staged" })
    .where(eq(vaultPublishRevisions.id, revisionId))
    .run();

  if (options?.crashPoint === "after_rename_before_commit") {
    throw new SimulatedPublishCrashError("after_rename_before_commit", revisionId);
  }

  const commitRes = commitStagedRevision(revisionId);
  if (!commitRes.ok) {
    return commitRes;
  }

  if (options?.crashPoint === "after_commit_before_notify") {
    throw new SimulatedPublishCrashError("after_commit_before_notify", revisionId);
  }

  notifyCommittedRevision(revisionId);
  return commitRes;
}

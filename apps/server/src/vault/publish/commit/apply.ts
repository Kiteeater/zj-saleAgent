import path from "node:path";
import type { ArchiveJobResultSummary } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db, getVaultDir, sqlite } from "../../../db/index.js";
import {
  archiveJobs,
  projectPublishPointers,
  projects,
  vaultNotes,
  vaultPublishRevisions,
} from "../../../db/schema.js";
import { indexProjectDerivedData } from "../../derived-index.js";
import type { PublishCandidatePayload } from "../candidate/types.js";
import { verifyDirAgainstManifest } from "../manifest.js";
import { commitFacts } from "./facts.js";
import { finishPublication } from "./finish.js";
import { commitNotes } from "./notes.js";
import { commitPeople } from "./people.js";
import { commitSnapshot } from "./snapshot.js";

export function commitStagedRevision(revisionId: string): {
  ok: boolean;
  conflict?: boolean;
  status?: number;
  error?: string;
  revisionId: string;
  summary?: ArchiveJobResultSummary;
} {
  const rev = db
    .select()
    .from(vaultPublishRevisions)
    .where(eq(vaultPublishRevisions.id, revisionId))
    .get();
  if (!rev) {
    return { ok: false, status: 404, error: `版本不存在：${revisionId}`, revisionId };
  }
  if (rev.status === "committed" || rev.status === "notified") {
    const job = rev.taskId
      ? db.select().from(archiveJobs).where(eq(archiveJobs.id, rev.taskId)).get()
      : null;
    return { ok: true, revisionId, summary: job?.resultSummary ?? undefined };
  }

  const vaultRoot = path.resolve(getVaultDir());
  const releaseAbs = path.resolve(vaultRoot, rev.releaseDir);
  if (!verifyDirAgainstManifest(releaseAbs, rev.manifestJson)) {
    db.update(vaultPublishRevisions)
      .set({ status: "frozen" })
      .where(eq(vaultPublishRevisions.id, revisionId))
      .run();
    return { ok: false, status: 500, error: "已发布文件校验失败，版本已冻结", revisionId };
  }

  const candidate = rev.candidatePayloadJson as unknown as PublishCandidatePayload;
  const now = Date.now();

  const txResult = sqlite.transaction(() => {
    const pointer = db
      .select()
      .from(projectPublishPointers)
      .where(eq(projectPublishPointers.projectId, candidate.projectId))
      .get();
    const currentPtr = pointer?.currentRevisionId ?? null;
    if (currentPtr !== candidate.parentRevisionId) {
      db.update(vaultPublishRevisions)
        .set({ status: "conflict" })
        .where(eq(vaultPublishRevisions.id, revisionId))
        .run();
      return {
        ok: false as const,
        conflict: true,
        status: 409,
        error: `发布版本基线冲突：期望 ${candidate.parentRevisionId ?? "none"}，当前为 ${currentPtr ?? "none"}`,
      };
    }

    const allowedOverrideSet = new Set(candidate.allowManualOverridePaths ?? []);
    for (const fileEntry of rev.manifestJson) {
      const existingNote = db
        .select()
        .from(vaultNotes)
        .where(eq(vaultNotes.path, fileEntry.logicalPath))
        .get();
      const actualVersion = existingNote?.version ?? 0;
      const actualHash = existingNote?.contentHash ?? null;
      if (
        actualVersion !== fileEntry.baseVersion ||
        (fileEntry.baseHash !== null && actualHash !== fileEntry.baseHash)
      ) {
        db.update(vaultPublishRevisions)
          .set({ status: "conflict" })
          .where(eq(vaultPublishRevisions.id, revisionId))
          .run();
        return {
          ok: false as const,
          conflict: true,
          status: 409,
          error: `文档基线冲突：${fileEntry.logicalPath} 期望 v${fileEntry.baseVersion}，当前为 v${actualVersion}`,
        };
      }
      const candidateFile = candidate.files.find(
        (cf) => cf.meta.logicalPath === fileEntry.logicalPath,
      );
      const hasPreservedGranularLocks = Boolean(
        candidateFile?.blocks?.some((b) => b.isManualLocked),
      );
      if (
        existingNote?.manualOverride &&
        !allowedOverrideSet.has(fileEntry.logicalPath) &&
        !hasPreservedGranularLocks
      ) {
        db.update(vaultPublishRevisions)
          .set({ status: "conflict" })
          .where(eq(vaultPublishRevisions.id, revisionId))
          .run();
        return {
          ok: false as const,
          conflict: true,
          status: 409,
          error: `目标文档存在人工保护：${fileEntry.logicalPath}`,
        };
      }
    }

    const project = db.select().from(projects).where(eq(projects.id, candidate.projectId)).get();
    if (!project) {
      return { ok: false as const, status: 404, error: "项目不存在" };
    }

    const context = { candidate, revisionId, now, project, releaseDir: rev.releaseDir };
    const businessFactIds = commitFacts(context);
    const affectedPeople = commitPeople(context);
    const updatedNotes = commitNotes(context);
    if (!pointer) {
      db.insert(projectPublishPointers)
        .values({
          projectId: candidate.projectId,
          currentRevisionId: revisionId,
          updatedAt: now,
        })
        .run();
    } else {
      db.update(projectPublishPointers)
        .set({
          currentRevisionId: revisionId,
          updatedAt: now,
        })
        .where(eq(projectPublishPointers.projectId, candidate.projectId))
        .run();
    }

    db.update(projects)
      .set({
        currentStage: candidate.projectStage,
        updatedAt: now,
      })
      .where(eq(projects.id, candidate.projectId))
      .run();

    commitSnapshot(context, businessFactIds);
    return finishPublication(context, { businessFactIds, affectedPeople, updatedNotes });
  })();

  if (!txResult.ok) {
    return {
      ok: false,
      conflict: txResult.conflict,
      status: txResult.status,
      error: txResult.error,
      revisionId,
    };
  }

  try {
    indexProjectDerivedData(candidate.projectId, revisionId);
  } catch {}

  return {
    ok: true,
    revisionId,
    summary: txResult.summary,
  };
}

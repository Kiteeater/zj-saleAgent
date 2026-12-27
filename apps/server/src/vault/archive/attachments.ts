import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { and, asc, eq } from "drizzle-orm";
import { redactSecrets } from "../../agent/agents/archive-extractor.js";
import { db, getVaultDir, sqlite } from "../../db/index.js";
import {
  type ArchiveJobRow,
  archiveJobAttachments,
  archiveJobs,
  projects,
  rawMaterials,
  sourceMaterials,
} from "../../db/schema.js";
import { type ZipBudgetOptions, parseUploadedFileBuffer } from "../file-parser.js";
import { assertNoSymlinkEscape, sha256Hex } from "../storage/files.js";
import {
  persistRawBinaryToDisk,
  recordRawMaterialSource,
  removeRawFileBestEffort,
} from "../storage/materials.js";
import { appendToolSummary } from "./events.js";
import { refreshJobLease } from "./lease.js";
import { knownPersonAliases } from "./queries.js";

export async function parsePendingAttachmentsForJob(
  job: ArchiveJobRow,
  zipBudget?: ZipBudgetOptions,
): Promise<{ ok: true; materialIds: string[] } | { ok: false; failedErrors: string[] }> {
  const project = db.select().from(projects).where(eq(projects.id, job.projectId)).get();
  if (!project) {
    return { ok: false, failedErrors: ["关联项目不存在"] };
  }

  const evidenceAtts = db
    .select()
    .from(archiveJobAttachments)
    .where(
      and(
        eq(archiveJobAttachments.taskId, job.id),
        eq(archiveJobAttachments.sourceKind, "evidence"),
      ),
    )
    .orderBy(asc(archiveJobAttachments.ordinal))
    .all();

  if (evidenceAtts.length === 0) {
    return { ok: true, materialIds: [job.materialId] };
  }

  const aliases = knownPersonAliases(job.projectId);
  const failedErrors: string[] = [];
  const vaultRoot = path.resolve(getVaultDir());

  for (const att of evidenceAtts) {
    if (att.status === "parsed" || att.status === "reused" || att.status === "skipped") {
      continue;
    }
    if (!att.stagingPath) {
      const msg = `附件「${att.fileName}」缺少暂存文件`;
      db.update(archiveJobAttachments)
        .set({
          status: "failed",
          errorMessage: msg,
          retryCount: att.retryCount + 1,
          updatedAt: Date.now(),
        })
        .where(eq(archiveJobAttachments.id, att.id))
        .run();
      failedErrors.push(msg);
      continue;
    }

    db.update(archiveJobAttachments)
      .set({ status: "parsing", errorMessage: null, updatedAt: Date.now() })
      .where(eq(archiveJobAttachments.id, att.id))
      .run();
    refreshJobLease(job.id);

    try {
      const fullPath = path.resolve(vaultRoot, att.stagingPath);
      assertNoSymlinkEscape(vaultRoot, fullPath);
      const buffer = fs.readFileSync(fullPath);
      const parsed = await parseUploadedFileBuffer({
        fileName: att.fileName,
        buffer,
        knownAliases: aliases,
        zipBudget,
      });

      const normalizedContentHash = sha256Hex(parsed.content);
      const ext = path.extname(att.fileName).toLowerCase() || ".bin";
      const now = Date.now();
      const existingRaw = db
        .select()
        .from(rawMaterials)
        .where(
          and(
            eq(rawMaterials.projectId, project.id),
            eq(rawMaterials.contentHash, normalizedContentHash),
          ),
        )
        .get();

      let materialId: string;
      let reused = false;

      if (existingRaw) {
        materialId = existingRaw.materialId;
        reused = true;
        recordRawMaterialSource({
          materialId,
          projectId: project.id,
          contentHash: normalizedContentHash,
          sourceType: "upload",
          sourceKind: "evidence",
          fileName: att.fileName,
          sourceAuthor: parsed.inferredAuthor,
          mimeType: att.mimeType,
          byteSize: buffer.byteLength,
          taskId: job.id,
        });
      } else {
        materialId = `mat-raw-${crypto.randomUUID().slice(0, 8)}`;
        const persistedBin = persistRawBinaryToDisk({
          project,
          materialId,
          buffer,
          ext,
        });
        try {
          sqlite.transaction(() => {
            const count = db
              .select({ id: sourceMaterials.id })
              .from(sourceMaterials)
              .where(eq(sourceMaterials.projectId, project.id))
              .all().length;
            db.insert(sourceMaterials)
              .values({
                id: materialId,
                projectId: project.id,
                type: parsed.inferredType,
                title: parsed.inferredTitle,
                sourceAuthor: parsed.inferredAuthor,
                recordedAt: parsed.inferredRecordedAt,
                content: parsed.content,
                isUserAdded: true,
                sortOrder: count + 1,
                updatedAt: now,
              })
              .run();
            db.insert(rawMaterials)
              .values({
                materialId,
                projectId: project.id,
                contentHash: normalizedContentHash,
                rawPath: persistedBin.rawPath,
                sourceType: "upload",
                fileName: att.fileName,
                mimeType: att.mimeType,
                byteSize: persistedBin.byteSize,
                parseVersion: parsed.coordinateMap?.parseVersion ?? 1,
                coordinateMap: (parsed.coordinateMap ?? {
                  format: "text",
                  parseVersion: 1,
                  lineCount: 1,
                  charLength: parsed.content.length,
                  lineOffsets: [0],
                }) as unknown as Record<string, unknown>,
                linkedTaskId: job.id,
                readonly: true,
                isHistoricalExtract: false,
                createdAt: now,
              })
              .run();
            recordRawMaterialSource({
              materialId,
              projectId: project.id,
              contentHash: normalizedContentHash,
              sourceType: "upload",
              sourceKind: "evidence",
              fileName: att.fileName,
              sourceAuthor: parsed.inferredAuthor,
              mimeType: att.mimeType,
              byteSize: persistedBin.byteSize,
              taskId: job.id,
            });
          })();
        } catch (err) {
          removeRawFileBestEffort(persistedBin.fullPath);
          throw err;
        }
      }

      db.update(archiveJobAttachments)
        .set({
          status: reused ? "reused" : "parsed",
          materialId,
          contentHash: normalizedContentHash,
          charCount: parsed.charCount,
          parseVersion: parsed.coordinateMap?.parseVersion ?? 1,
          parsedMetaJson: {
            inferredType: parsed.inferredType,
            inferredTitle: parsed.inferredTitle,
            detectedPeople: parsed.detectedPeople,
            crossProjectHints: parsed.crossProjectHints,
          },
          errorMessage: null,
          updatedAt: now,
        })
        .where(eq(archiveJobAttachments.id, att.id))
        .run();

      appendToolSummary(job.id, {
        step: "parsing",
        toolName: reused ? "reuse_raw_material" : "parse_attachment",
        inputFingerprint: sha256Hex(`${att.id}:${att.contentHash ?? ""}`),
        resultSummary: `${att.fileName} -> ${materialId}（${parsed.charCount} 字）`,
        timestamp: now,
      });
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err));
      db.update(archiveJobAttachments)
        .set({
          status: "failed",
          errorMessage: msg,
          retryCount: att.retryCount + 1,
          updatedAt: Date.now(),
        })
        .where(eq(archiveJobAttachments.id, att.id))
        .run();
      failedErrors.push(`附件「${att.fileName}」：${msg}`);
    }
  }

  const finalAtts = db
    .select()
    .from(archiveJobAttachments)
    .where(
      and(
        eq(archiveJobAttachments.taskId, job.id),
        eq(archiveJobAttachments.sourceKind, "evidence"),
      ),
    )
    .orderBy(asc(archiveJobAttachments.ordinal))
    .all();

  const materialIds = [
    ...new Set(
      finalAtts
        .filter((a) => (a.status === "parsed" || a.status === "reused") && Boolean(a.materialId))
        .map((a) => a.materialId as string),
    ),
  ];

  if (materialIds.length > 0) {
    db.update(archiveJobs)
      .set({
        materialId: materialIds[0] as string,
        materialIdsJson: materialIds,
        updatedAt: Date.now(),
      })
      .where(eq(archiveJobs.id, job.id))
      .run();
  }

  if (failedErrors.length > 0) {
    return { ok: false, failedErrors };
  }
  if (materialIds.length === 0) {
    return { ok: false, failedErrors: ["无可用证据附件，已挂起等待补充或重试"] };
  }
  return { ok: true, materialIds };
}

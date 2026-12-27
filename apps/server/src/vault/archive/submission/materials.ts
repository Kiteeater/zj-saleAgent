import crypto from "node:crypto";
import path from "node:path";
import type { ChatAttachmentItem } from "@cangting/shared";
import { and, eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { archiveJobAttachments, rawMaterials, sourceMaterials } from "../../../db/schema.js";
import { sha256Hex } from "../../storage/files.js";
import { recordRawMaterialSource, removeRawFileBestEffort } from "../../storage/materials.js";
import type { StagedSubmission } from "./stage.js";

export function saveSubmissionMaterials(input: StagedSubmission) {
  const {
    project,
    normalizedInput,
    taskId,
    textFileName,
    textMaterialId,
    persistedTextRaw,
    parsedTextMeta,
    stagedUploads,
    now,
    sourceType,
  } = input;
  const attachmentsMeta: ChatAttachmentItem[] = [];
  const materialIds: string[] = [];
  let effectiveTextMaterialId = textMaterialId;
  let textReused = false;

  if (normalizedInput && persistedTextRaw && parsedTextMeta) {
    const existingRaw = db
      .select()
      .from(rawMaterials)
      .where(
        and(
          eq(rawMaterials.projectId, project.id),
          eq(rawMaterials.contentHash, persistedTextRaw.contentHash),
        ),
      )
      .get();
    if (existingRaw) {
      effectiveTextMaterialId = existingRaw.materialId;
      textReused = true;
      removeRawFileBestEffort(persistedTextRaw.fullPath);
    } else {
      const existingCount = db
        .select({ id: sourceMaterials.id })
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, project.id))
        .all().length;
      db.insert(sourceMaterials)
        .values({
          id: textMaterialId,
          projectId: project.id,
          type: parsedTextMeta.inferredType,
          title: parsedTextMeta.inferredTitle,
          sourceAuthor: parsedTextMeta.inferredAuthor,
          recordedAt: parsedTextMeta.inferredRecordedAt,
          content: persistedTextRaw.normalizedText,
          isUserAdded: true,
          sortOrder: existingCount + 1,
          updatedAt: now,
        })
        .run();
      db.insert(rawMaterials)
        .values({
          materialId: textMaterialId,
          projectId: project.id,
          contentHash: persistedTextRaw.contentHash,
          rawPath: persistedTextRaw.rawPath,
          sourceType: sourceType ?? "paste",
          fileName: textFileName,
          mimeType: "text/plain; charset=utf-8",
          byteSize: persistedTextRaw.byteSize,
          parseVersion: 1,
          coordinateMap: (parsedTextMeta.coordinateMap ??
            persistedTextRaw.coordinateMap) as unknown as Record<string, unknown>,
          linkedTaskId: taskId,
          readonly: true,
          isHistoricalExtract: false,
          createdAt: now,
        })
        .run();
    }
    recordRawMaterialSource({
      materialId: effectiveTextMaterialId,
      projectId: project.id,
      contentHash: persistedTextRaw.contentHash,
      sourceType: sourceType ?? "paste",
      sourceKind: "evidence",
      fileName: textFileName,
      sourceAuthor: parsedTextMeta.inferredAuthor,
      mimeType: "text/plain; charset=utf-8",
      byteSize: persistedTextRaw.byteSize,
      taskId,
    });
    materialIds.push(effectiveTextMaterialId);
    attachmentsMeta.push({
      materialId: effectiveTextMaterialId,
      fileName: textFileName,
      fileType: parsedTextMeta.inferredType,
      charCount: persistedTextRaw.normalizedText.length,
    });
  }

  for (const up of stagedUploads) {
    attachmentsMeta.push({
      materialId: up.attId,
      fileName: up.fileName,
      fileType: path.extname(up.fileName).replace(".", "").toLowerCase() || "file",
      charCount: 0,
    });
  }

  return { attachmentsMeta, materialIds, effectiveTextMaterialId, textReused };
}

export function saveSubmissionAttachments(
  input: StagedSubmission,
  { effectiveTextMaterialId, textReused }: ReturnType<typeof saveSubmissionMaterials>,
) {
  const {
    project,
    normalizedInput,
    taskId,
    textFileName,
    persistedTextRaw,
    parsedTextMeta,
    stagedUploads,
    now,
    sourceType,
    supplementNote,
  } = input;
  if (normalizedInput && persistedTextRaw) {
    db.insert(archiveJobAttachments)
      .values({
        id: `att-${crypto.randomUUID().slice(0, 10)}`,
        taskId,
        projectId: project.id,
        ordinal: 0,
        sourceKind: "evidence",
        sourceType: sourceType ?? "paste",
        fileName: textFileName,
        mimeType: "text/plain; charset=utf-8",
        byteSize: persistedTextRaw.byteSize,
        stagingPath: null,
        contentHash: persistedTextRaw.contentHash,
        materialId: effectiveTextMaterialId,
        parsedMetaJson: parsedTextMeta
          ? {
              inferredType: parsedTextMeta.inferredType,
              inferredTitle: parsedTextMeta.inferredTitle,
            }
          : null,
        status: textReused ? "reused" : "parsed",
        charCount: persistedTextRaw.normalizedText.length,
        parseVersion: 1,
        errorMessage: null,
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  for (const up of stagedUploads) {
    db.insert(archiveJobAttachments)
      .values({
        id: up.attId,
        taskId,
        projectId: project.id,
        ordinal: up.ordinal,
        sourceKind: "evidence",
        sourceType: "upload",
        fileName: up.fileName,
        mimeType: up.mimeType,
        byteSize: up.byteSize,
        stagingPath: up.stagingRelPath,
        contentHash: up.contentHash,
        materialId: null,
        parsedMetaJson: null,
        status: "queued",
        charCount: 0,
        parseVersion: 1,
        errorMessage: null,
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }

  if (supplementNote) {
    db.insert(archiveJobAttachments)
      .values({
        id: `att-${crypto.randomUUID().slice(0, 10)}`,
        taskId,
        projectId: project.id,
        ordinal: (normalizedInput ? 1 : 0) + stagedUploads.length,
        sourceKind: "supplement",
        sourceType: "paste",
        fileName: "用户补充说明.txt",
        mimeType: "text/plain; charset=utf-8",
        byteSize: Buffer.byteLength(supplementNote, "utf8"),
        stagingPath: null,
        contentHash: sha256Hex(supplementNote),
        materialId: null,
        parsedMetaJson: null,
        status: "parsed",
        charCount: supplementNote.length,
        parseVersion: 1,
        errorMessage: null,
        retryCount: 0,
        createdAt: now,
        updatedAt: now,
      })
      .run();
  }
}

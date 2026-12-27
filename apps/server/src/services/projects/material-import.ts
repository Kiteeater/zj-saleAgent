import crypto from "node:crypto";
import type { ParsedFileResult } from "@cangting/shared";
import {
  countProjectMaterials,
  findProjectMaterial,
  findRawMaterialByHash,
  insertMaterial,
  insertRawMaterial,
} from "../../db/material-repository.js";
import type { MaterialRow, ProjectRow } from "../../db/schema.js";
import { syncMaterialSegmentsForProject } from "../../vault/derived-index.js";
import {
  getProjectCurrentRevisionId,
  persistRawBinaryToDisk,
  persistRawTextToDisk,
  recordRawMaterialSource,
  sha256Hex,
} from "../../vault/publish-service.js";
import { flagPeopleUnreadFromMaterials } from "../../vault/vault-manager.js";

export interface MaterialImportEntry {
  parsed: ParsedFileResult;
  rawBuffer?: Buffer;
  mimeType: string;
  sourceType: "paste" | "upload";
}
export function importMaterials(project: ProjectRow, entries: MaterialImportEntry[]) {
  const projectId = project.id;
  const existingCount = countProjectMaterials(projectId);
  const now = Date.now();
  const created: MaterialRow[] = [];
  const parsed: ParsedFileResult[] = [];

  for (let idx = 0; idx < entries.length; idx++) {
    const entry = entries[idx];
    if (!entry) continue;
    const p = entry.parsed;
    parsed.push(p);
    const contentHash = sha256Hex(p.content);
    const existingRaw = findRawMaterialByHash(projectId, contentHash);

    if (existingRaw) {
      recordRawMaterialSource({
        materialId: existingRaw.materialId,
        projectId,
        contentHash,
        sourceType: entry.sourceType,
        sourceKind: "evidence",
        fileName: p.fileName,
        sourceAuthor: p.inferredAuthor,
        mimeType: entry.mimeType,
        byteSize: entry.rawBuffer?.byteLength ?? Buffer.byteLength(p.content, "utf8"),
      });

      const existingMat = findProjectMaterial(projectId, existingRaw.materialId);
      if (existingMat) created.push(existingMat);
      continue;
    }

    const matId = `mat-imp-${crypto.randomUUID().slice(0, 8)}`;
    const row: MaterialRow = {
      id: matId,
      projectId,
      type: p.inferredType,
      title: p.inferredTitle,
      sourceAuthor: p.inferredAuthor,
      recordedAt: p.inferredRecordedAt,
      content: p.content,
      isUserAdded: true,
      sortOrder: existingCount + idx + 1,
      updatedAt: now,
    };
    const persisted = entry.rawBuffer
      ? persistRawBinaryToDisk({
          project,
          materialId: matId,
          buffer: entry.rawBuffer,
          ext: p.extension || ".bin",
        })
      : persistRawTextToDisk({
          project,
          materialId: matId,
          rawText: p.content,
          fileName: p.fileName,
        });
    insertMaterial(row);
    insertRawMaterial({
      materialId: matId,
      projectId,
      contentHash,
      rawPath: persisted.rawPath,
      sourceType: entry.sourceType,
      fileName: p.fileName,
      mimeType: entry.mimeType,
      byteSize: persisted.byteSize,
      parseVersion: p.coordinateMap?.parseVersion ?? 1,
      coordinateMap: (p.coordinateMap ?? {
        format: "text",
        parseVersion: 1,
        lineCount: 1,
        charLength: p.content.length,
        lineOffsets: [0],
      }) as unknown as Record<string, unknown>,
      linkedTaskId: null,
      readonly: true,
      isHistoricalExtract: false,
      createdAt: now,
    });
    recordRawMaterialSource({
      materialId: matId,
      projectId,
      contentHash,
      sourceType: entry.sourceType,
      sourceKind: "evidence",
      fileName: p.fileName,
      sourceAuthor: p.inferredAuthor,
      mimeType: entry.mimeType,
      byteSize: persisted.byteSize,
    });
    created.push(row);
  }

  const affectedPeople = flagPeopleUnreadFromMaterials(projectId, created);
  try {
    syncMaterialSegmentsForProject(projectId, getProjectCurrentRevisionId(projectId));
  } catch {}

  return { materials: created, parsed, affectedPeople };
}

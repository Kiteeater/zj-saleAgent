import fs from "node:fs";
import path from "node:path";
import { and, eq } from "drizzle-orm";
import { db, getVaultDir } from "../../db/index.js";
import {
  type ProjectRow,
  archiveJobs,
  personProjectMemberships,
  rawMaterialSources,
  rawMaterials,
  sourceMaterials,
  structuredFacts,
} from "../../db/schema.js";
import { assertNoSymlinkEscape, sha256Hex, writeFileDurableSync } from "./files.js";
import { projectStorageFolder } from "./paths.js";
import { buildCoordinateMap, normalizeRawText } from "./raw-text.js";

export function persistRawTextToDisk(params: {
  project: ProjectRow;
  materialId: string;
  rawText: string;
  fileName: string;
}): {
  rawPath: string;
  fullPath: string;
  contentHash: string;
  byteSize: number;
  normalizedText: string;
  coordinateMap: Record<string, unknown>;
} {
  const normalizedText = normalizeRawText(params.rawText);
  const contentHash = sha256Hex(normalizedText);
  const buf = Buffer.from(normalizedText, "utf8");
  const folder = projectStorageFolder(params.project);
  const safeMatId = params.materialId.replace(/[^a-zA-Z0-9_-]/g, "");
  const rawPath = `${folder}/raw/${safeMatId}.raw.txt`;
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, rawPath);
  assertNoSymlinkEscape(vaultRoot, fullPath);
  writeFileDurableSync(fullPath, buf, 0o444);
  return {
    rawPath,
    fullPath,
    contentHash,
    byteSize: buf.byteLength,
    normalizedText,
    coordinateMap: buildCoordinateMap(normalizedText),
  };
}

export function persistRawBinaryToDisk(params: {
  project: ProjectRow;
  materialId: string;
  buffer: Buffer;
  ext: string;
}): {
  rawPath: string;
  fullPath: string;
  contentHash: string;
  byteSize: number;
} {
  const safeExt = params.ext.replace(/[^a-zA-Z0-9.]/g, "").toLowerCase() || ".bin";
  const contentHash = sha256Hex(params.buffer);
  const folder = projectStorageFolder(params.project);
  const safeMatId = params.materialId.replace(/[^a-zA-Z0-9_-]/g, "");
  const rawPath = `${folder}/raw/${safeMatId}${safeExt}`;
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, rawPath);
  assertNoSymlinkEscape(vaultRoot, fullPath);
  writeFileDurableSync(fullPath, params.buffer, 0o444);
  return {
    rawPath,
    fullPath,
    contentHash,
    byteSize: params.buffer.byteLength,
  };
}

export function recordRawMaterialSource(params: {
  materialId: string;
  projectId: string;
  contentHash: string;
  sourceType: "paste" | "upload" | "legacy_import" | "supplement";
  sourceKind?: "evidence" | "supplement" | "legacy";
  fileName: string;
  sourceAuthor?: string;
  mimeType: string;
  byteSize: number;
  taskId?: string | null;
}): void {
  const now = Date.now();
  const id = `rms-${sha256Hex(`${params.projectId}:${params.materialId}:${params.contentHash}:${params.sourceType}:${params.fileName}:${params.taskId ?? ""}`).slice(0, 14)}`;
  const existing = db
    .select({ id: rawMaterialSources.id })
    .from(rawMaterialSources)
    .where(eq(rawMaterialSources.id, id))
    .get();
  if (existing) return;
  db.insert(rawMaterialSources)
    .values({
      id,
      materialId: params.materialId,
      projectId: params.projectId,
      taskId: params.taskId ?? null,
      sourceType: params.sourceType,
      sourceKind: params.sourceKind ?? "evidence",
      fileName: params.fileName,
      sourceAuthor: params.sourceAuthor ?? "未知来源",
      mimeType: params.mimeType,
      byteSize: params.byteSize,
      contentHash: params.contentHash,
      createdAt: now,
    })
    .run();
}

export function isMaterialReferencedByPublishedRevision(
  projectId: string,
  materialId: string,
): boolean {
  const facts = db
    .select({ evidenceJson: structuredFacts.evidenceJson })
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, projectId))
    .all();
  for (const f of facts) {
    if (f.evidenceJson.some((a) => a.materialId === materialId)) return true;
  }
  const memberships = db
    .select({ evidenceJson: personProjectMemberships.evidenceJson })
    .from(personProjectMemberships)
    .where(eq(personProjectMemberships.projectId, projectId))
    .all();
  for (const m of memberships) {
    if (m.evidenceJson.some((a) => a.materialId === materialId)) return true;
  }
  return false;
}

export function removeUnpublishedMaterialIfOrphan(
  projectId: string,
  materialId: string,
  excludeTaskId?: string,
): boolean {
  if (isMaterialReferencedByPublishedRevision(projectId, materialId)) {
    return false;
  }
  const otherJobs = db
    .select({ id: archiveJobs.id, materialId: archiveJobs.materialId, status: archiveJobs.status })
    .from(archiveJobs)
    .where(eq(archiveJobs.projectId, projectId))
    .all()
    .filter(
      (j) =>
        j.id !== excludeTaskId &&
        j.materialId === materialId &&
        j.status !== "cancelled" &&
        j.status !== "failed",
    );
  if (otherJobs.length > 0) {
    return false;
  }
  const rawRow = db
    .select()
    .from(rawMaterials)
    .where(and(eq(rawMaterials.materialId, materialId), eq(rawMaterials.projectId, projectId)))
    .get();
  db.delete(rawMaterialSources)
    .where(
      and(
        eq(rawMaterialSources.materialId, materialId),
        eq(rawMaterialSources.projectId, projectId),
      ),
    )
    .run();
  db.delete(rawMaterials)
    .where(and(eq(rawMaterials.materialId, materialId), eq(rawMaterials.projectId, projectId)))
    .run();
  db.delete(sourceMaterials)
    .where(and(eq(sourceMaterials.id, materialId), eq(sourceMaterials.projectId, projectId)))
    .run();
  if (rawRow) {
    removeRawFileBestEffort(path.resolve(getVaultDir(), rawRow.rawPath));
  }
  return true;
}

export function removeRawFileBestEffort(fullPath: string): void {
  try {
    if (fs.existsSync(fullPath)) {
      fs.chmodSync(fullPath, 0o644);
      fs.rmSync(fullPath, { force: true });
    }
  } catch {}
}

export function isMaterialReadonly(materialId: string): boolean {
  const row = db
    .select({ readonly: rawMaterials.readonly })
    .from(rawMaterials)
    .where(eq(rawMaterials.materialId, materialId))
    .get();
  return Boolean(row?.readonly);
}

export function cleanupOrphanRawFiles(graceMs = 60_000): { removed: string[] } {
  const vaultRoot = path.resolve(getVaultDir());
  const projectsDir = path.join(vaultRoot, "projects");
  const removed: string[] = [];
  if (!fs.existsSync(projectsDir)) {
    return { removed };
  }
  const linkedPaths = new Set(
    db
      .select({ rawPath: rawMaterials.rawPath })
      .from(rawMaterials)
      .all()
      .map((r) => r.rawPath),
  );
  const now = Date.now();
  for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const rawDir = path.join(projectsDir, entry.name, "raw");
    if (!fs.existsSync(rawDir)) continue;
    for (const fileEntry of fs.readdirSync(rawDir, { withFileTypes: true })) {
      if (!fileEntry.isFile()) continue;
      const rel = path.posix.join("projects", entry.name, "raw", fileEntry.name);
      if (linkedPaths.has(rel)) continue;
      const fullPath = path.join(rawDir, fileEntry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (now - stat.mtimeMs >= graceMs) {
          removeRawFileBestEffort(fullPath);
          removed.push(rel);
        }
      } catch {}
    }
  }
  return { removed };
}

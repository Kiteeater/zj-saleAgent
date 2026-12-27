import { and, asc, count, eq } from "drizzle-orm";
import { db } from "./index.js";
import { type MaterialRow, rawMaterials, sourceMaterials } from "./schema.js";

export function listProjectMaterials(projectId: string) {
  return db.select().from(sourceMaterials).where(eq(sourceMaterials.projectId, projectId)).all();
}

export function orderedProjectMaterials(projectId: string) {
  return db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, projectId))
    .orderBy(asc(sourceMaterials.sortOrder))
    .all();
}

export function countProjectMaterials(projectId: string) {
  return (
    db
      .select({ total: count() })
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, projectId))
      .get()?.total ?? 0
  );
}

export function insertMaterial(row: MaterialRow) {
  db.insert(sourceMaterials).values(row).run();
}

export function findProjectMaterial(projectId: string, id: string) {
  return db
    .select()
    .from(sourceMaterials)
    .where(and(eq(sourceMaterials.id, id), eq(sourceMaterials.projectId, projectId)))
    .get();
}

export function materialExists(id: string) {
  return !!db
    .select({ id: sourceMaterials.id })
    .from(sourceMaterials)
    .where(eq(sourceMaterials.id, id))
    .get();
}

export function projectMaterialsByUpdate(projectId: string) {
  return db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, projectId))
    .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
    .all();
}

export function updateProjectMaterial(
  projectId: string,
  id: string,
  changes: Pick<MaterialRow, "title" | "sourceAuthor" | "recordedAt" | "content" | "updatedAt">,
) {
  return db
    .update(sourceMaterials)
    .set(changes)
    .where(and(eq(sourceMaterials.id, id), eq(sourceMaterials.projectId, projectId)))
    .returning()
    .get();
}

export function deleteProjectMaterial(projectId: string, id: string) {
  db.delete(sourceMaterials)
    .where(and(eq(sourceMaterials.id, id), eq(sourceMaterials.projectId, projectId)))
    .run();
}

export function materialCountsByProject() {
  const rows = db
    .select({ projectId: sourceMaterials.projectId, total: count() })
    .from(sourceMaterials)
    .groupBy(sourceMaterials.projectId)
    .all();
  return new Map(rows.map((row) => [row.projectId, row.total]));
}

export function findRawMaterialByHash(projectId: string, contentHash: string) {
  return db
    .select()
    .from(rawMaterials)
    .where(and(eq(rawMaterials.projectId, projectId), eq(rawMaterials.contentHash, contentHash)))
    .get();
}

export function insertRawMaterial(row: typeof rawMaterials.$inferInsert) {
  db.insert(rawMaterials).values(row).run();
}

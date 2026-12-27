import type { ArchiveGroupCounts } from "@cangting/shared";
import { asc, eq } from "drizzle-orm";
import { db, sqlite } from "../../db/index.js";
import { type ArchivePlanItemRow, archivePlanItems } from "../../db/schema.js";
export function persistTaskPlanItems(
  taskId: string,
  incomingItems: ArchivePlanItemRow[],
): ArchivePlanItemRow[] {
  const existingRows = db
    .select()
    .from(archivePlanItems)
    .where(eq(archivePlanItems.taskId, taskId))
    .all();
  const preservedPublished = existingRows.filter(
    (r) => r.status === "published" || r.status === "link_only",
  );
  const preservedProposalHashes = new Set(preservedPublished.map((r) => r.proposalHash));

  sqlite.transaction(() => {
    for (const row of existingRows) {
      if (row.status !== "published" && row.status !== "link_only") {
        db.delete(archivePlanItems).where(eq(archivePlanItems.id, row.id)).run();
      }
    }
    for (const item of incomingItems) {
      if (preservedProposalHashes.has(item.proposalHash) && item.status === "no_op") {
        continue;
      }
      const dup = db
        .select({ id: archivePlanItems.id })
        .from(archivePlanItems)
        .where(eq(archivePlanItems.id, item.id))
        .get();
      if (dup) {
        db.update(archivePlanItems).set(item).where(eq(archivePlanItems.id, item.id)).run();
      } else {
        db.insert(archivePlanItems).values(item).run();
      }
    }
  })();

  return db
    .select()
    .from(archivePlanItems)
    .where(eq(archivePlanItems.taskId, taskId))
    .orderBy(asc(archivePlanItems.createdAt))
    .all();
}

export function computeTaskGroupCounts(taskId: string): ArchiveGroupCounts {
  const rows = db.select().from(archivePlanItems).where(eq(archivePlanItems.taskId, taskId)).all();
  return {
    publishedCount: rows.filter((r) => r.status === "published" || r.status === "auto_approved")
      .length,
    pendingCount: rows.filter((r) => r.status === "pending_confirmation").length,
    failedCount: rows.filter((r) => r.status === "failed").length,
    linkOnlyCount: rows.filter((r) => r.status === "link_only").length,
    noOpCount: rows.filter((r) => r.status === "no_op").length,
  };
}

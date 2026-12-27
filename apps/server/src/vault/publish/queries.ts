import type { DeterministicFactItem } from "@cangting/shared";
import { asc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  type VaultPublishRevisionRow,
  projectPublishPointers,
  structuredFacts,
  vaultPublishRevisions,
} from "../../db/schema.js";

export function getProjectCurrentRevisionId(projectId: string): string | null {
  const ptr = db
    .select()
    .from(projectPublishPointers)
    .where(eq(projectPublishPointers.projectId, projectId))
    .get();
  return ptr?.currentRevisionId ?? null;
}

export function getRevisionManifest(revisionId: string): VaultPublishRevisionRow | null {
  return (
    db.select().from(vaultPublishRevisions).where(eq(vaultPublishRevisions.id, revisionId)).get() ??
    null
  );
}

export function listStructuredFactsForProject(projectId: string): DeterministicFactItem[] {
  const rows = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, projectId))
    .orderBy(asc(structuredFacts.createdAt))
    .all();

  return rows.map((r) => ({
    id: r.id,
    category: r.category,
    subject: r.subject,
    predicate: r.predicate,
    value: r.value,
    status: r.status,
    revisionId: r.revisionId,
    title: r.title,
    statement: r.statement,
    severity: r.severity,
    relatedPeople: r.relatedPeople,
    anchors: r.evidenceJson,
    sources: r.sourcesJson ?? [],
    validFrom: r.validFrom ?? null,
    validUntil: r.validUntil ?? null,
    supersedesFactId: r.supersedesFactId ?? null,
    supersededByFactId: r.supersededByFactId ?? null,
  }));
}

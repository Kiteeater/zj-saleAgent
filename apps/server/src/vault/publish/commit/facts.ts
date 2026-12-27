import { and, eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { structuredFacts } from "../../../db/schema.js";
import { mergeAnchors, mergeFactSources } from "../merge.js";
import type { CommitContext } from "./context.js";

export function commitFacts({ candidate, revisionId, now }: CommitContext) {
  const businessFactIds: string[] = [];
  for (const fact of candidate.facts) {
    const existingFact = db
      .select()
      .from(structuredFacts)
      .where(eq(structuredFacts.id, fact.id))
      .get();
    const nextSources = fact.sources ?? [];
    if (!existingFact) {
      if (fact.predicate.startsWith("业务原话/")) businessFactIds.push(fact.id);
      db.insert(structuredFacts)
        .values({
          id: fact.id,
          projectId: candidate.projectId,
          revisionId,
          category: fact.category,
          subject: fact.subject,
          predicate: fact.predicate,
          value: fact.value,
          status: fact.status,
          title: fact.title,
          statement: fact.statement,
          severity: fact.severity,
          relatedPeople: fact.relatedPeople,
          evidenceJson: fact.anchors,
          sourcesJson: nextSources,
          validFrom: fact.validFrom ?? null,
          validUntil: fact.validUntil ?? null,
          supersedesFactId: fact.supersedesFactId ?? null,
          supersededByFactId: fact.supersededByFactId ?? null,
          createdAt: now,
        })
        .run();
    } else {
      db.update(structuredFacts)
        .set({
          revisionId,
          status: fact.status,
          title: fact.title,
          statement: fact.statement,
          severity: fact.severity,
          relatedPeople: [...new Set([...existingFact.relatedPeople, ...fact.relatedPeople])],
          evidenceJson: mergeAnchors(existingFact.evidenceJson, fact.anchors),
          sourcesJson: mergeFactSources(existingFact.sourcesJson ?? [], nextSources),
          validFrom: fact.validFrom ?? existingFact.validFrom ?? null,
          validUntil: fact.validUntil ?? existingFact.validUntil ?? null,
          supersedesFactId: fact.supersedesFactId ?? existingFact.supersedesFactId ?? null,
        })
        .where(eq(structuredFacts.id, fact.id))
        .run();
    }
    if (fact.supersedesFactId && fact.supersedesFactId !== fact.id) {
      db.update(structuredFacts)
        .set({
          supersededByFactId: fact.id,
          validUntil: fact.validFrom ?? String(now),
        })
        .where(
          and(
            eq(structuredFacts.projectId, candidate.projectId),
            eq(structuredFacts.id, fact.supersedesFactId),
          ),
        )
        .run();
    }
  }

  for (const lu of candidate.linkUpdates ?? []) {
    const existingLinkedFact = db
      .select()
      .from(structuredFacts)
      .where(eq(structuredFacts.id, lu.existingFactId))
      .get();
    if (!existingLinkedFact) continue;
    db.update(structuredFacts)
      .set({
        evidenceJson: mergeAnchors(existingLinkedFact.evidenceJson, lu.anchors),
        sourcesJson: mergeFactSources(existingLinkedFact.sourcesJson ?? [], lu.sources),
      })
      .where(eq(structuredFacts.id, existingLinkedFact.id))
      .run();
  }

  return businessFactIds;
}

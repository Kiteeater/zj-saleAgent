import { type AnchoredEvidenceLocation, AnchoredEvidenceLocationSchema } from "@cangting/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import {
  peopleProfiles,
  personProjectMemberships,
  sourceMaterials,
  vaultPublishRevisions,
} from "../db/schema.js";
import { delivery } from "./delivery.js";
import { resolveStrictEvidenceQuote } from "./impact-planner.js";
import { listStructuredFactsForProject } from "./publish/queries.js";

import { readRoadmap } from "./sales-actions.js";

const historicalPerson = z.object({
  id: z.string(),
  anchors: z.array(AnchoredEvidenceLocationSchema),
});

function dateKey(value: string) {
  const parts =
    /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(
      value.trim(),
    );
  if (!parts) return null;
  const [, year, month, day, hour, minute, second] = parts.map((part) => Number(part ?? 0));
  const stamp = Date.UTC(year, month - 1, day, hour, minute, second);
  const date = new Date(stamp);
  return date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    hour < 24 &&
    minute < 60 &&
    second < 60
    ? stamp
    : null;
}

export function prepareContact(personId: string, projectId: string) {
  const members = db
    .select({
      id: peopleProfiles.id,
      role: personProjectMemberships.roleType,
      label: personProjectMemberships.relationLabel,
      revision: personProjectMemberships.revisionId,
      membership: personProjectMemberships.id,
      name: peopleProfiles.name,
      aliases: peopleProfiles.aliases,
      links: peopleProfiles.linkedProjects,
      evidence: personProjectMemberships.evidenceJson,
      alert: personProjectMemberships.hasRedlineAlert,
    })
    .from(personProjectMemberships)
    .innerJoin(peopleProfiles, eq(peopleProfiles.id, personProjectMemberships.personId))
    .where(eq(personProjectMemberships.projectId, projectId))
    .all();
  const person = members.find((m) => m.id === personId);
  if (!person?.links.some((link) => link.projectId === projectId && !link.isCrossProject))
    return null;
  const names = [person.name, ...person.aliases].filter(
    (name) =>
      name.trim() &&
      !members.some((m) => m.id !== personId && (m.name === name || m.aliases.includes(name))),
  );
  const materials = new Map(
    db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, projectId))
      .all()
      .map((m) => [m.id, m]),
  );
  function verify(ev: AnchoredEvidenceLocation) {
    const mat = materials.get(ev.materialId);
    if (!mat || !ev.matched) return null;
    const checked = resolveStrictEvidenceQuote(
      {
        materialId: mat.id,
        materialTitle: mat.title,
        quote: ev.quote,
        startOffset: ev.startOffset ?? undefined,
        endOffset: ev.endOffset ?? undefined,
        occurrenceIndex: ev.occurrenceIndex ?? undefined,
        paragraphIndex: ev.paragraphIndex ?? undefined,
        sheetName: ev.sheetName ?? undefined,
        cellRef: ev.cellRef ?? undefined,
      },
      materials,
      projectId,
    );
    if (!checked.ok || (ev.parseVersion && ev.parseVersion !== checked.anchor.parseVersion))
      return null;
    const anchor = checked.anchor;
    const offset = anchor.startOffset ?? 0;
    const line = mat.content.slice(
      mat.content.lastIndexOf("\n", offset - 1) + 1,
      offset + anchor.quote.length,
    );
    const timestamp = ev.timestamp?.trim();
    const time = timestamp && line.includes(timestamp) ? timestamp : "";
    const day = mat.recordedAt.match(/^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?/);
    const recordedAt =
      dateKey(time) !== null
        ? time
        : day && /^\d{1,2}:\d\d(:\d\d)?$/.test(time)
          ? `${day[0]} ${time}`
          : mat.recordedAt;
    const label = line.replace(/^[\s\d年月日./:\[\] -]+/, "");
    const direct =
      !anchor.quote.includes("\n") &&
      names.some(
        (name) =>
          label.startsWith(`${name}：`) ||
          label.startsWith(`${name}:`) ||
          label.startsWith(`${name}说：`),
      );
    return { anchor, recordedAt, time, direct, order: dateKey(recordedAt) };
  }
  const evidence = [...person.evidence];
  const revisions = db
    .select({
      people: sql<string>`json_extract(${vaultPublishRevisions.candidatePayloadJson}, '$.people')`,
    })
    .from(vaultPublishRevisions)
    .where(
      and(
        eq(vaultPublishRevisions.projectId, projectId),
        sql`json_extract(${vaultPublishRevisions.candidatePayloadJson}, '$.projectId') = ${projectId}`,
        sql`json_type(${vaultPublishRevisions.candidatePayloadJson}, '$.people') = 'array'`,
        inArray(vaultPublishRevisions.status, ["committed", "notified"]),
      ),
    )
    .all();
  for (const { people } of revisions) {
    for (const entry of JSON.parse(people)) {
      const parsed = historicalPerson.safeParse(entry);
      if (parsed.success && parsed.data.id === personId) evidence.push(...parsed.data.anchors);
    }
  }
  const unique = new Map<string, NonNullable<ReturnType<typeof verify>>>();
  function remember(source: NonNullable<ReturnType<typeof verify>>) {
    const { materialId, startOffset, endOffset } = source.anchor;
    const key = JSON.stringify([materialId, startOffset, endOffset]);
    if (!unique.has(key) || source.time) unique.set(key, source);
  }
  for (const ev of evidence) {
    const source = verify(ev);
    if (source) remember(source);
  }
  const issues = listStructuredFactsForProject(projectId)
    .reverse()
    .flatMap((fact) => {
      if (
        !fact.relatedPeople.some((name) => names.includes(name)) &&
        !fact.relatedPeople.includes(personId)
      )
        return [];
      const sources = fact.anchors.map(verify).filter((source) => source !== null);
      if (!sources.length || sources.length !== fact.anchors.length) return [];
      for (const source of sources) remember(source);
      if (fact.supersededByFactId || fact.validUntil || fact.category === "missing_param")
        return [];
      const risk =
        fact.status === "disputed" ||
        ["redline_rule", "capability_boundary", "conflict_ruling"].includes(fact.category) ||
        ["high", "critical"].includes(fact.severity);
      const action = fact.category === "confirmed_action" && fact.status !== "disputed";
      const pending = fact.status === "pending";
      if (!risk && !action && !pending) return [];
      return [
        {
          id: fact.id,
          title: fact.title,
          statement: fact.statement,
          status: fact.status,
          risk,
          action,
          category: fact.category,
          sources,
        },
      ];
    });
  const history = [...unique.values()].sort(
    (a, b) =>
      (b.order ?? -1) - (a.order ?? -1) ||
      (a.anchor.materialId === b.anchor.materialId
        ? (b.anchor.startOffset ?? 0) - (a.anchor.startOffset ?? 0)
        : a.anchor.materialId.localeCompare(b.anchor.materialId)),
  );
  const prep = delivery(projectId, person, names, verify);
  const tracked = new Set(readRoadmap(projectId).actions.map((a) => a.id));
  return {
    personId,
    projectId,
    history,
    issues: issues.filter(
      (i) => !i.action || !tracked.has(i.id) || prep.actions.some((a) => a.id === i.id),
    ),
    alert: person.alert,
    ...prep,
  };
}

export type ContactPrep = NonNullable<ReturnType<typeof prepareContact>>;

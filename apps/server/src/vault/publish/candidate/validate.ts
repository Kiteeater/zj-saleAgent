import type {
  AnchoredEvidenceLocation,
  EvidenceQuote,
  FactSourceRecord,
  KnowledgeVault,
} from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db } from "../../../db/index.js";
import {
  type MaterialRow,
  peopleProfiles,
  personProjectMemberships,
  structuredFacts,
} from "../../../db/schema.js";
import { verifyDraftsAgainstPolicy } from "../../cangting-policy.js";
import { type GroupedArchivePlanResult, resolveStrictEvidenceQuote } from "../../impact-planner.js";
import { directPromise, sourceLine } from "../../message-source.js";
import { actionEvidence, actionFromFact } from "../../sales-actions.js";
import { sha256Hex } from "../../storage/files.js";
import type { CandidateInput, ValidatedFactChange, ValidatedPersonChange } from "./types.js";

function resolveSlugForPerson(name: string): string {
  const clean = name.replace(/[（(][^）)]*[）)]/g, "").trim();
  const ascii = clean
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii.length >= 2) return ascii;
  return `p-${sha256Hex(clean).slice(0, 8)}`;
}

export function extractStrictAnchoredEvidence(
  quotes: EvidenceQuote[],
  materialMap: Map<string, MaterialRow>,
  projectId: string,
): { ok: boolean; anchors: AnchoredEvidenceLocation[]; errors: string[] } {
  const anchors: AnchoredEvidenceLocation[] = [];
  const errors: string[] = [];

  for (const ev of quotes) {
    const resolved = resolveStrictEvidenceQuote(ev, materialMap, projectId);
    if (!resolved.ok) {
      errors.push(resolved.error);
      continue;
    }
    anchors.push(resolved.anchor);
  }

  return { ok: errors.length === 0 && anchors.length > 0, anchors, errors };
}

export function validateChanges(
  params: CandidateInput,
  impact: GroupedArchivePlanResult,
  materialMap: Map<string, MaterialRow>,
) {
  const { project, taskId, confirmation, extraction } = params;
  const errors: string[] = [];
  const now = Date.now();
  const validatedFacts: ValidatedFactChange[] = [];
  const actions: KnowledgeVault["actionRoadmap"]["actions"] = [];

  const existingFacts = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, project.id))
    .all();
  const existingFactList: ValidatedFactChange[] = existingFacts.map((f) => ({
    id: f.id,
    category: f.category,
    subject: f.subject,
    predicate: f.predicate,
    value: f.value,
    status: f.status,
    title: f.title,
    statement: f.statement,
    severity: f.severity,
    relatedPeople: f.relatedPeople,
    anchors: f.evidenceJson,
    sources: f.sourcesJson ?? [],
    validFrom: f.validFrom ?? null,
    validUntil: f.validUntil ?? null,
    supersedesFactId: f.supersedesFactId ?? null,
    supersededByFactId: f.supersededByFactId ?? null,
  }));

  const buildSources = (
    anchors: AnchoredEvidenceLocation[],
    includeConfirm: boolean,
  ): FactSourceRecord[] => {
    const list: FactSourceRecord[] = anchors.map((a) => ({
      kind: "material",
      sourceId: a.materialId,
      label: a.materialTitle,
      recordedAt: now,
    }));
    if (includeConfirm && confirmation) {
      list.push({
        kind: "user_confirmation",
        sourceId: taskId,
        label: confirmation.reason || `用户确认裁决（${confirmation.action}）`,
        recordedAt: now,
        operator: confirmation.operator || "local-user",
      });
    }
    return list;
  };

  const existingPeopleAll = db.select().from(peopleProfiles).all();
  const memberships = db
    .select()
    .from(personProjectMemberships)
    .where(eq(personProjectMemberships.projectId, project.id))
    .all();
  const members = existingPeopleAll.filter((p) =>
    p.linkedProjects.some((lp) => lp.projectId === project.id),
  );
  for (const rawFact of impact.autoFacts) {
    const evCheck = extractStrictAnchoredEvidence(rawFact.evidence, materialMap, project.id);
    if (!evCheck.ok) {
      errors.push(...evCheck.errors);
      continue;
    }
    const factKey = `${project.id}:${rawFact.subject}:${rawFact.predicate}:${rawFact.value}`;
    const factId = `fact-${sha256Hex(factKey).slice(0, 10)}`;
    if (rawFact.category === "confirmed_action") {
      const speakers = new Set(
        evCheck.anchors.map((a) => directPromise(materialMap.get(a.materialId)?.content ?? "", a)),
      );
      const [speaker] = speakers;
      const existing = members.filter((p) => p.name === speaker);
      const incoming = impact.autoPeople.filter((p) => p.name === speaker);
      const unique =
        speaker &&
        speakers.size === 1 &&
        existing.length <= 1 &&
        incoming.length <= 1 &&
        (existing.length || incoming.length) &&
        !(existing.length && impact.personResolutionMap.get(speaker)?.mode === "create");
      actions.push(
        actionFromFact(
          { ...rawFact, evidence: evCheck.anchors.map(actionEvidence) },
          factId,
          unique ? speaker : undefined,
        ),
      );
    }
    const firstAnchor = evCheck.anchors[0];
    const validFrom = rawFact.validFrom || firstAnchor?.timestamp || null;
    const supersedesFactId = impact.supersededFactMap.get(factKey) ?? null;
    const resolvedStatus =
      confirmation &&
      !rawFact.predicate.startsWith("业务原话/") &&
      (rawFact.status === "pending" || rawFact.status === "disputed")
        ? "verified"
        : rawFact.status;
    validatedFacts.push({
      id: factId,
      category: rawFact.category,
      subject: rawFact.subject,
      predicate: rawFact.predicate,
      value: rawFact.value,
      status: resolvedStatus,
      title: rawFact.title,
      statement: rawFact.statement,
      severity: rawFact.severity,
      relatedPeople: rawFact.relatedPeople,
      anchors: evCheck.anchors,
      sources: buildSources(evCheck.anchors, Boolean(confirmation)),
      validFrom,
      validUntil: null,
      supersedesFactId,
      supersededByFactId: null,
    });
  }

  const validatedPeople: ValidatedPersonChange[] = [];

  for (const rawPerson of impact.autoPeople) {
    const evCheck = extractStrictAnchoredEvidence(rawPerson.evidence, materialMap, project.id);
    if (!evCheck.ok) {
      errors.push(...evCheck.errors);
      continue;
    }
    const resChoice = impact.personResolutionMap.get(rawPerson.name);
    const linkedExisting =
      resChoice?.mode === "link" && resChoice.targetPersonId
        ? existingPeopleAll.find((p) => p.id === resChoice.targetPersonId)
        : resChoice?.mode === "create"
          ? undefined
          : existingPeopleAll.find(
              (p) =>
                p.linkedProjects.some((lp) => lp.projectId === project.id) &&
                (p.name === rawPerson.name || p.aliases.includes(rawPerson.name)),
            );
    const baseSlug =
      linkedExisting?.slug ??
      `${resolveSlugForPerson(rawPerson.name)}-${sha256Hex(`${project.id}:${rawPerson.name}`).slice(0, 6)}`;
    const personId = linkedExisting?.id ?? `person-${baseSlug}`;
    const notePath = linkedExisting?.notePath ?? `people/${baseSlug}.md`;
    const firstQuote = evCheck.anchors[0];
    const unreadSummary = firstQuote
      ? `${firstQuote.timestamp ? `${firstQuote.timestamp} ` : ""}「${firstQuote.quote.slice(0, 60)}」`
      : `项目「${project.name}」有新动态`;

    const previous = memberships.find((m) => m.personId === personId);
    const proof = evCheck.anchors.flatMap((a) => {
      const line = sourceLine(materialMap.get(a.materialId)?.content ?? "", a);
      const label = line?.name === rawPerson.name ? line.label : undefined;
      return [
        label ?? "",
        ...a.quote
          .split(/[。；，,\n]/)
          .filter((s) => s.includes(rawPerson.name))
          .map((s) => s.split(rawPerson.name)[1]?.trim() ?? ""),
      ];
    });
    const decisive = proof.some(
      (s) =>
        /^(?:[（(]?(?:业主方?|客户方?)?)?(?:为|是|担任|负责|拥有|有权|负责预算)?(?:最终)?(?:审批|拍板|决策|决定权|签批)/.test(
          s,
        ) && !/[?？]|待确认|可能/.test(s),
    );
    const labelled =
      rawPerson.relationLabel &&
      proof.some(
        (s) => s === rawPerson.relationLabel || s.startsWith(`是${rawPerson.relationLabel}`),
      );
    const unprovenDecision = rawPerson.roleType === "owner_decision" && !decisive;
    const preserve =
      previous &&
      (unprovenDecision || (!labelled && !(rawPerson.roleType === "owner_decision" && decisive)));
    const roleType = preserve
      ? previous.roleType
      : unprovenDecision
        ? "owner_ops"
        : rawPerson.roleType;
    const relationLabel = preserve
      ? previous.relationLabel
      : unprovenDecision && !labelled
        ? "业主联系人（职责待确认）"
        : rawPerson.relationLabel || "职责待确认";

    validatedPeople.push({
      id: personId,
      slug: baseSlug,
      name: rawPerson.name,
      aliases: [...new Set([rawPerson.name, ...rawPerson.aliases])],
      org: rawPerson.org || project.ownerOrg || project.name,
      roleType,
      relationLabel,
      stance: rawPerson.stance || "提供现场实测信息",
      coreConcerns: rawPerson.coreConcerns,
      redlines: rawPerson.redlines,
      mustNotMention: rawPerson.mustNotMention,
      notePath,
      anchors: evCheck.anchors,
      unreadSummary,
    });
  }

  if (extraction.drafts.length > 0) {
    const audit = verifyDraftsAgainstPolicy({
      drafts: extraction.drafts,
    });
    if (!audit.passed) {
      errors.push(...audit.allViolations);
    }
    const existingPeople = db.select().from(peopleProfiles).all();
    const allForbidden = new Map<string, Set<string>>();
    for (const p of [...existingPeople, ...validatedPeople]) {
      if (p.mustNotMention.length === 0) continue;
      for (const key of [p.name, ...p.aliases]) {
        const set = allForbidden.get(key) ?? new Set<string>();
        for (const term of p.mustNotMention) {
          if (term.trim()) set.add(term.trim());
        }
        allForbidden.set(key, set);
      }
    }
    for (const draft of extraction.drafts) {
      for (const [personName, terms] of allForbidden.entries()) {
        if (draft.recipient.includes(personName) || draft.audienceType === "owner") {
          for (const term of terms) {
            if (draft.content.includes(term)) {
              errors.push(`草稿「${draft.title}」命中人物「${personName}」口径禁词：${term}`);
            }
          }
        }
      }
    }
  }

  return {
    errors,
    validatedFacts,
    validatedPeople,
    actions,
    existingFactList,
    existingPeopleAll,
    buildSources,
  };
}

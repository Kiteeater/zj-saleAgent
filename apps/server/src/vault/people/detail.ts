import type {
  IsolatedDraftItem,
  PersonProfile,
  VaultNoteDetail,
  VaultRevisionItem,
} from "@cangting/shared";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { personProjectMemberships, structuredFacts, vaultRevisions } from "../../db/schema.js";
import { getLatestCompletedVault } from "../cards.js";
import { reviewDraft } from "../draft-review.js";
import { MANUAL_ANNOTATION_MARKER } from "../notes/markdown.js";
import { getVaultNote } from "../notes/read.js";
import { scopePerson } from "./graph.js";
import { findPersonRow } from "./identity.js";
import { getDraftsForPerson } from "./profiles.js";

function parseManualMemosFromMarkdown(
  content: string | undefined,
): Array<{ text: string; createdAt?: string }> {
  if (!content) return [];
  const markerIdx = content.indexOf(MANUAL_ANNOTATION_MARKER);
  if (markerIdx === -1) return [];
  const after = content.slice(markerIdx + MANUAL_ANNOTATION_MARKER.length);
  const nextHeading = after.search(/\n##\s+/);
  const section = nextHeading >= 0 ? after.slice(0, nextHeading) : after;
  const memos: Array<{ text: string; createdAt?: string }> = [];
  for (const rawLine of section.split("\n")) {
    const cleaned = rawLine.replace(/^\s*[-*]\s*/, "").trim();
    if (!cleaned || cleaned.startsWith("<!--") || cleaned.startsWith("（可在此补充")) continue;
    const cleanedBullet = cleaned.replace(/^[-*]\s*/, "").trim();
    const tsMatch = /^\[([^\]]+)\]\s*(.+)$/.exec(cleanedBullet);
    if (tsMatch) {
      memos.push({ createdAt: tsMatch[1]?.trim(), text: tsMatch[2]?.trim() ?? cleanedBullet });
    } else {
      memos.push({ text: cleanedBullet });
    }
  }
  return memos;
}

export function getPersonDetail(
  personIdOrSlug: string,
  scope?: ReadonlySet<string>,
): {
  person: PersonProfile;
  note: VaultNoteDetail | null;
  relatedDrafts: Array<IsolatedDraftItem & { projectId?: string; projectCode?: string }>;
  recentRevisions: VaultRevisionItem[];
  manualMemos: Array<{ text: string; createdAt?: string }>;
  relatedActions: Array<{
    projectId: string;
    projectCode: string;
    projectName: string;
    id: string;
    title: string;
    deadline: string;
    urgency: "urgent" | "high" | "normal";
    completed: boolean;
    targetParty: string;
  }>;
  recentMentions: Array<{
    projectId: string;
    materialId: string;
    materialTitle: string;
    quote: string;
    speaker?: string;
    timestamp?: string;
    lineStart: number | null;
    startOffset: number | null;
    endOffset: number | null;
    paragraphIndex: number | null;
    sheetName: string | null;
    cellRef: string | null;
  }>;
} | null {
  const raw = findPersonRow(personIdOrSlug);
  if (!raw) return null;
  const person = scopePerson(raw, scope);
  if (!person.linkedProjects.length) return null;
  const partial = person !== raw;
  const note = partial ? null : getVaultNote(person.notePath);
  const manualMemos = parseManualMemosFromMarkdown(note?.content);

  // Gather related drafts & actions across all linked projects
  const relatedDrafts: Array<IsolatedDraftItem & { projectId?: string; projectCode?: string }> = [];
  const seenDraftIds = new Set<string>();
  const relatedActions: Array<{
    projectId: string;
    projectCode: string;
    projectName: string;
    id: string;
    title: string;
    deadline: string;
    urgency: "urgent" | "high" | "normal";
    completed: boolean;
    targetParty: string;
  }> = [];
  const seenActionIds = new Set<string>();
  const nameTokens = [...new Set([person.name, ...person.aliases])].filter((t) => t.length >= 2);

  for (const lp of person.linkedProjects) {
    if (lp.isCrossProject) continue;
    const v = getLatestCompletedVault(lp.projectId);
    if (!v) continue;
    if (
      !db
        .select()
        .from(personProjectMemberships)
        .where(
          and(
            eq(personProjectMemberships.personId, person.id),
            eq(personProjectMemberships.projectId, lp.projectId),
          ),
        )
        .get()
    )
      continue;
    for (const d of getDraftsForPerson(v, person)) {
      if (
        d.invalidReason ||
        !d.policyCheck.passed ||
        !reviewDraft(v, {
          projectId: lp.projectId,
          draftId: d.id,
          recipient: d.recipient,
          title: d.title,
          content: d.content,
          audienceType: d.audienceType,
        }).passed ||
        (d.memberId
          ? d.memberId !== person.id
          : ![person.name, ...person.aliases].includes(d.recipient.split(/[（(]/)[0].trim()))
      )
        continue;
      const key = `${lp.projectId}:${d.id}`;
      if (seenDraftIds.has(key)) continue;
      seenDraftIds.add(key);
      relatedDrafts.push({ ...d, projectId: lp.projectId, projectCode: lp.projectCode });
    }
    for (const act of v.actionRoadmap.actions) {
      const matched = act.binding
        ? act.binding.memberId === person.id
        : nameTokens.includes(act.targetParty) || nameTokens.includes(act.follow?.person ?? "");
      if (!matched) continue;
      const aKey = `${lp.projectId}:${act.id}`;
      if (seenActionIds.has(aKey)) continue;
      seenActionIds.add(aKey);
      relatedActions.push({
        projectId: lp.projectId,
        projectCode: lp.projectCode,
        projectName: lp.projectName,
        id: act.id,
        title: act.title,
        deadline: act.deadline,
        urgency: act.urgency,
        completed: act.completed,
        targetParty: act.targetParty,
      });
    }
  }
  const recentRevisions: VaultRevisionItem[] = db
    .select()
    .from(vaultRevisions)
    .where(eq(vaultRevisions.notePath, person.notePath))
    .orderBy(desc(vaultRevisions.createdAt))
    .limit(10)
    .all()
    .map((r) => ({ ...r, excerptOnly: Boolean(r.excerptOnly) }));

  const memberships = db
    .select()
    .from(personProjectMemberships)
    .where(eq(personProjectMemberships.personId, person.id))
    .orderBy(desc(personProjectMemberships.updatedAt))
    .all();

  const recentMentions: Array<{
    projectId: string;
    materialId: string;
    materialTitle: string;
    quote: string;
    speaker?: string;
    timestamp?: string;
    lineStart: number | null;
    startOffset: number | null;
    endOffset: number | null;
    paragraphIndex: number | null;
    sheetName: string | null;
    cellRef: string | null;
  }> = [];
  const seenMentionKey = new Set<string>();
  for (const mem of memberships) {
    if (scope && !scope.has(mem.projectId)) continue;
    for (const ev of mem.evidenceJson) {
      const k = `${mem.projectId}:${ev.materialId}:${ev.quote}`;
      if (seenMentionKey.has(k)) continue;
      seenMentionKey.add(k);
      recentMentions.push({
        projectId: mem.projectId,
        materialId: ev.materialId,
        materialTitle: ev.materialTitle,
        quote: ev.quote,
        speaker: ev.speaker,
        timestamp: ev.timestamp,
        lineStart: ev.lineStart,
        startOffset: ev.startOffset,
        endOffset: ev.endOffset,
        paragraphIndex: ev.paragraphIndex ?? null,
        sheetName: ev.sheetName ?? null,
        cellRef: ev.cellRef ?? null,
      });
    }
  }
  const linkedProjectIds = new Set(person.linkedProjects.map((lp) => lp.projectId));
  const personFacts = db
    .select()
    .from(structuredFacts)
    .orderBy(desc(structuredFacts.createdAt))
    .all()
    .filter(
      (f) =>
        linkedProjectIds.has(f.projectId) &&
        (f.relatedPeople.includes(person.name) ||
          person.aliases.some((a) => f.relatedPeople.includes(a))),
    );
  for (const fact of personFacts) {
    for (const ev of fact.evidenceJson) {
      const k = `${fact.projectId}:${ev.materialId}:${ev.quote}`;
      if (seenMentionKey.has(k)) continue;
      seenMentionKey.add(k);
      recentMentions.push({
        projectId: fact.projectId,
        materialId: ev.materialId,
        materialTitle: ev.materialTitle,
        quote: ev.quote,
        speaker: ev.speaker,
        timestamp: ev.timestamp,
        lineStart: ev.lineStart,
        startOffset: ev.startOffset,
        endOffset: ev.endOffset,
        paragraphIndex: ev.paragraphIndex ?? null,
        sheetName: ev.sheetName ?? null,
        cellRef: ev.cellRef ?? null,
      });
    }
  }

  return {
    person,
    note,
    relatedDrafts,
    recentRevisions: partial ? [] : recentRevisions,
    manualMemos,
    relatedActions,
    recentMentions,
  };
}

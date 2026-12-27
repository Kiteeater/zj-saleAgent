import type { EvidenceQuote, FollowCommand, SalesAction } from "@cangting/shared";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { peopleProfiles, personProjectMemberships, sourceMaterials } from "../db/schema.js";
import { readRoadmap } from "./sales-actions.js";
import { getLatestCompletedVault } from "./vault-manager.js";

export function transition(
  projectId: string,
  a: SalesAction,
  command: FollowCommand,
  actor: string,
  now = Date.now(),
): SalesAction | null {
  const { kind, note, person, channel, at, quote, materialId, draftId } = command;
  const { follow, completed, reviewReason, binding } = a;
  const history = a.history ?? [];
  const version = (a.actionVersion ?? 0) + 1;
  const next = { ...a };
  let evidence: EvidenceQuote | undefined;
  if (kind === "撤销") {
    const last = history.at(-1);
    if (!last || last.version !== version - 1 || last.command.kind === "撤销") return null;
    next.follow = last.previous.follow;
    next.reviewReason = last.previous.reviewReason;
    next.completed = last.previous.completed;
    if (
      last.previous.binding &&
      readRoadmap(projectId).actions.some(
        (x) => x.id !== a.id && x.binding?.draftId === last.previous.binding?.draftId,
      )
    )
      return null;
    next.binding = last.previous.binding;
  } else {
    if (completed || follow?.phase === "终止") return null;
    if (reviewReason && !["继续", "终止", "等待中"].includes(kind)) return null;
    switch (kind) {
      case "解除关联":
        if (!binding) return null;
        next.binding = undefined;
        break;
      case "确认已交付":
        if (
          !follow ||
          follow.deliveredAt ||
          follow.person !== a.targetParty ||
          a.targetParty === "待确认" ||
          !/(发给|发出|发送|交付|提交|递交|交清单|发清单)/.test(a.title)
        )
          return null;
        next.follow = { ...follow, deliveredAt: now };
        if (follow.phase === "已联系") next.completed = true;
        break;
      case "关联草稿": {
        const draft = getLatestCompletedVault(projectId)?.isolatedDrafts.drafts.find(
          (d) => d.id === draftId,
        );
        if (
          !draft?.memberId ||
          draft.invalidReason ||
          readRoadmap(projectId).actions.some(
            (x) => x.id !== a.id && x.binding?.draftId === draftId,
          )
        )
          return null;
        const member = db
          .select()
          .from(personProjectMemberships)
          .innerJoin(peopleProfiles, eq(peopleProfiles.id, personProjectMemberships.personId))
          .where(
            and(
              eq(personProjectMemberships.projectId, projectId),
              eq(personProjectMemberships.personId, draft.memberId),
            ),
          )
          .get();
        if (
          !member ||
          ![member.people_profiles.name, ...member.people_profiles.aliases].includes(
            a.targetParty.split(/[（(]/)[0].trim(),
          ) ||
          ![member.people_profiles.name, ...member.people_profiles.aliases].includes(
            draft.recipient.split(/[（(]/)[0].trim(),
          )
        )
          return null;
        next.binding = { draftId: draft.id, memberId: draft.memberId };
        break;
      }
      case "已联系":
        if (!person || !channel || person === "待确认" || (at !== undefined && at <= now))
          return null;
        next.follow = {
          deliveredAt: follow?.deliveredAt,
          phase: at ? "等待中" : kind,
          person,
          channel,
          contactedAt: now,
          note,
          at,
        };
        break;
      case "等待中":
        if (!follow || !at || at <= now) return null;
        next.follow = { ...follow, phase: kind, note, at };
        next.reviewReason = undefined;
        break;
      case "部分回复":
      case "完整回复": {
        if (!follow || !materialId || !quote || follow.phase === "完整回复") return null;
        const m = db
          .select()
          .from(sourceMaterials)
          .where(and(eq(sourceMaterials.projectId, projectId), eq(sourceMaterials.id, materialId)))
          .get();
        if (
          !m ||
          m.content.indexOf(quote) < 0 ||
          m.content.indexOf(quote) !== m.content.lastIndexOf(quote) ||
          history.some(
            (h) =>
              h.evidence?.materialId === materialId &&
              h.evidence.quote === quote &&
              h.command.kind === kind &&
              h.command.note === note &&
              history.at(-1)?.command.kind !== "撤销",
          )
        )
          return null;
        const startOffset = m.content.indexOf(quote);
        evidence = {
          materialId,
          materialTitle: m.title,
          quote,
          startOffset,
          endOffset: startOffset + quote.length,
        };
        next.follow = { ...follow, phase: kind, note, at: undefined };
        break;
      }
      case "复核":
        next.reviewReason = note;
        break;
      case "继续":
        if (!reviewReason) return null;
        next.reviewReason = undefined;
        break;
      case "终止":
        next.follow = {
          ...(follow ?? { person: a.targetParty, channel: "", contactedAt: 0 }),
          phase: kind,
          note,
          at: undefined,
        };
        next.reviewReason = undefined;
        break;
      case "解决":
        if (follow && follow.phase !== "完整回复") return null;
        next.completed = true;
        break;
    }
  }
  next.history = [
    ...history,
    {
      command,
      actor,
      recordedAt: now,
      version,
      previous: { follow, completed, reviewReason, binding },
      evidence,
    },
  ];
  return next;
}

export function applyReplies(
  projectId: string,
  actions: SalesAction[],
  quotes: EvidenceQuote[],
  now: number,
) {
  for (const e of quotes) {
    const sender = e.speaker || e.quote.match(/^([^：:]{2,24})[：:]/)?.[1];
    if (
      !sender ||
      !e.quote.includes(sender) ||
      !/(水深.*米|已发|已附|已补|见附件|如下|发来|先给)/.test(e.quote)
    )
      continue;
    const matches = actions.filter(
      (a) =>
        a.follow?.person === sender &&
        a.follow.phase === "等待中" &&
        !a.reviewReason &&
        !a.completed &&
        a.follow.contactedAt <= now,
    );
    const candidates = matches.flatMap((a) => {
      const items =
        a.follow?.note
          .split(/[、，,；;]/)
          .map((x) => x.trim())
          .filter((x) => x.length >= 2) ?? [];
      const seen = items.filter(
        (x) => e.quote.includes(x) && !/(没|未|不|暂|别|待|可能|？|\?)/.test(e.quote),
      );
      if (!seen.length) return [];
      return [{ a, missing: items.filter((x) => !seen.includes(x)) }];
    });
    if (candidates.length !== 1) continue;
    const { a, missing } = candidates[0];
    if (a.history?.some((h) => h.evidence?.quote === e.quote || h.command.key === e.materialId))
      continue;
    const changed = transition(
      projectId,
      a,
      {
        kind: "部分回复",
        key: e.materialId,
        note: missing.join("、") || "核对回复是否齐全",
        materialId: e.materialId,
        quote: e.quote,
      },
      "archive",
      now,
    );
    if (changed)
      Object.assign(a, changed, { manual: true, actionVersion: (a.actionVersion ?? 0) + 1 });
  }
}

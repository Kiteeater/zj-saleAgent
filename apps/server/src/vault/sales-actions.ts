import { createHash } from "node:crypto";
import type {
  ActionRoadmapPayload,
  AnchoredEvidenceLocation,
  ExtractedArchiveFact,
} from "@cangting/shared";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { type MaterialRow, knowledgeCards, projects } from "../db/schema.js";
import { resolveStrictEvidenceQuote } from "./impact-planner.js";

type Action = ActionRoadmapPayload["actions"][number];

export function actionEvidence(anchor: AnchoredEvidenceLocation) {
  return {
    ...anchor,
    paragraphIndex: anchor.paragraphIndex ?? undefined,
    sheetName: anchor.sheetName ?? undefined,
    cellRef: anchor.cellRef ?? undefined,
    occurrenceIndex: anchor.occurrenceIndex ?? undefined,
    startOffset: anchor.startOffset ?? undefined,
    endOffset: anchor.endOffset ?? undefined,
  };
}

export function actionFromFact(fact: ExtractedArchiveFact, id: string, speaker?: string): Action {
  const info = fact.commitment;
  const exact = (value?: string) =>
    value?.trim() && fact.evidence.some((e) => e.quote.includes(value.trim()))
      ? value.trim()
      : "待确认";
  const person = (value?: string) =>
    /^(我|他|她|对方|有人|某人|他们|我们|发言人[A-Z0-9]+)$/.test(value?.trim() ?? "")
      ? "待确认"
      : exact(value);
  const claimed = info?.owner ?? fact.subject;
  const owner =
    speaker && (claimed === speaker || claimed === "我" || claimed === "待确认")
      ? speaker
      : person(claimed);
  const targetParty = person(info?.targetParty);
  const side = owner === "待确认" ? "待确认" : (info?.side ?? "待确认");
  return {
    id,
    title: fact.title,
    details: fact.statement,
    owner,
    targetParty,
    side,
    deadline: exact(info?.deadline),
    urgency: fact.severity === "critical" ? "urgent" : fact.severity === "high" ? "high" : "normal",
    category: side === "内部" ? "internal_align" : "owner_delivery",
    completed: false,
    confirmed: false,
    evidence: fact.evidence,
  };
}

export function readRoadmap(projectId: string): ActionRoadmapPayload {
  const card = db
    .select()
    .from(knowledgeCards)
    .where(
      and(eq(knowledgeCards.projectId, projectId), eq(knowledgeCards.cardType, "action_roadmap")),
    )
    .get();
  return (card?.payload as ActionRoadmapPayload | undefined) ?? { actions: [] };
}

export function linkActionEvidence(
  projectId: string,
  factId: string,
  anchors: AnchoredEvidenceLocation[],
) {
  const payload = readRoadmap(projectId);
  const item = payload.actions.find((a) => a.id === factId);
  if (!item) return;
  item.evidence = anchors.map(actionEvidence);
  db.update(knowledgeCards)
    .set({ payload, updatedAt: Date.now() })
    .where(
      and(eq(knowledgeCards.projectId, projectId), eq(knowledgeCards.cardType, "action_roadmap")),
    )
    .run();
}

export function listSalesActions() {
  return db
    .select({
      projectId: projects.id,
      projectName: projects.name,
      projectCode: projects.code,
      payload: knowledgeCards.payload,
    })
    .from(knowledgeCards)
    .innerJoin(projects, eq(knowledgeCards.projectId, projects.id))
    .where(eq(knowledgeCards.cardType, "action_roadmap"))
    .all()
    .flatMap(({ payload, ...project }) =>
      (payload as ActionRoadmapPayload).actions.map((action) => ({ ...project, action })),
    );
}

function sourceKey(a: Action) {
  return createHash("sha256")
    .update(JSON.stringify([a.title.trim(), a.evidence[0]?.quote.trim()]))
    .digest("hex");
}

export function mergeActions(
  projectId: string,
  incoming: Action[],
  materials?: MaterialRow[],
): ActionRoadmapPayload {
  const { actions } = readRoadmap(projectId);
  const original = [...actions];
  const byId = new Map(materials?.map((m) => [m.id, m]));
  for (const item of incoming) {
    const evidence = materials
      ? item.evidence.flatMap((e) => {
          const result = resolveStrictEvidenceQuote(e, byId, projectId);
          return result.ok ? [actionEvidence(result.anchor)] : [];
        })
      : item.evidence;
    if (!evidence.length || item.category === "cross_project") continue;
    const key = sourceKey({ ...item, evidence });
    const id = materials ? `action-${key.slice(0, 20)}` : item.id;
    const sharesEvidence = (a: Action) =>
      a.evidence.some((e) =>
        evidence.some((q) => q.materialId === e.materialId && q.quote.trim() === e.quote.trim()),
      );
    const matches = original.filter(sharesEvidence);
    const uniqueSource =
      materials && matches.length === 1 && incoming.filter(sharesEvidence).length === 1;
    const previous =
      actions.find(
        (a) =>
          a.id === id ||
          (a.sourceKey ?? sourceKey(a)) === key ||
          (materials && a.id === item.id && sharesEvidence(a)),
      ) ?? (uniqueSource ? matches[0] : undefined);
    if (previous?.manual || previous?.completed || (materials && previous?.id.startsWith("fact-")))
      continue;
    const next = {
      ...item,
      follow: undefined,
      history: undefined,
      binding: undefined,
      reviewReason: undefined,
      actionVersion: previous ? (previous.actionVersion ?? 0) + 1 : 0,
      evidence,
      id: previous?.id ?? id,
      sourceKey: key,
      completed: false,
      manual: false,
      confirmed: false,
    };
    if (previous) Object.assign(previous, next);
    else actions.push(next);
  }
  return { actions };
}

export function applyScopeChanges(
  roadmap: ActionRoadmapPayload,
  facts: { id: string; predicate: string; value: string; evidence: Action["evidence"] }[],
) {
  for (const f of facts) {
    if (f.predicate === "业务原话/清理范围") {
      for (const a of roadmap.actions)
        if (
          a.follow &&
          !a.completed &&
          a.follow.phase !== "终止" &&
          a.title.includes("清理") &&
          !a.reviewReason
        ) {
          a.reviewReason = "清理暂缓，请复核原安排";
          a.actionVersion = (a.actionVersion ?? 0) + 1;
        }
      for (const a of roadmap.actions)
        if (!a.completed && !a.manual && a.title.includes("清理") && !a.details.includes("暂缓")) {
          a.details += " · 清理暂缓，原承诺仍计到期，请协商复核";
          a.actionVersion = (a.actionVersion ?? 0) + 1;
        }
    }
    const title =
      f.predicate === "业务原话/查坝范围" && f.value === "独立推进"
        ? "单列查坝方案"
        : f.predicate === "业务原话/现场风险"
          ? "研发评估缠绕风险"
          : "";
    if (title && !roadmap.actions.some((a) => a.id === f.id || a.title === title))
      roadmap.actions.push({
        id: f.id,
        title,
        side: "内部",
        confirmed: false,
        owner: "待确认",
        targetParty: "待确认",
        deadline: "待确认",
        urgency: "normal",
        category: "internal_align",
        details: f.evidence[0].quote,
        completed: false,
        evidence: f.evidence,
      });
  }
}

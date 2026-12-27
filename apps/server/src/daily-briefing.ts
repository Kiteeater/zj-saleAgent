import {
  type ActionRoadmapPayload,
  type Attention,
  type ChatCitationItem,
  type TruthReconciliationPayload,
  actionDate,
  resting,
} from "@cangting/shared";
import { and, desc, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { allowed } from "./attention.js";
import { db } from "./db/index.js";
import {
  knowledgeCards,
  projects,
  sourceMaterials,
  structuredFacts,
  vaultRevisions,
} from "./db/schema.js";
import { listArchiveJobs } from "./vault/archive-jobs.js";
import { attentionEnabled, resolveStrictEvidenceQuote } from "./vault/impact-planner.js";

export const briefingWindow = z
  .object({
    yesterday: z.coerce.number().int().safe(),
    today: z.coerce.number().int().safe(),
    day: z.string().date(),
    scope: z.string().transform((str, ctx) => {
      try {
        return z.array(z.string().min(1)).parse(JSON.parse(str));
      } catch {
        ctx.addIssue({ code: "custom", message: "无效项目范围" });
        return z.NEVER;
      }
    }),
  })
  .refine(
    ({ yesterday, today, day }) =>
      Math.abs(today - yesterday - 86400000) <= 7200000 &&
      Math.abs(Date.parse(day) - today) <= 50400000,
  );

type Kind = "urgent" | "follow" | "change";
type Item = {
  attention?: Attention;
  projectId: string;
  project: string;
  kind: Kind;
  title: string;
  reason: string;
  detail: string;
  citation?: ChatCitationItem;
  actionId?: string;
};

type Action = ActionRoadmapPayload["actions"][number];

function isTodo(a: Action) {
  return (
    a.confirmed !== undefined || a.side !== undefined || a.manual !== undefined || !!a.sourceKey
  );
}

function actionPriority(a: Action, day: string) {
  const legacyDate = !isTodo(a) && a.deadline.match(/^\d{4}-\d{2}-\d{2}(?!\d)/)?.[0];
  const due = actionDate(a.deadline) ?? (legacyDate ? actionDate(legacyDate) : null);
  if (due && due < day) return { due, rank: 0, reason: "逾期" };
  if (due === day) return { due, rank: 1, reason: "今日到期" };
  if (a.urgency === "urgent") return { due, rank: 2, reason: "紧急" };
  if (a.urgency === "high") return { due, rank: 4, reason: "优先跟进" };
  return { due, rank: 5, reason: "跟进" };
}

export function dailyBriefing({
  yesterday,
  today,
  day,
  scope: requested,
}: z.infer<typeof briefingWindow>) {
  const scope = db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(inArray(projects.id, requested.filter(allowed)))
    .all();
  const names = new Map(scope.map((p) => [p.id, p.name]));
  const ids = [...names.keys()];
  const rows: (Item & { rank: number; order: string })[] = [];
  const receipts = ids
    .filter(attentionEnabled)
    .flatMap((id) => listArchiveJobs(id))
    .filter((j) => j.attention);
  const refs = new Map(
    receipts.flatMap((j) =>
      j.attention?.actionId
        ? [[`${j.projectId}:${j.attention.actionId}`, j.attention] as const]
        : [],
    ),
  );
  const actionIds = new Set<string>();
  const actionTitles = new Set<string>();
  const todoTitles = new Set<string>();
  const key = (id: string, title: string) => JSON.stringify([id, title.replace(/\s/g, "")]);
  function add(
    projectId: string,
    rank: number,
    title: string,
    reason: string,
    detail: string,
    evidence: ChatCitationItem[] = [],
    order = "~",
    actionId?: string,
    attention?: Attention,
  ) {
    const project = names.get(projectId);
    if (!project || !title.trim()) return;
    let citation: ChatCitationItem | undefined;
    for (const ev of evidence) {
      const mat = db
        .select()
        .from(sourceMaterials)
        .where(and(eq(sourceMaterials.projectId, projectId), eq(sourceMaterials.id, ev.materialId)))
        .get();
      if (!mat) continue;
      const checked = resolveStrictEvidenceQuote(
        {
          materialId: mat.id,
          materialTitle: mat.title,
          speaker: ev.speaker ?? undefined,
          timestamp: ev.timestamp ?? undefined,
          paragraphIndex: ev.paragraphIndex ?? undefined,
          sheetName: ev.sheetName ?? undefined,
          cellRef: ev.cellRef ?? undefined,
          quote: ev.quote,
          startOffset: ev.startOffset ?? undefined,
          endOffset: ev.endOffset ?? undefined,
        },
        new Map([[mat.id, mat]]),
        projectId,
      );
      if (checked.ok) {
        citation = checked.anchor;
        break;
      }
    }
    if (attention && !attention.primary && rank > 1) return;
    rows.push({
      attention,
      projectId,
      project,
      kind: rank < 4 ? "urgent" : rank < 6 ? "follow" : "change",
      title,
      reason,
      detail,
      citation,
      actionId,
      rank,
      order,
    });
  }
  const cards = db
    .select()
    .from(knowledgeCards)
    .where(
      and(
        inArray(knowledgeCards.projectId, ids),
        inArray(knowledgeCards.cardType, ["action_roadmap", "truth_reconciliation"]),
      ),
    )
    .all();
  for (const { projectId: id, cardType, payload } of cards) {
    if (cardType === "action_roadmap") {
      const { actions } = payload as ActionRoadmapPayload;
      for (const a of actions) {
        if (a.id) actionIds.add(key(id, a.id));
        actionTitles.add(key(id, a.title));
        if (isTodo(a)) todoTitles.add(key(id, a.title));
      }
      for (const a of actions) {
        const todo = isTodo(a);
        if (
          resting(a) ||
          a.category === "cross_project" ||
          (!todo && todoTitles.has(key(id, a.title)))
        )
          continue;
        const { reason, rank, due } = actionPriority(a, day);
        const status = todo ? (a.confirmed ? "已确认" : "待确认") : "";
        const deadline = todo && a.deadline === "待确认" ? "日期待确认" : a.deadline;
        const parties = todo
          ? [a.side ?? "待确认", [a.owner, a.targetParty].filter(Boolean).join(" → ")]
          : [a.owner, a.targetParty];
        add(
          id,
          rank,
          a.title,
          [reason, deadline, status].filter(Boolean).join(" · "),
          [...parties, a.details, a.dependsOn, a.manual && "人工修订"].filter(Boolean).join(" · "),
          a.evidence,
          due ?? undefined,
          todo ? a.id : undefined,
          refs.get(`${id}:${a.id}`),
        );
      }
    } else {
      for (const c of (payload as TruthReconciliationPayload).conflicts)
        if (c.severity === "high")
          add(
            id,
            3,
            c.field,
            "高风险冲突",
            `${c.oldValue} → ${c.newValue} · ${c.explanation}`,
            c.evidence,
          );
    }
  }
  const facts = db
    .select()
    .from(structuredFacts)
    .where(
      and(
        inArray(structuredFacts.projectId, ids),
        isNull(structuredFacts.supersededByFactId),
        inArray(structuredFacts.category, [
          "confirmed_action",
          "missing_param",
          "conflict_ruling",
          "confirmed_fact",
        ]),
      ),
    )
    .all();
  for (const f of facts) {
    const from = f.validFrom?.slice(0, 10);
    const until = f.validUntil?.slice(0, 10);
    if (
      (until && z.string().date().safeParse(until).success && until < day) ||
      (from && z.string().date().safeParse(from).success && from > day)
    )
      continue;
    if (f.category === "missing_param") {
      if (attentionEnabled(f.projectId))
        add(f.projectId, 5, f.title, "待补信息", f.statement, f.evidenceJson);
      continue;
    }
    if (f.category === "confirmed_fact") continue;
    const action = f.category === "confirmed_action";
    if (
      action &&
      (f.status !== "verified" ||
        actionIds.has(key(f.projectId, f.id)) ||
        actionTitles.has(key(f.projectId, f.title)) ||
        actionTitles.has(key(f.projectId, f.statement)))
    )
      continue;
    if (f.category === "conflict_ruling" && f.status !== "disputed") continue;
    add(
      f.projectId,
      ["critical", "high"].includes(f.severity) ? 3 : 5,
      f.title,
      action ? "已确认行动" : "争议待核",
      f.statement,
      f.evidenceJson,
    );
  }
  const announced = new Set<string>();
  for (const job of receipts) {
    const item = job.attention;
    if (!item?.primary || item.actionId || announced.has(item.key)) continue;
    const event = job.businessEvents?.find((e) => e.id === item.key);
    announced.add(item.key);
    add(
      job.projectId,
      item.level === "decision" ? 2 : 6,
      item.level === "decision" ? "待确认" : (event?.after.basis ?? "项目变化"),
      item.reason,
      item.reason,
      event?.after.evidence,
      undefined,
      undefined,
      item,
    );
  }
  const versions = db
    .select()
    .from(vaultRevisions)
    .where(
      and(
        inArray(vaultRevisions.projectId, ids),
        gte(vaultRevisions.createdAt, yesterday),
        lt(vaultRevisions.createdAt, today),
      ),
    )
    .orderBy(desc(vaultRevisions.createdAt))
    .all();
  const seen = new Set<string>();
  for (const v of versions) {
    if (
      !v.projectId ||
      receipts.some(
        (j) =>
          j.projectId === v.projectId &&
          j.publishedRevisionId &&
          j.publishedRevisionId === v.revisionId,
      )
    )
      continue;
    const k = key(v.projectId, v.notePath);
    if (seen.has(k)) continue;
    seen.add(k);
    const title = v.notePath.split("/").pop()?.replace(/\.md$/, "") || v.notePath;
    add(
      v.projectId,
      6,
      title,
      v.beforeExcerpt ? "昨日更新" : "昨日新增",
      [v.summary, v.beforeExcerpt && `前 · ${v.beforeExcerpt}`, `后 · ${v.afterExcerpt}`]
        .filter(Boolean)
        .join("\n"),
      [],
      String(today - v.createdAt).padStart(9, "0"),
    );
  }
  const items: Item[] = [];
  const unique = new Set<string>();
  for (const { rank, order, ...item } of rows.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.order.localeCompare(b.order) ||
      a.project.localeCompare(b.project, "zh") ||
      a.title.localeCompare(b.title, "zh"),
  )) {
    const k =
      item.attention?.key ??
      (item.actionId
        ? key(item.projectId, `待办${item.actionId}`)
        : key(item.projectId, (item.kind === "change" ? "版本" : "事项") + item.title));
    if (unique.has(k)) continue;
    unique.add(k);
    items.push(item);
  }
  return { day, projectCount: ids.length, items };
}

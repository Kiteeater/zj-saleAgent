import type {
  ActionRoadmapPayload,
  ChatCitationItem,
  TechBoundaryPayload,
  TruthReconciliationPayload,
} from "@cangting/shared";
import { and, desc, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db/index.js";
import {
  knowledgeCards,
  projects,
  sourceMaterials,
  structuredFacts,
  vaultRevisions,
} from "./db/schema.js";
import { resolveStrictEvidenceQuote } from "./vault/impact-planner.js";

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
  projectId: string;
  project: string;
  kind: Kind;
  title: string;
  reason: string;
  detail: string;
  citation?: ChatCitationItem;
};

function actionRows(actions: ActionRoadmapPayload["actions"], day: string) {
  return actions
    .filter((a) => !a.completed && a.category !== "cross_project")
    .map((a) => {
      const date = a.deadline.match(/^\d{4}-\d{2}-\d{2}(?!\d)/)?.[0];
      const due = date && z.string().date().safeParse(date).success ? date : undefined;
      if (due && due < day) return { a, due, rank: 0, reason: "逾期" };
      if (due === day) return { a, due, rank: 1, reason: "今日到期" };
      if (a.urgency === "urgent") return { a, due, rank: 2, reason: "紧急" };
      if (a.urgency === "high") return { a, due, rank: 4, reason: "优先跟进" };
      return { a, due, rank: 5, reason: "跟进" };
    });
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
    .where(inArray(projects.id, requested))
    .all();
  const names = new Map(scope.map((p) => [p.id, p.name]));
  const ids = [...names.keys()];
  const rows: (Item & { rank: number; order: string })[] = [];
  const completed = new Set<string>();
  const key = (id: string, title: string) => JSON.stringify([id, title.replace(/\s/g, "")]);
  function add(
    projectId: string,
    rank: number,
    title: string,
    reason: string,
    detail: string,
    evidence: ChatCitationItem[] = [],
    order = "~",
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
          speaker: ev.speaker,
          timestamp: ev.timestamp,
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
    rows.push({
      projectId,
      project,
      kind: rank < 4 ? "urgent" : rank < 6 ? "follow" : "change",
      title,
      reason,
      detail,
      citation,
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
        inArray(knowledgeCards.cardType, [
          "action_roadmap",
          "tech_boundary",
          "truth_reconciliation",
        ]),
      ),
    )
    .all();
  for (const { projectId: id, cardType, payload } of cards) {
    if (cardType === "action_roadmap") {
      const { actions } = payload as ActionRoadmapPayload;
      for (const a of actions) if (a.completed) completed.add(key(id, a.title));
      for (const { a, reason, rank, due } of actionRows(actions, day)) {
        add(
          id,
          rank,
          a.title,
          [reason, a.deadline].filter(Boolean).join(" · "),
          [a.owner, a.targetParty, a.details, a.dependsOn].filter(Boolean).join(" · "),
          a.evidence,
          due,
        );
      }
    } else if (cardType === "tech_boundary") {
      for (const p of (payload as TechBoundaryPayload).missingParameters)
        add(
          id,
          3,
          p.paramName,
          `阻塞 · ${p.blockingStep}`,
          [p.askWhom, p.whyCritical].join(" · "),
          p.evidence,
        );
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
        inArray(structuredFacts.category, ["confirmed_action", "missing_param", "conflict_ruling"]),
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
    const action = f.category === "confirmed_action";
    if (
      action &&
      (f.status !== "verified" ||
        completed.has(key(f.projectId, f.title)) ||
        completed.has(key(f.projectId, f.statement)))
    )
      continue;
    if (f.category === "conflict_ruling" && f.status !== "disputed") continue;
    add(
      f.projectId,
      ["critical", "high"].includes(f.severity) ? 3 : 5,
      f.title,
      action ? "已确认行动" : f.category === "missing_param" ? "待核参数" : "争议待核",
      f.statement,
      f.evidenceJson,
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
    if (!v.projectId) continue;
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
    const k = key(item.projectId, (item.kind === "change" ? "版本" : "事项") + item.title);
    if (unique.has(k)) continue;
    unique.add(k);
    items.push(item);
  }
  return { day, projectCount: ids.length, items };
}

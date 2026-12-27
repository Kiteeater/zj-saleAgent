import { createHash } from "node:crypto";
import type { AnchoredEvidenceLocation } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { db, sqlite } from "../db/index.js";
import {
  personProjectMemberships as memberships,
  peopleProfiles,
  projects,
  sourceMaterials,
  structuredFacts,
} from "../db/schema.js";

const roles = ["决策", "预算", "采购", "技术", "实际使用", "推动"] as const;
const relations = ["审批", "汇报", "协作"] as const;
const patterns: Record<(typeof roles)[number], RegExp> = {
  决策: /决策|拍板|最终审批|最终决定|定夺/,
  预算: /预算|经费审批|资金审批/,
  采购: /采购|招采|招标/,
  技术: /技术|选型|研发评估/,
  实际使用: /实际使用|使用人|使用方|一线操作|现场操作|日常使用/,
  推动: /推动|推进|牵头|协调人/,
};
const change = z.object({
  version: z.string(),
  person: z.string().min(1),
  other: z.string().nullable(),
  kind: z.enum([...roles, ...relations]),
  value: z.enum(["成立", "不成立", "未知", "恢复推断"]),
  reason: z.string().trim().min(1).max(300),
});
type Change = z.infer<typeof change>;
type Basis = {
  value: string;
  reason: string;
  anchor?: AnchoredEvidenceLocation;
  disputed: boolean;
};
type Claim = Pick<Change, "person" | "other" | "kind"> & {
  basis: Basis[];
  history: { value: string; reason: string; at: number; source: string }[];
};
const hash = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
const keyOf = ({ person, other, kind }: Pick<Claim, "person" | "other" | "kind">) =>
  JSON.stringify([person, other, kind]);

function readChain(projectId: string) {
  if (!db.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get())
    return null;
  const rows = db
    .select({
      id: memberships.personId,
      name: peopleProfiles.name,
      org: peopleProfiles.org,
      label: memberships.relationLabel,
      role: memberships.roleType,
      anchors: memberships.evidenceJson,
    })
    .from(memberships)
    .innerJoin(peopleProfiles, eq(peopleProfiles.id, memberships.personId))
    .where(eq(memberships.projectId, projectId))
    .orderBy(memberships.personId)
    .all();
  const materials = new Map(
    db
      .select({
        id: sourceMaterials.id,
        title: sourceMaterials.title,
        content: sourceMaterials.content,
      })
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, projectId))
      .all()
      .map((m) => [m.id, m]),
  );
  const people = rows.map(({ id, name, org, label }) => ({
    id,
    name,
    org,
    label,
    ambiguous: rows.some((r) => r.name === name && r.id !== id),
  }));
  const claims = new Map<string, Claim>();
  function entry(person: string, kind: Change["kind"], other: string | null = null) {
    const item: Claim = { person, kind, other, basis: [], history: [] };
    const key = keyOf(item);
    if (!claims.has(key)) claims.set(key, item);
    return claims.get(key) as Claim;
  }
  const seen = new Set<string>();
  const anchorKey = (a: AnchoredEvidenceLocation) =>
    JSON.stringify([a.materialId, a.startOffset, a.endOffset, a.quote]);
  const invalid = new Set<string>();
  function inspect(anchor: AnchoredEvidenceLocation, disputed: boolean) {
    const { materialId, startOffset, endOffset, quote } = anchor;
    const m = materials.get(materialId);
    const key = anchorKey(anchor);
    if (
      !m ||
      !anchor.matched ||
      !quote.trim() ||
      startOffset === null ||
      endOffset === null ||
      startOffset < 0 ||
      endOffset > m.content.length ||
      m.content.slice(startOffset, endOffset) !== quote
    ) {
      invalid.add(key);
      return;
    }
    if (seen.has(key)) return;
    seen.add(key);
    const proof = { anchor: { ...anchor, materialTitle: m.title }, disputed };
    for (const part of quote.split(/[，,。；;！!\n]/)) {
      const clause = part.replace(/\s/g, "");
      if (/是否|可能|待确认|尚未明确|[？?]/.test(clause)) continue;
      const hits = people.filter((p) => p.name && clause.includes(p.name));
      if (hits.some((p) => p.ambiguous || clause.indexOf(p.name) !== clause.lastIndexOf(p.name)))
        continue;
      const value = /不负责|不再|不是|并非|无权|不参与|无需|不向|不由|不审批|不汇报|不协作/.test(
        clause,
      )
        ? "不成立"
        : "成立";
      if (hits.length === 1) {
        const [p] = hits;
        const tail = clause.split(p.name)[1];
        const duties = tail.replace(
          /^(?:是|为|担任|来|将|主要|直接|负责|兼任|同时|主管|管理|不负责|不再|不是|并非|无权|不参与|不由|[:：])+/,
          "",
        );
        for (const kind of roles) {
          const match = patterns[kind].exec(duties);
          if (
            match &&
            (match.index === 0 ||
              /^[^说问提听看]{1,15}[和与、及兼]$/.test(duties.slice(0, match.index)))
          ) {
            entry(p.id, kind).basis.push({
              ...proof,
              value,
              reason: `原话提及「${match[0]}」`,
            });
          }
        }
      }
      if (hits.length !== 2) continue;
      const [a, b] = hits.sort((x, y) => clause.indexOf(x.name) - clause.indexOf(y.name));
      const between = clause.slice(clause.indexOf(a.name) + a.name.length, clause.indexOf(b.name));
      const after = clause.slice(clause.indexOf(b.name) + b.name.length);
      function link(kind: (typeof relations)[number], from: string, to: string, reason: string) {
        const target = kind === "协作" && from > to ? entry(to, kind, from) : entry(from, kind, to);
        target.basis.push({ ...proof, value, reason });
      }
      if (
        (/^(?:直接|不|需|需要)?[向给]$/.test(between) && /^汇报/.test(after)) ||
        /^汇报给$/.test(between)
      )
        link("汇报", a.id, b.id, "汇报人 → 接收人");
      if (
        /^(?:的申请|的方案|的预算|的采购申请)?(?:提交给|报请|报送|交给|送交|需经|由|报|请)$/.test(
          between,
        ) &&
        /^(?:负责)?(?:审批|批准|签批)/.test(after)
      )
        link("审批", a.id, b.id, "提交人 → 审批人");
      if (/^(?:负责|不)?(?:审批|批准|签批)$/.test(between))
        link("审批", b.id, a.id, "提交人 → 审批人");
      if (
        (/^[与和跟、]$/.test(between) && /^(?:共同|一起|不)?(?:协作|协同|配合|合作)/.test(after)) ||
        /^(?:协助|配合)$/.test(between)
      )
        link("协作", a.id, b.id, "双方协作，无上下级方向");
    }
  }
  const facts = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, projectId))
    .orderBy(structuredFacts.id)
    .all();
  for (const disputed of [true, false]) {
    for (const f of facts) {
      if (
        f.supersededByFactId ||
        f.validUntil ||
        f.status === "pending" ||
        (f.status === "disputed") !== disputed
      )
        continue;
      for (const anchor of f.evidenceJson) inspect(anchor, disputed);
    }
  }
  for (const f of facts) {
    if (f.supersededByFactId || f.validUntil || f.status === "pending")
      for (const a of f.evidenceJson) seen.add(anchorKey(a));
  }
  for (const p of rows) {
    for (const anchor of p.anchors) inspect(anchor, false);
    for (const kind of roles) {
      if (kind === "决策" && p.role === "owner_decision" && !patterns[kind].test(p.label)) {
        entry(p.id, kind).basis.push({
          value: "成立",
          reason: "项目角色 · 业主决策人",
          disputed: false,
        });
      }
      if (patterns[kind].test(p.label) && !/待确认|未知|不详|待定|[?？]/.test(p.label))
        entry(p.id, kind).basis.push({
          value: /不负责|不是|不再/.test(p.label) ? "不成立" : "成立",
          reason: `项目关系 · ${p.label}`,
          disputed: false,
        });
    }
  }
  const history = sqlite
    .prepare(
      "SELECT payload, created_at AS at, source FROM decision_chain_reviews WHERE project_id=? ORDER BY id DESC",
    )
    .all(projectId) as { payload: string; at: number; source: string }[];
  for (const { payload, at, source } of history) {
    const { person, other, kind, value, reason } = change.parse(JSON.parse(payload));
    if (people.some((p) => p.id === person) && (!other || people.some((p) => p.id === other)))
      entry(person, kind, other).history.push({ value, reason, at, source });
  }
  const items = [...claims.values()].map((item) => {
    const latest = item.history[0];
    const manual = latest && latest.value !== "恢复推断" ? latest : null;
    const reverse =
      item.other && item.kind !== "协作"
        ? claims.get(keyOf({ ...item, person: item.other, other: item.person }))
        : null;
    const opposite = reverse?.history[0];
    const values = new Set(item.basis.map((b) => b.value));
    const source = hash(item.basis);
    const value = manual?.value ?? (values.size === 1 ? item.basis[0].value : "未知");
    const conflict = manual
      ? manual.source !== source
      : item.basis.some((b) => b.disputed) || values.size > 1;
    const reversed =
      value === "成立" &&
      (opposite && opposite.value !== "恢复推断"
        ? opposite.value === "成立"
        : reverse?.basis.some((b) => b.value === "成立"));
    return {
      ...item,
      source,
      value,
      status: reversed
        ? "方向冲突"
        : conflict
          ? manual
            ? "依据已变"
            : "证据冲突"
          : manual
            ? "人工确认"
            : item.basis.length
              ? "规则推断"
              : "未知",
    };
  });
  return {
    projectId,
    people,
    roles,
    relations,
    items,
    invalid: invalid.size,
    version: hash([projectId, people, items, history.length]),
  };
}
export type DecisionChain = NonNullable<ReturnType<typeof readChain>>;

export const decisionRoutes = new Hono()
  .get("/:projectId/decision-chain", (c) => {
    const chain = sqlite.transaction(readChain)(c.req.param("projectId"));
    return chain ? c.json(chain) : c.json({ error: "项目不存在" }, 404);
  })
  .post("/:projectId/decision-chain", async (c) => {
    const result = change.safeParse(await c.req.json().catch(() => null));
    if (!result.success) return c.json({ error: "请填写角色、关系和修订依据" }, 400);
    const data = result.data;
    const projectId = c.req.param("projectId");
    return sqlite
      .transaction(() => {
        const chain = readChain(projectId);
        if (!chain) return c.json({ error: "项目不存在" }, 404);
        if (data.version !== chain.version)
          return c.json({ error: "项目资料已更新，请刷新后核对" }, 409);
        const ids = new Set(chain.people.map((p) => p.id));
        const edge = relations.some((kind) => kind === data.kind);
        if (
          !ids.has(data.person) ||
          (edge
            ? !data.other || !ids.has(data.other) || data.other === data.person
            : data.other !== null)
        )
          return c.json({ error: "请选择本项目的有效成员" }, 400);
        if (data.kind === "协作" && data.other && data.person > data.other)
          [data.person, data.other] = [data.other, data.person];
        const source = chain.items.find((i) => keyOf(i) === keyOf(data))?.source ?? hash([]);
        sqlite
          .prepare(
            "INSERT INTO decision_chain_reviews(project_id,payload,source,created_at) VALUES (?,?,?,?)",
          )
          .run(projectId, JSON.stringify(data), source, Date.now());
        return c.json(readChain(projectId));
      })
      .immediate();
  });

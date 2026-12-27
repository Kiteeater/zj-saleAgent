import { createHash } from "node:crypto";
import { firstAction } from "@cangting/shared";
import type { AnchoredEvidenceLocation } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { db, sqlite } from "../db/index.js";
import {
  personProjectMemberships as memberships,
  peopleProfiles,
  projects,
  sourceMaterials,
  structuredFacts,
} from "../db/schema.js";
import { sourceLine } from "./message-source.js";
import { listStructuredFactsForProject } from "./publish/queries.js";
import { readRoadmap } from "./sales-actions.js";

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
export const decisionChangeSchema = z.object({
  version: z.string(),
  person: z.string().min(1),
  other: z.string().nullable(),
  kind: z.enum([...roles, ...relations]),
  value: z.enum(["成立", "不成立", "未知", "恢复推断"]),
  reason: z.string().trim().min(1).max(300),
});
type Change = z.infer<typeof decisionChangeSchema>;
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

const SELF_PRONOUN_SOURCE =
  "(?:本人|我(?![方们司同事领导老板主管总监经理财务部门团队公司厂院所处局室组]))";
const SELF_BUDGET_ROLE_FIRST_RE = new RegExp(
  `(预算|经费审批|资金审批)(?:目前|现在|暂|均|都|全|还是|也|仍)?(?:(不由|不归|不是由|并非由|不是|并非|无需|不用|不经)|(?:由|归|归口|交给|交由|报|找|经))?${SELF_PRONOUN_SOURCE}(?:来|亲自|直接|主要|全权)?(?:(不负责|不管|不审批|不批|不签批|无权|不再|不参与)|(?:审批|批准|签批|把关|审核|负责|主管|管理|定|拍板|决定|经手))`,
);
const SELF_BUDGET_SPEAKER_FIRST_RE = new RegExp(
  `${SELF_PRONOUN_SOURCE}(?:来|亲自|直接|主要|全权|同时|兼|也|并|目前|现在)?(?:(不负责|不管|不审批|不批|不签批|不是|并非|无权|不再|不参与)|(?:负责|主管|管理|审批|批准|签批|把关|审核|承担))(?:本项目|该项目|项目|这次|本次|[^，,。；;！!\n]{0,12})?(?:的)?(预算|经费审批|资金审批)`,
);
const SELF_AMBIGUOUS_OR_REPORTED_RE =
  /是否|可能|也许|大概|待确认|尚未明确|不一定|暂定|如果|假如|假设|能否|可否|听说|据说|转述|转发|他说|她说|对方说|领导说|客户说|引用|[？?「」『』“”"]/;
const SELF_NEGATION_RE =
  /不由|不归|不是由|并非由|不是|并非|不负责|不管|不审批|不批|不签批|无权|不再|不参与|无需|不用|不经/;

export function readChain(projectId: string) {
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
    const lineInfo = sourceLine(m.content, anchor);
    let speakerPerson: (typeof people)[number] | null = null;
    if (lineInfo && !SELF_AMBIGUOUS_OR_REPORTED_RE.test(lineInfo.body)) {
      const lineBegin = m.content.lastIndexOf("\n", startOffset - 1) + 1;
      const lineEnd = m.content.indexOf("\n", startOffset);
      const rawLine = m.content.slice(lineBegin, lineEnd < 0 ? undefined : lineEnd);
      const bodyIndex = rawLine.indexOf(lineInfo.body);
      if (bodyIndex >= 0 && startOffset >= lineBegin + bodyIndex) {
        const speakerHits = people.filter((p) => p.name === lineInfo.name);
        if (speakerHits.length === 1 && !speakerHits[0].ambiguous) {
          speakerPerson = speakerHits[0];
        }
      }
    }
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
      if (hits.length === 0 && speakerPerson && !SELF_AMBIGUOUS_OR_REPORTED_RE.test(clause)) {
        const selfMatch =
          SELF_BUDGET_ROLE_FIRST_RE.exec(clause) ?? SELF_BUDGET_SPEAKER_FIRST_RE.exec(clause);
        if (selfMatch) {
          const selfValue = SELF_NEGATION_RE.test(clause) ? "不成立" : "成立";
          const target = entry(speakerPerson.id, "预算");
          const overlapsExisting = target.basis.some(
            (b) =>
              b.value === selfValue &&
              b.anchor?.materialId === anchor.materialId &&
              b.anchor.startOffset !== null &&
              b.anchor.endOffset !== null &&
              Math.max(b.anchor.startOffset, startOffset) < Math.min(b.anchor.endOffset, endOffset),
          );
          if (!overlapsExisting) {
            target.basis.push({
              ...proof,
              value: selfValue,
              reason: `原话自述「${selfMatch[0]}」`,
            });
          }
        }
        continue;
      }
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
    const { person, other, kind, value, reason } = decisionChangeSchema.parse(JSON.parse(payload));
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
  const action = firstAction(readRoadmap(projectId).actions);
  const published = listStructuredFactsForProject(projectId).reverse();
  const nodes = published
    .flatMap((f) =>
      f.anchors.flatMap((anchor) => {
        const q = anchor.quote;
        const mat = materials.get(anchor.materialId);
        const offset = anchor.startOffset;
        if (
          !q.trim() ||
          !mat ||
          !anchor.matched ||
          offset == null ||
          mat.content.slice(offset, offset + q.length) !== q
        )
          return [];
        const source = sourceLine(mat.content, anchor);
        const speaker = rows.filter((p) => p.name === source?.name);
        const member = speaker.length === 1 ? speaker[0] : undefined;
        const line = mat.content.slice(
          mat.content.lastIndexOf("\n", offset - 1) + 1,
          offset + q.length,
        );
        const direct =
          (!speaker.length && /^(客户|业主)(同意|确认|已|：)/.test(line)) ||
          member?.role === "owner_decision" ||
          member?.role === "owner_ops";
        return [...q.matchAll(/[^，,。；;\n]+/g)].flatMap((match) => {
          const clause = match[0];
          const topic = /查坝/.test(clause)
            ? "查坝"
            : /清理/.test(clause)
              ? "清理"
              : /验收/.test(clause)
                ? "验收"
                : /方案/.test(clause)
                  ? "方案"
                  : /范围/.test(clause)
                    ? "范围"
                    : "";
          if (!topic || !/确认|同意|暂停|暂缓|推进|继续|提交|通过|取消|拒绝|验收/.test(clause))
            return [];
          const context =
            line
              .slice(0, line.length - q.length + match.index + clause.length)
              .split(/[。；;\n]/)
              .at(-1) ?? clause;
          const plan = /拟|计划|希望|打算|预计|将于|准备/.test(context);
          const certain =
            direct &&
            f.status === "verified" &&
            !/[\r\n]|如果|能否|是否|没|未|不|可能|转述|听说|请|需确认|待确认|再确认|[？?]/.test(
              context,
            ) &&
            /同意|已提交|已验收|确认|验收通过|暂缓|取消|继续/.test(clause);
          return [
            {
              eventId: `${projectId}:${f.id}:${topic}:${match.index}`,
              revisionId: f.revisionId,
              topic,
              anchor,
              memberId: member?.id,
              at: source?.time ?? (f.validFrom && q.includes(f.validFrom) ? f.validFrom : null),
              status:
                f.validUntil || f.supersededByFactId
                  ? "历史"
                  : f.status === "disputed"
                    ? "冲突待核"
                    : plan
                      ? "计划"
                      : certain
                        ? "已确认"
                        : "待确认",
              paused: /暂停|暂缓|取消|拒绝/.test(clause),
            },
          ];
        });
      }),
    )
    .filter(
      (n, i, a) =>
        a.findIndex(
          (x) =>
            x.anchor.materialId === n.anchor.materialId &&
            x.topic === n.topic &&
            x.anchor.startOffset === n.anchor.startOffset,
        ) === i,
    );
  for (const topic of new Set(nodes.map((n) => n.topic))) {
    const group = nodes.filter(
      (n) => n.topic === topic && (n.status === "已确认" || n.status === "冲突待核"),
    );
    if (group.some((n) => n.status === "冲突待核") || new Set(group.map((n) => n.paused)).size > 1)
      for (const n of group) n.status = "冲突待核";
  }
  const gaps = published
    .filter((f) => f.category === "missing_param" && !f.validUntil && !f.supersededByFactId)
    .map((f) => f.title);
  const target = people.filter(
    (p) =>
      !p.ambiguous &&
      (action?.binding ? p.id === action.binding.memberId : p.name === action?.targetParty),
  );
  const confirmed = items.filter(
    (i) => i.kind === "决策" && i.status === "人工确认" && i.value === "成立",
  );
  const contact =
    target[0] ??
    (confirmed.length === 1 ? people.find((p) => p.id === confirmed[0].person) : undefined);
  const progress = {
    projectId,
    nodes,
    gaps,
    action,
    contact,
    reason: target.length ? "行动对象" : contact ? "人工确认的决策人" : "待核实联系人",
  };
  return {
    progress,
    projectId,
    people,
    roles,
    relations,
    items,
    invalid: invalid.size,
    version: hash([projectId, people, items, history.length, progress]),
  };
}
export type DecisionChain = NonNullable<ReturnType<typeof readChain>>;

export function getDecisionChain(projectId: string) {
  return sqlite.transaction(readChain)(projectId);
}

export function reviewDecisionChain(projectId: string, data: Change) {
  return sqlite
    .transaction(() => {
      const chain = readChain(projectId);
      if (!chain) return { error: "项目不存在", status: 404 } as const;
      if (data.version !== chain.version)
        return { error: "项目资料已更新，请刷新后核对", status: 409 } as const;
      const ids = new Set(chain.people.map((p) => p.id));
      const edge = relations.some((kind) => kind === data.kind);
      if (
        !ids.has(data.person) ||
        (edge
          ? !data.other || !ids.has(data.other) || data.other === data.person
          : data.other !== null)
      )
        return { error: "请选择本项目的有效成员", status: 400 } as const;
      if (data.kind === "协作" && data.other && data.person > data.other)
        [data.person, data.other] = [data.other, data.person];
      const source = chain.items.find((i) => keyOf(i) === keyOf(data))?.source ?? hash([]);
      sqlite
        .prepare(
          "INSERT INTO decision_chain_reviews(project_id,payload,source,created_at) VALUES (?,?,?,?)",
        )
        .run(projectId, JSON.stringify(data), source, Date.now());
      return { chain: readChain(projectId) } as const;
    })
    .immediate();
}

import { createHash } from "node:crypto";
import { type IsolatedDraftItem, firstAction } from "@cangting/shared";
import type { AnchoredEvidenceLocation } from "@cangting/shared";
import { sqlite } from "../db/index.js";
import { listStructuredFactsForProject } from "./publish/queries.js";
import { readRoadmap } from "./sales-actions.js";
const hash = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
export function delivery(
  projectId: string,
  person: {
    id: string;
    name: string;
    role: string;
    label: string;
    membership: string;
    revision: string;
  },
  names: string[],
  verify: (a: AnchoredEvidenceLocation) => unknown,
) {
  const actions = readRoadmap(projectId).actions.filter(
    (a) =>
      !a.completed &&
      a.follow?.phase !== "终止" &&
      (a.binding
        ? a.binding.memberId === person.id
        : names.includes(a.targetParty) || names.includes(a.follow?.person ?? "")),
  );
  const next = firstAction(actions);
  const facts = listStructuredFactsForProject(projectId).filter(
    (f) => !f.validUntil && !f.supersededByFactId && f.anchors.length && f.anchors.every(verify),
  );
  const gaps = facts.filter((f) => f.category === "missing_param").map((f) => f.title);
  const basis = facts
    .filter((f) => f.status === "verified" && f.category !== "missing_param")
    .flatMap((f) => f.anchors)
    .filter(
      (a, i, arr) =>
        arr.findIndex((x) => x.materialId === a.materialId && x.startOffset === a.startOffset) ===
        i,
    );

  const site = person.role === "owner_ops";
  const owner = person.role === "owner_decision";
  const rd = person.role === "internal" && /研发|技术评估/.test(person.label);
  const channel = person.role === "channel_partner";
  const forbidden = ["不披露内部报价和其他项目", "不索要整套涉密资料", "不保证清理效果"];
  const empty = {
    actions,
    gaps,
    forbidden,
    basis: [] as AnchoredEvidenceLocation[],
    goal: "先核实身份和沟通范围",
    draft: null,
    recommendedDraftId: null,
    versions: [] as { id: number; content: string }[],
  };
  if (!names.includes(person.name) || !(owner || site || rd || channel)) return empty;
  const pattern = owner
    ? /查坝|接缝|工作范围|检查范围|清理范围/
    : channel
      ? /维修|框架|清单|缺页/
      : /水深|点位|旧绳|缠绕|工况/;
  const sources = basis.filter((a) => pattern.test(a.quote));
  if (!sources.length && !pattern.test(next?.title ?? "") && !gaps.some((g) => pattern.test(g)))
    return { ...empty, goal: "缺少对应材料，先核实本次沟通目标" };
  const text = sources.map((a) => a.quote).join("\n");
  const depth = [
    ...new Set(
      sources.flatMap(
        (a) =>
          a.quote.match(
            /[\u4e00-\u9fa5]{0,6}(?:口|段|点|区)水深\s*\d+(?:\.\d+)?\s*[–—至~-]\s*\d+(?:\.\d+)?\s*米/g,
          ) ?? [],
      ),
    ),
  ];
  const measured =
    depth.length === 1 && !/未测|可能|估计|待确认|是否|假设/.test(text)
      ? `请核实记录的${depth[0]}。`
      : "请确认各点水深。";
  const risk =
    /旧绳/.test(text) && !/没有旧绳|无旧绳/.test(text)
      ? "请评估旧绳缠绕风险，绳材质待核实。"
      : "请判断是否有缠绕风险。";
  const title = owner ? "范围确认微信" : channel ? "清单追询" : site ? "点位核对单" : "研发评估单";
  const ask = owner
    ? /查坝/.test(text)
      ? /查坝独立推进/.test(text) && !/查坝.{0,4}(暂停|取消|暂缓|未确认)/.test(text)
        ? "查坝单独推进的范围方便再核对一下吗？请核对检查范围和重点点位，哪些接缝需要优先检查？"
        : "本次查坝可以单独推进吗？请确认检查范围和需重点核实的点位。"
      : "请确认本次工作范围和待核实的点位。"
    : channel
      ? `请核对${/维修框架/.test(text) ? "维修框架" : ""}清单是否缺页，方便今天回复缺页页码或预计补齐时间吗？`
      : site
        ? `${measured}请逐点补充位置、水流、能见度和障碍物情况，不确定的请标注待测。`
        : `${measured}${risk}请列出可执行范围、限制条件和还需实测的参数，结论待评估。`;
  const content = `${person.name}，您好！${ask}`;
  const version = hash([
    projectId,
    person.id,
    person.membership,
    person.role,
    person.label,
    actions,
    facts.filter(
      (f) =>
        f.category === "redline_rule" ||
        pattern.test(f.title) ||
        f.anchors.some((a) => pattern.test(a.quote)),
    ),
    content,
  ]);
  const versions = sqlite
    .prepare(
      "SELECT id,content,version FROM contact_edits WHERE project_id=? AND member=? AND role=? ORDER BY id DESC",
    )
    .all(projectId, person.membership, person.role) as {
    id: number;
    content: string;
    version: string;
  }[];
  const saved = versions[0];
  const id = `prep:${encodeURIComponent(person.id)}:${version}:${saved?.id ?? 0}`;
  const draft: IsolatedDraftItem = {
    id,
    memberId: person.id,
    audienceType: rd ? "internal_rd" : channel ? "channel_partner" : "owner",
    recipient: person.name,
    channel: rd || site ? "document" : "wechat",
    title,
    purpose: title,
    content: saved?.version === version ? saved.content : content,
    dependencies: [version],
    dependencyVersion: version,
    editVersion: String(saved?.id ?? 0),
    policyCheck: { checkedRules: [], passed: false, autoRevised: false, violationsFound: [] },
  };
  return {
    actions,
    gaps,
    basis: sources,
    goal: next?.title ?? title,
    forbidden,
    recommendedDraftId: id,
    draft,
    versions,
  };
}

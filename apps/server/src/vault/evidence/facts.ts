import type {
  AnchoredEvidenceLocation,
  DeterministicFactItem,
  EvidenceQuote,
  KnowledgeVault,
} from "@cangting/shared";
import type { MaterialRow } from "../../db/schema.js";
import { locateQuoteInMaterial } from "./locate.js";

function anchorEvidenceList(
  evidence: EvidenceQuote[],
  materialMap: Map<string, MaterialRow>,
): AnchoredEvidenceLocation[] {
  return evidence.map((ev) => {
    const mat = materialMap.get(ev.materialId);
    const loc = mat
      ? locateQuoteInMaterial(mat.content, ev.quote)
      : { matched: false, startOffset: null, endOffset: null, lineStart: null };
    return {
      ...ev,
      ...loc,
    };
  });
}

function extractRelatedPeopleFromText(text: string): string[] {
  const names = new Set<string>();
  if (/(邱主任|老邱|我邱|发言人A)/.test(text)) names.add("邱主任");
  if (/(吕师傅|老吕|发言人C)/.test(text)) names.add("吕师傅");
  if (/(贺旭|贺工|贺总|老贺|发言人D)/.test(text)) names.add("贺旭");
  if (/(林可|小林|林工|发言人B)/.test(text)) names.add("林可");
  if (text.includes("小方")) names.add("小方");
  if (text.includes("袁工")) names.add("袁工");
  if (/(许嘉禾|许工)/.test(text)) names.add("许嘉禾");
  if (text.includes("周老师")) names.add("周老师");
  if (/(小唐|唐同学)/.test(text)) names.add("小唐");
  return [...names];
}

export function buildDeterministicFactsWithAnchors(
  vault: KnowledgeVault,
  materials: MaterialRow[],
): DeterministicFactItem[] {
  const materialMap = new Map(materials.map((m) => [m.id, m]));
  const facts: DeterministicFactItem[] = [];

  for (const c of vault.truthReconciliation.conflicts) {
    const combined = `${c.field} ${c.oldValue} ${c.newValue} ${c.explanation} ${c.evidence.map((e) => e.speaker ?? "").join(" ")}`;
    facts.push({
      id: `fact-conflict-${c.id}`,
      category: "conflict_ruling",
      title: `新旧冲突｜${c.field}`,
      statement: `原先说「${c.oldValue}」，最新核实为「${c.newValue}」`,
      severity: c.severity === "low" ? "normal" : c.severity,
      relatedPeople: extractRelatedPeopleFromText(combined),
      anchors: anchorEvidenceList(c.evidence, materialMap),
    });
  }

  for (const n of vault.truthReconciliation.crossProjectNoise) {
    const combined = `${n.title} ${n.relatedProject} ${n.actionNote} ${n.evidence.map((e) => e.speaker ?? "").join(" ")}`;
    facts.push({
      id: `fact-noise-${n.id}`,
      category: "conflict_ruling",
      title: `其他项目｜${n.title}`,
      statement: `属于 ${n.relatedProject}。${n.actionNote}`,
      severity: "high",
      relatedPeople: extractRelatedPeopleFromText(combined),
      anchors: anchorEvidenceList(n.evidence, materialMap),
    });
  }

  for (const r of vault.stakeholderProtocol.communicationRedlines) {
    const combined = `${r.rule} ${r.reason} ${r.evidence.map((e) => e.speaker ?? "").join(" ")}`;
    facts.push({
      id: `fact-redline-${r.id}`,
      category: "redline_rule",
      title: `沟通红线｜${r.targetAudience === "owner" ? "业主" : r.targetAudience === "channel_partner" ? "代理" : "全局"}`,
      statement: r.rule,
      severity: r.severity,
      relatedPeople: extractRelatedPeopleFromText(combined),
      anchors: anchorEvidenceList(r.evidence, materialMap),
    });
  }

  for (const cap of vault.techBoundary.capabilityItems) {
    const combined = `${cap.customerPhrase} ${cap.plainTranslation} ${cap.explanation} ${cap.evidence.map((e) => e.speaker ?? "").join(" ")}`;
    facts.push({
      id: `fact-cap-${cap.id}`,
      category: "capability_boundary",
      title: `能力边界｜${cap.ownerDept}`,
      statement: `${cap.customerPhrase} → ${cap.plainTranslation}`,
      severity:
        cap.boundaryStatus === "rd_evaluation" || cap.boundaryStatus === "out_of_scope"
          ? "high"
          : cap.boundaryStatus === "engineering_schedule"
            ? "medium"
            : "normal",
      relatedPeople: extractRelatedPeopleFromText(combined),
      anchors: anchorEvidenceList(cap.evidence, materialMap),
    });
  }

  for (let i = 0; i < vault.techBoundary.asrCorrections.length; i++) {
    const asr = vault.techBoundary.asrCorrections[i];
    if (!asr) continue;
    const combined = `${asr.wrongTerm} ${asr.correctTerm} ${asr.context} ${asr.evidence.map((e) => e.speaker ?? "").join(" ")}`;
    facts.push({
      id: `fact-asr-${i + 1}`,
      category: "asr_correction",
      title: `错字纠正｜${asr.wrongTerm} → ${asr.correctTerm}`,
      statement: asr.context,
      severity: "medium",
      relatedPeople: extractRelatedPeopleFromText(combined),
      anchors: anchorEvidenceList(asr.evidence, materialMap),
    });
  }

  for (const a of vault.actionRoadmap.actions) {
    const combined = `${a.title} ${a.owner} ${a.targetParty} ${a.details}`;
    facts.push({
      id: a.id.startsWith("fact-") ? a.id : `fact-action-${a.id}`,
      category: "confirmed_action",
      title: `${a.completed ? "已完成" : a.confirmed ? "已确认" : "待确认"}｜${a.deadline}`,
      statement: `${a.title}（对接：${a.targetParty}）`,
      severity: a.urgency === "urgent" ? "high" : a.urgency === "high" ? "medium" : "normal",
      relatedPeople: extractRelatedPeopleFromText(combined),
      anchors: anchorEvidenceList(a.evidence, materialMap),
    });
  }

  return facts;
}

import type { ChatCitationItem, KnowledgeVault } from "@cangting/shared";
import type { MaterialRow, ProjectRow } from "../../db/schema.js";
import { locateQuoteInMaterial, searchVault } from "../../vault/vault-manager.js";

export function extractQueryTerms(question: string): string[] {
  const stopWords = new Set([
    "什么",
    "怎么",
    "哪些",
    "哪个",
    "可以",
    "不能",
    "这个",
    "项目",
    "当前",
    "一下",
    "帮我",
    "请",
    "一下",
    "有关",
    "关于",
    "这篇",
    "文档",
    "核心",
    "要点",
    "需要",
    "有没有",
    "是不是",
    "我们",
    "你们",
    "他们",
    "现在",
    "这里",
    "那里",
    "然后",
    "以及",
    "但是",
    "因为",
    "所以",
    "如何",
  ]);
  const raw = question
    .replace(/[？?！!。，,、：:；;“”"'（）()[\]【】]/g, " ")
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !stopWords.has(t));
  const extraTokens: string[] = [];
  for (const m of question.matchAll(
    /(\d+\s*万|\d+\s*米|CT-\d+|S2|ROS\s*2|OSD|SDK|拦污栅|栏屋山|接缝|水深|望桐桥?|邱主任|吕师傅|贺旭|贺工|小方|周老师|徐家合|元旦|周[一二三四五])/gi,
  )) {
    if (m[0]) extraTokens.push(m[0].replace(/\s+/g, ""));
  }
  return Array.from(new Set([...extraTokens, ...raw])).slice(0, 8);
}

function collectCitationsFromEvidence(
  materials: MaterialRow[],
  items: Array<{
    materialId: string;
    materialTitle?: string;
    quote: string;
    speaker?: string;
    timestamp?: string;
  }>,
  limit = 4,
): ChatCitationItem[] {
  const matMap = new Map(materials.map((m) => [m.id, m]));
  const seen = new Set<string>();
  const out: ChatCitationItem[] = [];
  for (const item of items) {
    if (out.length >= limit) break;
    const mat = matMap.get(item.materialId);
    if (!mat) continue;
    const cleanQuote = item.quote.trim();
    if (!cleanQuote) continue;
    const key = `${mat.id}:${cleanQuote.slice(0, 40)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const loc = locateQuoteInMaterial(mat.content, cleanQuote);
    out.push({
      materialId: mat.id,
      materialTitle: item.materialTitle || mat.title,
      quote: cleanQuote,
      speaker: item.speaker,
      timestamp: item.timestamp,
      startOffset: loc.startOffset,
      endOffset: loc.endOffset,
      lineStart: loc.lineStart,
    });
  }
  return out;
}

export function collectCitationsByKeywords(
  projectId: string,
  materials: MaterialRow[],
  query: string,
  limit = 4,
): ChatCitationItem[] {
  const matMap = new Map(materials.map((m) => [m.id, m]));
  const hits = searchVault({ query, projectId, category: "materials" });
  const items: Array<{ materialId: string; materialTitle: string; quote: string }> = [];
  for (const hit of hits) {
    if (items.length >= limit) break;
    const mat = matMap.get(hit.pathOrMaterialId);
    if (!mat) continue;
    const lines = mat.content.split(/\r?\n/);
    const lineText = (lines[(hit.lineStart || 1) - 1] ?? hit.snippet).trim();
    if (!lineText) continue;
    items.push({
      materialId: mat.id,
      materialTitle: mat.title,
      quote: lineText.slice(0, 120),
    });
  }
  return collectCitationsFromEvidence(materials, items, limit);
}

export function buildLocalVaultAdvisorAnswer(params: {
  project: ProjectRow;
  materials: MaterialRow[];
  currentVault: KnowledgeVault | null;
  question: string;
  contextDocTitle?: string;
  contextDocExcerpt?: string;
}): { answer: string; citations: ChatCitationItem[] } {
  const { project, materials, currentVault, question, contextDocTitle, contextDocExcerpt } = params;
  const q = question.trim();
  const qLower = q.toLowerCase();
  const lines: string[] = [];
  const evCandidates: Array<{
    materialId: string;
    materialTitle?: string;
    quote: string;
    speaker?: string;
    timestamp?: string;
  }> = [];

  if (!currentVault && materials.length === 0) {
    return {
      answer: `「${project.name}」目前还没有导入沟通记录。请到左侧「Agent · 信息录入」粘贴微信聊天、拜访随手记或拖入文件，归档后再问我。`,
      citations: [],
    };
  }

  const wantsDocSummary =
    /(这篇|当前文档|提炼|核心要点|总结)/.test(q) && Boolean(contextDocExcerpt);
  const wantsRedline = /(红线|禁提|不能说|雷区|保密|避开|风险|串台|合规)/.test(q);
  const wantsAction = /(待办|最急|下一步|先做|推进|截止|周五|周三|周四|排期|节点|进度)/.test(q);
  const wantsBudget = /(预算|报价|价格|多少钱|16\s*万|十六万|48\s*万|框架|结算)/.test(q);
  const wantsBoundary =
    /(S2|汐眼|能力|边界|标配|选配|研发|工程|机械爪|清理|接口|时间戳|ROS|声呐)/.test(q);
  const wantsConflict = /(冲突|变化|纠偏|错词|拦污栅|栏屋山|水草|到底是什么)/.test(q);
  const wantsMissing = /(缺|待补|没问|水深|参数|阻塞)/.test(q);

  if (wantsDocSummary && contextDocTitle && contextDocExcerpt) {
    const bulletLines = contextDocExcerpt
      .split(/\r?\n/)
      .map((l) => l.replace(/^#+\s*/, "").trim())
      .filter((l) => l.length >= 6 && !l.startsWith("---") && !l.startsWith("| ---"))
      .slice(0, 6);
    lines.push(`**当前文档「${contextDocTitle}」要点**：`);
    for (const b of bulletLines) {
      lines.push(`- ${b.slice(0, 140)}`);
    }
  }

  if (currentVault) {
    if (wantsRedline) {
      const redlines = currentVault.stakeholderProtocol.communicationRedlines;
      if (redlines.length > 0) {
        lines.push("**沟通红线与不能说的话**：");
        for (const r of redlines.slice(0, 5)) {
          const forbid =
            r.mustNotMention.length > 0 ? `（禁提：${r.mustNotMention.join("、")}）` : "";
          lines.push(`- ${r.rule}${forbid}`);
          if (r.evidence[0]) evCandidates.push(r.evidence[0]);
        }
      }
    }

    if (wantsAction) {
      const pending = currentVault.actionRoadmap.actions.filter((a) => !a.completed);
      if (pending.length > 0) {
        lines.push(`**当前待办（${pending.length} 项未完成）**：`);
        for (const a of pending.slice(0, 5)) {
          lines.push(`- **${a.deadline}**：${a.title}（${a.owner} → ${a.targetParty}）`);
          if (a.evidence[0]) evCandidates.push(a.evidence[0]);
        }
      } else {
        lines.push("**当前待办**：所有已登记待办均已完成。");
      }
    }

    if (wantsBudget) {
      lines.push(`**预算与结算口径**：${currentVault.truthReconciliation.budgetStatus}`);
      const budgetConf = currentVault.truthReconciliation.conflicts.find((c) =>
        /(预算|金额|万|框架|结算)/.test(c.field),
      );
      if (budgetConf?.evidence[0]) evCandidates.push(budgetConf.evidence[0]);
    }

    if (wantsConflict) {
      const confs = currentVault.truthReconciliation.conflicts;
      if (confs.length > 0) {
        lines.push("**重点变化与冲突裁决**：");
        for (const c of confs.slice(0, 4)) {
          lines.push(`- **${c.field}**：${c.newValue}（原说法：${c.oldValue}）`);
          if (c.evidence[0]) evCandidates.push(c.evidence[0]);
        }
      }
      for (const asr of currentVault.techBoundary.asrCorrections.slice(0, 3)) {
        lines.push(`- **错词纠正**：${asr.wrongTerm} → ${asr.correctTerm}（${asr.context}）`);
        if (asr.evidence[0]) evCandidates.push(asr.evidence[0]);
      }
    }

    if (wantsBoundary) {
      const caps = currentVault.techBoundary.capabilityItems;
      const statusMap: Record<string, string> = {
        standard_s2: "S2 标配",
        engineering_schedule: "工程排期",
        rd_evaluation: "研发评估",
        out_of_scope: "超范围",
      };
      if (caps.length > 0) {
        lines.push("**汐眼 S2 在本项目的能力边界**：");
        for (const cap of caps) {
          lines.push(
            `- **${statusMap[cap.boundaryStatus] ?? cap.boundaryStatus}**：${cap.customerPhrase} — ${cap.ownerDept}`,
          );
          if (cap.evidence[0]) evCandidates.push(cap.evidence[0]);
        }
      }
    }

    if (wantsMissing) {
      const mps = currentVault.techBoundary.missingParameters;
      if (mps.length > 0) {
        lines.push("**目前还缺的现场信息**：");
        for (const mp of mps) {
          lines.push(`- **${mp.paramName}**：问 ${mp.askWhom}（影响：${mp.blockingStep}）`);
          if (mp.evidence[0]) evCandidates.push(mp.evidence[0]);
        }
      } else {
        lines.push("**待补参数**：当前没有阻塞推进的缺失参数。");
      }
    }
  }

  // Fallback keyword search across project vault & materials
  const terms = extractQueryTerms(q);
  if (lines.length === 0 || (terms.length > 0 && !wantsDocSummary)) {
    const searchQuery = terms.join(" ") || q;
    const hits = searchVault({ query: searchQuery, projectId: project.id, category: "all" }).slice(
      0,
      4,
    );
    if (hits.length > 0 && lines.length === 0) {
      lines.push(`**在项目知识库中找到 ${hits.length} 条相关内容**：`);
      for (const h of hits) {
        lines.push(`- **${h.title}**：${h.snippet.replace(/\s+/g, " ").slice(0, 140)}`);
      }
    }
    if (hits.length > 0) {
      const matHits = hits.filter((h) => h.kind === "material");
      for (const mh of matHits) {
        const mat = materials.find((m) => m.id === mh.pathOrMaterialId);
        if (mat) {
          const lineText = (
            mat.content.split(/\r?\n/)[(mh.lineStart || 1) - 1] ?? mh.snippet
          ).trim();
          if (lineText) {
            evCandidates.push({
              materialId: mat.id,
              materialTitle: mat.title,
              quote: lineText.slice(0, 120),
            });
          }
        }
      }
    }
  }

  // Ultimate fallback: concise project snapshot
  if (lines.length === 0 && currentVault) {
    lines.push(`**${project.name}（${project.code}）当前情况**：`);
    lines.push(`- **阶段**：${currentVault.truthReconciliation.projectStage}`);
    lines.push(`- **预算**：${currentVault.truthReconciliation.budgetStatus}`);
    const topAction = currentVault.actionRoadmap.actions.find((a) => !a.completed);
    if (topAction) {
      lines.push(`- **最急待办**：${topAction.deadline} · ${topAction.title}`);
      if (topAction.evidence[0]) evCandidates.push(topAction.evidence[0]);
    }
    const redline = currentVault.stakeholderProtocol.communicationRedlines[0];
    if (redline) {
      lines.push(`- **重点红线**：${redline.rule}`);
    }
  }

  if (lines.length === 0) {
    const matchedMat = materials.find((m) => m.content.toLowerCase().includes(qLower.slice(0, 4)));
    if (matchedMat) {
      lines.push(`**相关材料「${matchedMat.title}」**：${matchedMat.content.slice(0, 180)}…`);
    } else {
      lines.push(
        `没在当前项目资料里直接搜到「${q.slice(0, 30)}」。你可以换个关键词（如预算、红线、待办、拦污栅、S2 边界），或配置模型 API Key 后做自由问答。`,
      );
    }
  }

  let citations = collectCitationsFromEvidence(materials, evCandidates, 4);
  if (citations.length === 0) {
    citations = collectCitationsByKeywords(project.id, materials, terms.join(" ") || q, 3);
  }

  return { answer: lines.join("\n"), citations };
}

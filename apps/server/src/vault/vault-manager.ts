import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AnchoredEvidenceLocation,
  ChatNoteChange,
  ChatPersonAlertChange,
  DeterministicFactItem,
  EvidenceQuote,
  IsolatedDraftItem,
  KnowledgeVault,
  PeopleGraphEdge,
  PeopleGraphProjectNode,
  PersonProfile,
  PersonProjectLink,
  PersonRoleType,
  VaultFolderCategory,
  VaultNoteDetail,
  VaultNoteMeta,
  VaultRevisionItem,
  VaultRevisionSource,
  VaultSearchHit,
} from "@cangting/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { CANGTING_HANDBOOK, verifyDraftsAgainstPolicy } from "../agent/cangting-skill.js";
import { computeVaultDiff } from "../agent/diff-engine.js";
import { db, getVaultDir, sqlite } from "../db/index.js";
import {
  type AgentRunRow,
  type MaterialRow,
  type PersonProfileRow,
  type ProjectRow,
  type VaultNoteRow,
  type VaultRevisionRow,
  agentRuns,
  peopleProfiles,
  personProjectMemberships,
  projects,
  sourceMaterials,
  structuredFacts,
  vaultNotes,
  vaultPathAliases,
  vaultRevisions,
} from "../db/schema.js";
import { persistVaultCards } from "../db/seed.js";
import { indexProjectDerivedData, queryScopedVaultIndex } from "./derived-index.js";
import { invalidateDrafts, reviewDraft } from "./draft-review.js";
import { inferMaterialMetadata } from "./file-parser.js";
import { attentionEnabled } from "./impact-planner.js";
import {
  assertNoSymlinkEscape,
  assertSafeVaultRelativePath,
  inferModuleKeyFromPath,
  isReservedInternalVaultPath,
  readVerifiedPublishedNoteContent,
  reviseBlock,
  sha256Hex,
  stableNoteIdForPath,
} from "./publish-service.js";
import { readRoadmap } from "./sales-actions.js";

const MANUAL_ANNOTATION_MARKER = "## 手动补充批注";

export interface StructuredVaultPatch {
  updateDraft?: {
    credential?: string;
    recheck?: boolean;
    draftIdOrRecipient: string;
    newContent: string;
    newTitle?: string;
  };
  resolveMissingParam?:
    | string
    | {
        id?: string;
        paramName: string;
        confirmedValue?: string;
      };
  upsertMissingParam?: {
    id?: string;
    paramName: string;
    whyCritical: string;
    askWhom: string;
    blockingStep: string;
  };
  updateProjectStage?: string;
  updateBudgetStatus?: string;
  updatePerson?: {
    nameOrSlug: string;
    stance?: string;
    addConcern?: string;
    addRedline?: string;
  };
}

export interface ApplyVaultPatchParams {
  projectId: string;
  notePath: string;
  operation?: "replace_text" | "append_section" | "overwrite_full";
  oldText?: string;
  newText?: string;
  heading?: string;
  structuredPatch?: StructuredVaultPatch;
  source: "agent_patch" | "user_edit";
  reason: string;
}

export interface ApplyVaultPatchResult {
  ok: boolean;
  policyBlocked: boolean;
  violations: string[];
  error?: string;
  note?: VaultNoteDetail;
  revision?: VaultRevisionItem;
  affectedPeople: ChatPersonAlertChange[];
  resolvedParam?: {
    paramName: string;
    whyCritical: string;
    askWhom: string;
    blockingStep: string;
    confirmedValue?: string;
  };
}

export function normalizeVaultPath(relPath: string): string {
  const normalized = assertSafeVaultRelativePath(relPath);
  return normalized.endsWith(".md") ? normalized : `${normalized}.md`;
}

export function resolveDiskVaultPath(relPath: string): string {
  const normalized = normalizeVaultPath(relPath);
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, normalized);
  assertNoSymlinkEscape(vaultRoot, fullPath);
  return fullPath;
}

export function extractWikilinks(markdown: string): string[] {
  const links = new Set<string>();
  const regex = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  for (const match of markdown.matchAll(regex)) {
    const target = match[1]?.trim();
    if (target) {
      links.add(target);
    }
  }
  return [...links];
}

export function resolveCanonicalPersonIdentity(rawName: string): {
  id: string;
  slug: string;
  name: string;
  aliases: string[];
} {
  const base = rawName.replace(/[（(][^）)]*[）)]/g, "").trim();
  if (/^(邱|邱主任|老邱|我邱)$/.test(base) || base.includes("邱主任")) {
    return {
      id: "person-qiu-zhuren",
      slug: "qiu-zhuren",
      name: "邱主任",
      aliases: ["邱主任", "老邱", "我邱", "发言人A"],
    };
  }
  if (/^(吕|吕师傅|老吕)$/.test(base) || base.includes("吕师傅") || base.includes("老吕")) {
    return {
      id: "person-lv-shifu",
      slug: "lv-shifu",
      name: "吕师傅",
      aliases: ["吕师傅", "老吕", "发言人C"],
    };
  }
  if (/^(贺|贺旭|贺工|贺总|老贺)$/.test(base) || base.includes("贺旭") || base.includes("贺工")) {
    return {
      id: "person-he-xu",
      slug: "he-xu",
      name: "贺旭",
      aliases: ["贺旭", "贺工", "贺总", "老贺", "发言人D"],
    };
  }
  if (/^(林可|小林|林工)$/.test(base) || base.includes("林可")) {
    return {
      id: "person-lin-ke",
      slug: "lin-ke",
      name: "林可",
      aliases: ["林可", "小林", "林工", "发言人B"],
    };
  }
  if (base.includes("小方")) {
    return {
      id: "person-xiao-fang",
      slug: "xiao-fang",
      name: "小方",
      aliases: ["小方"],
    };
  }
  if (base.includes("袁工")) {
    return {
      id: "person-yuan-gong",
      slug: "yuan-gong",
      name: "袁工",
      aliases: ["袁工"],
    };
  }
  if (base.includes("许嘉禾") || base.includes("许工")) {
    return {
      id: "person-xu-jiahe",
      slug: "xu-jiahe",
      name: "许嘉禾",
      aliases: ["许嘉禾", "许工"],
    };
  }
  if (base.includes("周老师")) {
    return {
      id: "person-zhou-laoshi",
      slug: "zhou-laoshi",
      name: "周老师",
      aliases: ["周老师"],
    };
  }
  if (base.includes("小唐") || base.includes("唐同学")) {
    return {
      id: "person-xiao-tang",
      slug: "xiao-tang",
      name: "小唐",
      aliases: ["小唐", "唐同学"],
    };
  }

  const ascii = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const slug =
    ascii.length >= 2
      ? ascii
      : `p-${crypto.createHash("sha1").update(base).digest("hex").slice(0, 8)}`;
  return {
    id: `person-${slug}`,
    slug,
    name: base || rawName.trim(),
    aliases: [rawName.trim()],
  };
}

export function getProjectVaultFolder(project: { id: string; code: string }): string {
  if (project.id === "scene-c-yanhu") {
    return `projects/${project.code}-yanhu`;
  }
  const safeId = project.id.replace(/[^a-zA-Z0-9_-]/g, "");
  return `projects/${project.code}-${safeId}`;
}

function projectVaultFolder(project: ProjectRow): string {
  return getProjectVaultFolder(project);
}

function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === "\n") line++;
  }
  return line;
}

function findNormalizedSpan(
  content: string,
  needle: string,
): { startOffset: number; endOffset: number } | null {
  const isKeep = (ch: string) => /[\u4e00-\u9fa5A-Za-z0-9]/.test(ch);
  let normContent = "";
  const origIndexMap: number[] = [];
  for (let i = 0; i < content.length; i++) {
    const ch = content[i] ?? "";
    if (isKeep(ch)) {
      normContent += ch.toLowerCase();
      origIndexMap.push(i);
    }
  }

  let normNeedle = "";
  for (let i = 0; i < needle.length; i++) {
    const ch = needle[i] ?? "";
    if (isKeep(ch)) {
      normNeedle += ch.toLowerCase();
    }
  }
  if (normNeedle.length < 2) return null;

  const idx = normContent.indexOf(normNeedle);
  if (idx === -1) return null;
  const startOffset = origIndexMap[idx] ?? 0;
  const endOrig = origIndexMap[idx + normNeedle.length - 1] ?? startOffset;
  return { startOffset, endOffset: endOrig + 1 };
}

export function locateQuoteInMaterial(
  content: string,
  quote: string,
): {
  matched: boolean;
  startOffset: number | null;
  endOffset: number | null;
  lineStart: number | null;
} {
  const trimmed = quote.trim();
  if (!trimmed || !content) {
    return { matched: false, startOffset: null, endOffset: null, lineStart: null };
  }

  // 1. Exact substring match
  const exactIdx = content.indexOf(trimmed);
  if (exactIdx !== -1) {
    return {
      matched: true,
      startOffset: exactIdx,
      endOffset: exactIdx + trimmed.length,
      lineStart: lineNumberAtOffset(content, exactIdx),
    };
  }

  // 2. Ellipsis or cross-turn dash-separated multi-segment match
  const hasMultiSegmentSep = /(?:……|\.{3,}|…+|——+|—+)/.test(trimmed);
  if (hasMultiSegmentSep) {
    const segments = trimmed
      .split(/(?:……|\.{3,}|…+|——+|—+)/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2);

    if (segments.length > 0) {
      let cursor = 0;
      const orderedHits: Array<{ start: number; end: number }> = [];
      let allInOrder = true;
      for (const seg of segments) {
        const found = content.indexOf(seg, cursor);
        if (found !== -1) {
          orderedHits.push({ start: found, end: found + seg.length });
          cursor = found + seg.length;
        } else {
          const normHit = findNormalizedSpan(content.slice(cursor), seg);
          if (normHit) {
            orderedHits.push({
              start: cursor + normHit.startOffset,
              end: cursor + normHit.endOffset,
            });
            cursor = cursor + normHit.endOffset;
          } else {
            allInOrder = false;
            break;
          }
        }
      }

      if (allInOrder && orderedHits.length >= 2) {
        const first = orderedHits[0];
        const last = orderedHits[orderedHits.length - 1];
        if (first && last && last.end - first.start <= 800) {
          return {
            matched: true,
            startOffset: first.start,
            endOffset: last.end,
            lineStart: lineNumberAtOffset(content, first.start),
          };
        }
      }

      // Fallback: pick the longest segment matching anywhere in the material
      const anyHits: Array<{ start: number; end: number; len: number }> = [];
      for (const seg of segments) {
        const idx = content.indexOf(seg);
        if (idx !== -1) {
          anyHits.push({ start: idx, end: idx + seg.length, len: seg.length });
        } else {
          const normHit = findNormalizedSpan(content, seg);
          if (normHit) {
            anyHits.push({
              start: normHit.startOffset,
              end: normHit.endOffset,
              len: normHit.endOffset - normHit.startOffset,
            });
          }
        }
      }
      if (anyHits.length > 0) {
        anyHits.sort((a, b) => b.len - a.len);
        const best = anyHits[0];
        if (best) {
          return {
            matched: true,
            startOffset: best.start,
            endOffset: best.end,
            lineStart: lineNumberAtOffset(content, best.start),
          };
        }
      }
    }
  }

  // 3. Normalized punctuation/whitespace-stripped fallback
  const normSpan = findNormalizedSpan(content, trimmed);
  if (normSpan) {
    return {
      matched: true,
      startOffset: normSpan.startOffset,
      endOffset: normSpan.endOffset,
      lineStart: lineNumberAtOffset(content, normSpan.startOffset),
    };
  }

  // 4. Multi-line/merged-chat sentence fallback (e.g. consecutive WeChat lines joined with "。")
  const sentences = trimmed
    .split(/[。？！?!\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
  if (sentences.length >= 2) {
    const hits: Array<{ start: number; end: number; len: number }> = [];
    for (const seg of sentences) {
      const idx = content.indexOf(seg);
      if (idx !== -1) {
        hits.push({ start: idx, end: idx + seg.length, len: seg.length });
      } else {
        const span = findNormalizedSpan(content, seg);
        if (span) {
          hits.push({
            start: span.startOffset,
            end: span.endOffset,
            len: span.endOffset - span.startOffset,
          });
        }
      }
    }
    if (hits.length > 0) {
      const first = hits[0];
      const last = hits[hits.length - 1];
      if (
        hits.length >= 2 &&
        first &&
        last &&
        last.end > first.start &&
        last.end - first.start <= 250
      ) {
        return {
          matched: true,
          startOffset: first.start,
          endOffset: last.end,
          lineStart: lineNumberAtOffset(content, first.start),
        };
      }
      hits.sort((a, b) => b.len - a.len);
      const best = hits[0];
      if (best) {
        return {
          matched: true,
          startOffset: best.start,
          endOffset: best.end,
          lineStart: lineNumberAtOffset(content, best.start),
        };
      }
    }
  }

  return { matched: false, startOffset: null, endOffset: null, lineStart: null };
}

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
      title: `冲突裁决｜${c.field}`,
      statement: `旧账「${c.oldValue}」→ 核实真相「${c.newValue}」`,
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
      title: `跨项目剥离｜${n.title}`,
      statement: `归属：${n.relatedProject}。${n.actionNote}`,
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
      title: `口径红线｜${r.targetAudience === "owner" ? "业主" : r.targetAudience === "channel_partner" ? "代理" : "全局"}`,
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

  for (const m of vault.techBoundary.missingParameters) {
    const combined = `${m.paramName} ${m.askWhom} ${m.whyCritical}`;
    facts.push({
      id: `fact-miss-${m.id}`,
      category: "missing_param",
      title: `缺失参数｜${m.paramName}`,
      statement: `阻塞「${m.blockingStep}」；需追问：${m.askWhom}`,
      severity: "high",
      relatedPeople: extractRelatedPeopleFromText(combined),
      anchors: anchorEvidenceList(m.evidence, materialMap),
    });
  }

  for (let i = 0; i < vault.techBoundary.asrCorrections.length; i++) {
    const asr = vault.techBoundary.asrCorrections[i];
    if (!asr) continue;
    const combined = `${asr.wrongTerm} ${asr.correctTerm} ${asr.context} ${asr.evidence.map((e) => e.speaker ?? "").join(" ")}`;
    facts.push({
      id: `fact-asr-${i + 1}`,
      category: "asr_correction",
      title: `转写纠偏｜${asr.wrongTerm} → ${asr.correctTerm}`,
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

function toYamlStringArray(values: string[]): string {
  if (values.length === 0) return "[]";
  return `[${values.map((v) => JSON.stringify(v)).join(", ")}]`;
}

function renderHandbookMarkdown(): string {
  const { product, internalWorkflowRules, glossary } = CANGTING_HANDBOOK;
  return `---
title: 沧汀水下科技「汐眼 S2」产品与协同规范
category: rules
tags: ["规则手册", "汐眼S2", "红线边界"]
---

# 沧汀水下科技「汐眼 S2」产品与协同规范

## 产品定位与标准包
- **型号**：${product.name}（${product.category}）
- **标准包组成**：${product.standardPackage.join("、")}
- **标准能力**：${product.standardCapabilities.join("、")}
- **选配项**：
${product.optionalAddons.map((a) => `  - ${a}`).join("\n")}

## 内部协同与红线规则
${internalWorkflowRules.map((r, i) => `${i + 1}. **${r.title}**（\`${r.ruleId}\`）：${r.rule}`).join("\n")}

## 行业术语与 ASR 纠偏对照表
| 标准术语 | 常见误识别/别名 | 含义 |
| --- | --- | --- |
${glossary.map((g) => `| ${g.term} | ${g.asrVariants.join("、") || "—"} | ${g.meaning} |`).join("\n")}
`;
}

function renderProjectBackgroundNote(project: ProjectRow, vault: KnowledgeVault): string {
  const boundaryLabel = {
    standard_s2: "S2 标准包支持",
    engineering_schedule: "需工程排期",
    rd_evaluation: "超标配 · 需研发评估",
    out_of_scope: "超出范围",
  } as const;

  const peopleLinks = vault.stakeholderProtocol.stakeholders
    .map((s) => `[[${resolveCanonicalPersonIdentity(s.name).name}]]`)
    .join("、");

  return `---
title: ${project.code} 项目背景与边界
project_id: ${project.id}
project_code: ${project.code}
stage: ${JSON.stringify(vault.truthReconciliation.projectStage)}
tags: ["项目背景", "能力边界", "${project.code}"]
---

# ${project.name}（${project.code}）— 项目背景与边界

> 业主单位：${project.ownerOrg} · 渠道代理：${project.channelOrg ?? "直签"} · 经办销售：[[${project.salesRep}]] · 涉及人员：${peopleLinks}

## 最新真相摘要
${vault.truthReconciliation.summary}

- **当前阶段**：${vault.truthReconciliation.projectStage}
- **预算口径**：${vault.truthReconciliation.budgetStatus}
- **时间总览**：${vault.truthReconciliation.timelineOverview}

## 沧汀「汐眼 S2」能力边界评估
| 客户诉求 | 大白话转译 | 边界判定 | 归口部门 | 说明 |
| --- | --- | --- | --- | --- |
${vault.techBoundary.capabilityItems
  .map(
    (c) =>
      `| ${c.customerPhrase.replace(/\|/g, "\\|")} | ${c.plainTranslation.replace(/\|/g, "\\|")} | ${boundaryLabel[c.boundaryStatus]} | ${c.ownerDept} | ${c.explanation.replace(/\|/g, "\\|")} |`,
  )
  .join("\n")}

## ASR 错词与传话纠偏
| 原误词 | 纠偏术语 | 上下文说明 |
| --- | --- | --- |
${vault.techBoundary.asrCorrections
  .map((a) => `| ${a.wrongTerm} | ${a.correctTerm} | ${a.context.replace(/\|/g, "\\|")} |`)
  .join("\n")}

## 阻塞报价/评估的缺失参数
${
  vault.techBoundary.missingParameters.length === 0
    ? "- 暂无阻塞项（已全部补齐）"
    : vault.techBoundary.missingParameters
        .map(
          (m) =>
            `- **${m.paramName}**（阻塞：${m.blockingStep}）— 追问对象：${m.askWhom}。原因：${m.whyCritical}`,
        )
        .join("\n")
}

## 跨项目串台剥离区
${
  vault.truthReconciliation.crossProjectNoise.length === 0
    ? "- 暂无跨项目串台项"
    : vault.truthReconciliation.crossProjectNoise
        .map((n) => `- **${n.title}**（归属：${n.relatedProject}）— ${n.actionNote}`)
        .join("\n")
}
`;
}

function renderProjectProgressNote(
  project: ProjectRow,
  vault: KnowledgeVault,
  runs: AgentRunRow[],
): string {
  const snapshotLines =
    runs.length === 0
      ? ["- 暂无历史快照"]
      : runs.slice(0, 12).map((r) => {
          const dt = new Date(r.createdAt).toLocaleString("zh-CN", {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          });
          const diffBrief =
            r.diffSummary.filter((d) => d.changeType !== "unchanged").length > 0
              ? r.diffSummary
                  .filter((d) => d.changeType !== "unchanged")
                  .map((d) => `${d.cardTitle}:${d.summary}`)
                  .join("；")
              : "初始基准/无结构变更";
          return `- \`${dt}\` [${r.modelName}] ${r.triggerReason} — ${diffBrief}`;
        });

  return `---
title: ${project.code} 项目进展与快照
project_id: ${project.id}
project_code: ${project.code}
stage: ${JSON.stringify(vault.truthReconciliation.projectStage)}
tags: ["项目进展", "快照", "草稿", "${project.code}"]
---

# ${project.name}（${project.code}）— 项目进展与快照

## 当前状态
- **阶段**：${vault.truthReconciliation.projectStage}
- **预算口径**：${vault.truthReconciliation.budgetStatus}
- **关键节点**：${vault.truthReconciliation.timelineOverview}

## 推进路线与 DDL 行动清单
${vault.actionRoadmap.actions
  .map(
    (a) =>
      `- [${a.completed ? "x" : " "}] **[${a.deadline}]** ${a.title}（负责人：[[${resolveCanonicalPersonIdentity(a.owner).name}]] · 对接：${a.targetParty}）\n  - ${a.details}`,
  )
  .join("\n")}

## 分口径隔离沟通草稿
${vault.isolatedDrafts.drafts
  .map(
    (d) =>
      `### ${d.title}（受众：${d.recipient}｜口径：\`${d.audienceType}\`）
- **自检状态**：${d.policyCheck.passed ? "✅ 已通过合规红线自检" : `⚠️ 存在违规：${d.policyCheck.violationsFound.join("；")}`}
- **目的**：${d.purpose}

\`\`\`text
${d.content}
\`\`\`
`,
  )
  .join("\n")}

## 历史进度快照记录
${snapshotLines.join("\n")}
`;
}

function renderProjectPeopleNote(project: ProjectRow, vault: KnowledgeVault): string {
  return `---
title: ${project.code} 涉及人员与口径隔离
project_id: ${project.id}
project_code: ${project.code}
tags: ["人物关系", "口径红线", "${project.code}"]
---

# ${project.name}（${project.code}）— 涉及人员与口径隔离

## 核心干系人
- [[林可]]（沧汀水下科技 · 经办销售）：统筹现场对接、内部研发拉通与分口径对外沟通
${vault.stakeholderProtocol.stakeholders
  .map((s) => {
    const id = resolveCanonicalPersonIdentity(s.name);
    return `- [[${id.name}]]（${s.org} · ${s.roleType}${s.speakerAlias ? ` · 录音代号：${s.speakerAlias}` : ""}）\n  - 立场：${s.stance}\n  - 关注点：${s.coreConcerns.join("；")}`;
  })
  .join("\n")}

## 口径红线矩阵
| 受众 | 严重度 | 红线规则 | 禁用词 | 正确动作 |
| --- | --- | --- | --- | --- |
${vault.stakeholderProtocol.communicationRedlines
  .map(
    (r) =>
      `| ${r.targetAudience} | ${r.severity} | ${r.rule.replace(/\|/g, "\\|")} | ${r.mustNotMention.join("、")} | ${r.mustDo.join("；")} |`,
  )
  .join("\n")}
`;
}

function renderProjectFactsNote(
  project: ProjectRow,
  materials: MaterialRow[],
  facts: DeterministicFactItem[],
): string {
  const categoryName = {
    confirmed_fact: "核实事实",
    conflict_ruling: "冲突裁决",
    redline_rule: "口径红线",
    capability_boundary: "能力边界",
    missing_param: "缺失参数",
    confirmed_action: "确认动作",
    asr_correction: "转写纠偏",
  } as const;

  return `---
title: ${project.code} 对话历史与事实索引
project_id: ${project.id}
project_code: ${project.code}
tags: ["对话历史", "事实索引", "溯源", "${project.code}"]
---

# ${project.name}（${project.code}）— 对话历史与事实索引

## 确定性关键事实（↔ 精确锚定原始对话）
${facts
  .map((f) => {
    const anchorLines = f.anchors
      .map((a) => {
        const ref =
          a.matched && a.lineStart
            ? `[锚点: ${a.materialId}#L${a.lineStart}]`
            : `[锚点: ${a.materialId}#未匹配]`;
        return `  - ${ref} ${a.speaker ? `${a.speaker}` : ""}${a.timestamp ? ` (${a.timestamp})` : ""}：「${a.quote}」`;
      })
      .join("\n");
    const people = f.relatedPeople.map((p) => `[[${p}]]`).join(" ");
    return `### ${f.title}（${categoryName[f.category]}）\n- ${f.statement}${people ? `\n- 关联人物：${people}` : ""}\n${anchorLines}`;
  })
  .join("\n\n")}

## 已同步原始材料目录
${materials
  .map(
    (m) =>
      `- \`${m.id}\` **${m.title}**（${m.type}｜${m.sourceAuthor}｜${m.recordedAt}｜${m.content.length}字${m.isUserAdded ? "｜用户新增" : ""}）`,
  )
  .join("\n")}
`;
}

function renderPersonNote(params: {
  person: PersonProfile;
  relatedDrafts: IsolatedDraftItem[];
}): string {
  const { person, relatedDrafts } = params;
  return `---
name: ${JSON.stringify(person.name)}
slug: ${person.slug}
org: ${JSON.stringify(person.org)}
role: ${person.roleType}
unread: ${person.hasUnreadUpdate}
redline_alert: ${person.hasRedlineAlert}
projects: ${toYamlStringArray(person.linkedProjects.map((p) => p.projectCode))}
tags: ${toYamlStringArray(["人物档案", person.roleType, ...person.linkedProjects.map((p) => p.projectCode)])}
---

# ${person.name}

- **所属单位**：${person.org}
- **角色类型**：\`${person.roleType}\`
- **常用称呼/录音代号**：${person.aliases.join("、")}
- **状态标记**：${person.hasUnreadUpdate ? "🔵 有新信息待查阅" : "⚪ 已阅"}${person.hasRedlineAlert ? " · 🔴 存在红线/冲突告警" : ""}
${person.unreadSummary ? `- **最新动态摘要**：${person.unreadSummary}` : ""}

## 立场判断
${person.stance}

## 核心关切
${person.coreConcerns.map((c) => `- ${c}`).join("\n") || "- 暂无"}

## 关联项目
${person.linkedProjects
  .map(
    (p) =>
      `- [[${p.projectCode}]] ${p.projectName} — ${p.relationLabel}${p.isCrossProject ? "（跨项目关联）" : ""}`,
  )
  .join("\n")}

## 口径红线与禁用词
${person.redlines.length > 0 ? person.redlines.map((r) => `- 🔴 ${r}`).join("\n") : "- 暂无专项红线"}
${person.mustNotMention.length > 0 ? `\n**严禁提及**：${person.mustNotMention.join("、")}` : ""}

${
  relatedDrafts.length > 0
    ? `## 针对该对象的隔离沟通草稿\n${relatedDrafts
        .map(
          (d) =>
            `### ${d.title}\n- 状态：${d.policyCheck.passed ? "✅ 合规通过" : `⚠️ ${d.policyCheck.violationsFound.join("；")}`}\n\n\`\`\`text\n${d.content}\n\`\`\``,
        )
        .join("\n\n")}`
    : ""
}
`;
}

function preserveManualAnnotation(
  existingContent: string | undefined,
  nextContent: string,
): string {
  if (!existingContent) return nextContent;
  const idx = existingContent.indexOf(MANUAL_ANNOTATION_MARKER);
  if (idx === -1) return nextContent;
  const manualBlock = existingContent.slice(idx).trim();
  if (!manualBlock) return nextContent;
  if (nextContent.includes(MANUAL_ANNOTATION_MARKER)) return nextContent;
  return `${nextContent.trim()}\n\n${manualBlock}\n`;
}

function writeDiskNote(relPath: string, content: string): void {
  const fullPath = resolveDiskVaultPath(relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
}

function upsertVaultNote(params: {
  relPath: string;
  projectId: string | null;
  personId: string | null;
  category: VaultFolderCategory;
  title: string;
  content: string;
  tags: string[];
  source: VaultRevisionSource;
  summary: string;
  preserveManual?: boolean;
  manualOverride?: boolean;
}): ChatNoteChange | null {
  const normalizedPath = normalizeVaultPath(params.relPath);
  const existing = db.select().from(vaultNotes).where(eq(vaultNotes.path, normalizedPath)).get();
  const finalContent =
    params.preserveManual && existing
      ? preserveManualAnnotation(existing.content, params.content)
      : params.content;
  const wikilinks = extractWikilinks(finalContent);
  const now = Date.now();

  if (!existing) {
    const moduleKey = inferModuleKeyFromPath(normalizedPath, params.category);
    const noteId = stableNoteIdForPath(
      normalizedPath,
      params.category,
      params.projectId,
      params.personId,
    );
    const contentHash = sha256Hex(finalContent);
    db.insert(vaultNotes)
      .values({
        path: normalizedPath,
        noteId,
        projectId: params.projectId,
        personId: params.personId,
        category: params.category,
        moduleKey,
        title: params.title,
        content: finalContent,
        contentHash,
        tags: params.tags,
        wikilinks,
        manualOverride: params.manualOverride ?? false,
        version: 1,
        updatedAt: now,
      })
      .run();
    writeDiskNote(normalizedPath, finalContent);
    db.insert(vaultRevisions)
      .values({
        id: `rev-${crypto.randomUUID().slice(0, 10)}`,
        notePath: normalizedPath,
        projectId: params.projectId,
        source: params.source,
        summary: params.summary,
        contentHash,
        beforeExcerpt: "",
        afterExcerpt: finalContent.slice(0, 260),
        createdAt: now,
      })
      .run();
    return { notePath: normalizedPath, action: "created", summary: params.summary };
  }

  if (existing.content === finalContent && existing.title === params.title) {
    const fullPath = resolveDiskVaultPath(normalizedPath);
    if (!fs.existsSync(fullPath)) {
      writeDiskNote(normalizedPath, finalContent);
    }
    return null;
  }

  const nextVersion = existing.version + 1;
  const contentHash = sha256Hex(finalContent);
  db.update(vaultNotes)
    .set({
      projectId: params.projectId,
      personId: params.personId,
      category: params.category,
      moduleKey: existing.moduleKey ?? inferModuleKeyFromPath(normalizedPath, params.category),
      title: params.title,
      content: finalContent,
      contentHash,
      tags: params.tags,
      wikilinks,
      manualOverride: params.manualOverride ?? false,
      version: nextVersion,
      updatedAt: now,
    })
    .where(eq(vaultNotes.path, normalizedPath))
    .run();
  writeDiskNote(normalizedPath, finalContent);

  db.insert(vaultRevisions)
    .values({
      id: `rev-${crypto.randomUUID().slice(0, 10)}`,
      notePath: normalizedPath,
      projectId: params.projectId,
      source: params.source,
      summary: params.summary,
      contentHash,
      beforeExcerpt: existing.content.slice(0, 260),
      afterExcerpt: finalContent.slice(0, 260),
      createdAt: now,
    })
    .run();

  return {
    notePath: normalizedPath,
    action:
      params.source === "agent_patch" || params.source === "user_edit" ? "patched" : "updated",
    summary: params.summary,
  };
}

function getDraftsForPerson(
  vault: KnowledgeVault,
  person: { name: string; roleType: PersonRoleType; aliases: string[] },
): IsolatedDraftItem[] {
  return vault.isolatedDrafts.drafts.filter((d) => {
    if (person.roleType === "sales") return true;
    const matchName = [person.name, ...person.aliases].some(
      (alias) => alias.length >= 2 && d.recipient.includes(alias),
    );
    if (matchName) return true;
    if (person.roleType === "owner_decision" && d.audienceType === "owner") return true;
    if (person.roleType === "channel_partner" && d.audienceType === "channel_partner") return true;
    return false;
  });
}

function mergeLinkedProjects(
  existing: PersonProjectLink[] | undefined,
  incoming: PersonProjectLink[],
): PersonProjectLink[] {
  const byProjectId = new Map<string, PersonProjectLink>();
  for (const link of existing ?? []) {
    byProjectId.set(link.projectId, link);
  }
  for (const link of incoming) {
    const prev = byProjectId.get(link.projectId);
    if (!prev) {
      byProjectId.set(link.projectId, link);
    } else if (prev.isCrossProject && !link.isCrossProject) {
      // Upgrade cross-project stub to direct membership while retaining descriptive context
      byProjectId.set(link.projectId, link);
    } else if (!prev.isCrossProject && link.isCrossProject) {
      // Keep direct membership from the primary project intact
    } else {
      byProjectId.set(link.projectId, link);
    }
  }
  return [...byProjectId.values()];
}

function buildPersonProfilesForProject(params: {
  project: ProjectRow;
  vault: KnowledgeVault;
  previousVault?: KnowledgeVault | null;
  newlyIngestedMaterials?: MaterialRow[];
  existingPeopleMap: Map<string, PersonProfileRow>;
  source: "seed" | "agent_ingest";
}): PersonProfile[] {
  const { project, vault, previousVault, newlyIngestedMaterials, existingPeopleMap, source } =
    params;
  const now = Date.now();
  const hasCrossWangtong = vault.truthReconciliation.crossProjectNoise.some((n) =>
    /(望桐|CT-26110|7号墩|七号墩)/.test(`${n.title} ${n.relatedProject}`),
  );

  const mentionedInNewMaterials = new Set<string>();
  const newMatSummaryMap = new Map<string, string>();
  for (const mat of newlyIngestedMaterials ?? []) {
    const inferred = inferMaterialMetadata({ fileName: mat.title, content: mat.content });
    for (const p of inferred.detectedPeople) {
      const ident = resolveCanonicalPersonIdentity(p);
      mentionedInNewMaterials.add(ident.id);
      newMatSummaryMap.set(ident.id, `新导入材料「${mat.title}」提及 ${ident.name}`);
    }
  }

  const prevStakeholderMap = new Map(
    (previousVault?.stakeholderProtocol.stakeholders ?? []).map((s) => [
      resolveCanonicalPersonIdentity(s.name).id,
      s,
    ]),
  );

  const results: PersonProfile[] = [];
  const seenIds = new Set<string>();

  for (const st of vault.stakeholderProtocol.stakeholders) {
    const ident = resolveCanonicalPersonIdentity(st.name);
    if (seenIds.has(ident.id)) continue;
    seenIds.add(ident.id);

    const existing = existingPeopleMap.get(ident.id);
    const matchingRedlines = vault.stakeholderProtocol.communicationRedlines.filter((r) => {
      if (r.targetAudience === "all") return true;
      if (
        r.targetAudience === "owner" &&
        (st.roleType === "owner_decision" || st.roleType === "owner_ops")
      ) {
        return true;
      }
      if (r.targetAudience === "channel_partner" && st.roleType === "channel_partner") {
        return true;
      }
      if (r.targetAudience === "internal" && st.roleType === "internal") {
        return true;
      }
      return false;
    });

    const mustNotMention = [...new Set(matchingRedlines.flatMap((r) => r.mustNotMention))];
    const redlineTexts = matchingRedlines.map((r) => r.rule);

    const highConflictsMentioning = vault.truthReconciliation.conflicts.some(
      (c) =>
        c.severity === "high" &&
        `${c.field} ${c.oldValue} ${c.newValue} ${c.explanation} ${c.evidence.map((e) => e.speaker ?? "").join(" ")}`.includes(
          ident.name.slice(0, 1),
        ),
    );

    const hasRedlineAlert =
      (st.roleType === "owner_decision" &&
        (matchingRedlines.some((r) => r.severity === "critical" || r.severity === "high") ||
          highConflictsMentioning)) ||
      (st.roleType === "channel_partner" &&
        (hasCrossWangtong || matchingRedlines.length > 0 || highConflictsMentioning)) ||
      (st.roleType !== "owner_decision" &&
        st.roleType !== "channel_partner" &&
        (matchingRedlines.some((r) => r.severity === "critical" && r.rule.includes(ident.name)) ||
          highConflictsMentioning));

    const incomingLinkedProjects: PersonProjectLink[] = [
      {
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        relationLabel:
          st.roleType === "owner_decision"
            ? "业主决策人"
            : st.roleType === "owner_ops"
              ? "业主一线实操"
              : st.roleType === "channel_partner"
                ? "渠道代理对接"
                : "干系人",
        isCrossProject: false,
      },
    ];
    if (hasCrossWangtong && ident.id === "person-he-xu") {
      incomingLinkedProjects.push({
        projectId: "cross-ct-26110",
        projectCode: "CT-26110",
        projectName: "北洄河跨河桥梁水下巡查（望桐桥）",
        relationLabel: "跨项目催办（7号墩表格）",
        isCrossProject: true,
      });
    }
    const linkedProjects = mergeLinkedProjects(existing?.linkedProjects, incomingLinkedProjects);

    let hasUnreadUpdate = existing?.hasUnreadUpdate ?? false;
    let unreadSummary: string | null = existing?.unreadSummary ?? null;

    if (source === "seed") {
      if (ident.id === "person-qiu-zhuren" || ident.id === "person-he-xu") {
        hasUnreadUpdate = true;
        unreadSummary =
          ident.id === "person-qiu-zhuren"
            ? "拜访后有最新微信消息（周四短会免到场 / 资料室旧图禁外发）与 16 万口径冲突"
            : "有最新微信催办（周五中午前分项估价 + 望桐7号墩跨项目表格）";
      } else if (!existing) {
        hasUnreadUpdate = false;
        unreadSummary = null;
      }
    } else if (source === "agent_ingest") {
      const prevSt = prevStakeholderMap.get(ident.id);
      const prevDraftContent = previousVault
        ? getDraftsForPerson(previousVault, {
            name: ident.name,
            roleType: st.roleType,
            aliases: ident.aliases,
          })
            .map((d) => d.content)
            .join("\n")
        : "";
      const currDraftContent = getDraftsForPerson(vault, {
        name: ident.name,
        roleType: st.roleType,
        aliases: ident.aliases,
      })
        .map((d) => d.content)
        .join("\n");

      const contentChanged =
        !prevSt ||
        prevSt.stance !== st.stance ||
        JSON.stringify(prevSt.coreConcerns) !== JSON.stringify(st.coreConcerns) ||
        prevDraftContent !== currDraftContent;

      if (mentionedInNewMaterials.has(ident.id)) {
        hasUnreadUpdate = true;
        unreadSummary = newMatSummaryMap.get(ident.id) ?? "关联材料有新更新";
      } else if (contentChanged) {
        hasUnreadUpdate = true;
        unreadSummary = `${ident.name} 的立场、关注点或隔离草稿已随最新整理更新`;
      }
    }

    const mergedAliases = [
      ...new Set([
        ...(existing?.aliases ?? []),
        st.name,
        ...(st.speakerAlias ? [st.speakerAlias] : []),
        ...ident.aliases,
      ]),
    ];
    const mergedConcerns = [
      ...new Set([...(existing?.coreConcerns ?? []), ...st.coreConcerns]),
    ].slice(0, 8);
    const mergedRedlines = [...new Set([...(existing?.redlines ?? []), ...redlineTexts])];
    const mergedMustNotMention = [
      ...new Set([...(existing?.mustNotMention ?? []), ...mustNotMention]),
    ];
    const mergedHasRedlineAlert =
      source === "seed" ? Boolean(existing?.hasRedlineAlert || hasRedlineAlert) : hasRedlineAlert;

    results.push({
      id: ident.id,
      slug: ident.slug,
      name: ident.name,
      aliases: mergedAliases,
      org: existing?.org || st.org,
      roleType: existing?.roleType ?? st.roleType,
      stance:
        existing &&
        source === "seed" &&
        existing.linkedProjects.some((lp) => lp.projectId !== project.id)
          ? existing.stance
          : st.stance,
      coreConcerns: mergedConcerns,
      redlines: mergedRedlines,
      mustNotMention: mergedMustNotMention,
      linkedProjects,
      notePath: `people/${ident.slug}.md`,
      hasUnreadUpdate,
      hasRedlineAlert: mergedHasRedlineAlert,
      unreadSummary,
      updatedAt: now,
    });
  }

  // Always include sales rep 林可
  const salesIdent = resolveCanonicalPersonIdentity(project.salesRep);
  if (!seenIds.has(salesIdent.id)) {
    const existingSales = existingPeopleMap.get(salesIdent.id);
    const incomingSalesProjects: PersonProjectLink[] = [
      {
        projectId: project.id,
        projectCode: project.code,
        projectName: project.name,
        relationLabel: "经办销售",
        isCrossProject: false,
      },
    ];
    if (hasCrossWangtong) {
      incomingSalesProjects.push({
        projectId: "cross-ct-26110",
        projectCode: "CT-26110",
        projectName: "北洄河跨河桥梁水下巡查（望桐桥）",
        relationLabel: "待分流跨项目表格任务",
        isCrossProject: true,
      });
    }
    const salesProjects = mergeLinkedProjects(existingSales?.linkedProjects, incomingSalesProjects);
    const salesUnread =
      source === "seed"
        ? (existingSales?.hasUnreadUpdate ?? false)
        : mentionedInNewMaterials.has(salesIdent.id)
          ? true
          : (existingSales?.hasUnreadUpdate ?? false);

    results.push({
      id: salesIdent.id,
      slug: salesIdent.slug,
      name: salesIdent.name,
      aliases: [...new Set([...(existingSales?.aliases ?? []), ...salesIdent.aliases])],
      org: "沧汀水下科技",
      roleType: "sales",
      stance: "严守产品边界与业主/代理双层口径隔离，推进先核查后报价",
      coreConcerns: [
        "周三下午前发送邱主任极简资料清单（不提16万、不带公司介绍）",
        "周四前拉通研发评估机械爪边界",
        "周五中午前回复贺旭分项概算并单独剥离望桐桥7号墩表格",
      ],
      redlines: [],
      mustNotMention: [],
      linkedProjects: salesProjects,
      notePath: `people/${salesIdent.slug}.md`,
      hasUnreadUpdate: salesUnread,
      hasRedlineAlert: false,
      unreadSummary:
        salesUnread && newMatSummaryMap.has(salesIdent.id)
          ? (newMatSummaryMap.get(salesIdent.id) ?? null)
          : (existingSales?.unreadSummary ?? null),
      updatedAt: now,
    });
  }

  return results;
}

export function syncObsidianVaultFromRun(params: {
  project: ProjectRow;
  materials: MaterialRow[];
  vault: KnowledgeVault;
  previousVault?: KnowledgeVault | null;
  newlyIngestedMaterials?: MaterialRow[];
  source: "seed" | "agent_ingest";
  resetVault?: boolean;
  skipGlobalPeopleUpsert?: boolean;
}): {
  updatedNotes: ChatNoteChange[];
  affectedPeople: ChatPersonAlertChange[];
} {
  const { project, materials, vault, source, resetVault, skipGlobalPeopleUpsert = false } = params;
  const vaultRoot = getVaultDir();

  if (resetVault) {
    const projectNotes = db
      .select()
      .from(vaultNotes)
      .where(eq(vaultNotes.projectId, project.id))
      .all();
    for (const n of projectNotes) {
      db.delete(vaultNotes).where(eq(vaultNotes.path, n.path)).run();
    }
    db.delete(vaultRevisions).where(eq(vaultRevisions.projectId, project.id)).run();
    const allPeople = db.select().from(peopleProfiles).all();
    for (const p of allPeople) {
      const onlyThisProject = p.linkedProjects.every(
        (lp) => lp.projectId === project.id || lp.isCrossProject,
      );
      if (onlyThisProject) {
        db.delete(peopleProfiles).where(eq(peopleProfiles.id, p.id)).run();
        db.delete(vaultNotes).where(eq(vaultNotes.path, p.notePath)).run();
        const diskFile = path.resolve(vaultRoot, p.notePath);
        if (fs.existsSync(diskFile)) {
          fs.rmSync(diskFile, { force: true });
        }
      }
    }
    const projDiskDir = path.resolve(vaultRoot, projectVaultFolder(project));
    if (fs.existsSync(projDiskDir)) {
      fs.rmSync(projDiskDir, { recursive: true, force: true });
    }
    fs.mkdirSync(vaultRoot, { recursive: true });
  }

  const existingPeopleMap = new Map(
    db
      .select()
      .from(peopleProfiles)
      .all()
      .map((p) => [p.id, p]),
  );

  const runs = db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.projectId, project.id))
    .orderBy(desc(agentRuns.createdAt))
    .limit(15)
    .all();

  const facts = buildDeterministicFactsWithAnchors(vault, materials);
  const folder = projectVaultFolder(project);
  const updatedNotes: ChatNoteChange[] = [];
  const summaryPrefix = source === "seed" ? "初始化生成" : "随材料整理刷新";

  const pushChange = (ch: ChatNoteChange | null) => {
    if (ch) updatedNotes.push(ch);
  };

  // 1. Rules Handbook
  pushChange(
    upsertVaultNote({
      relPath: "_rules/cangting-s2-handbook.md",
      projectId: null,
      personId: null,
      category: "rules",
      title: "沧汀「汐眼 S2」产品与协同规范",
      content: renderHandbookMarkdown(),
      tags: ["规则手册", "汐眼S2", "红线边界"],
      source,
      summary: `${summaryPrefix}产品边界与内部协同规范`,
    }),
  );

  // 2. Project 4-file vault
  pushChange(
    upsertVaultNote({
      relPath: `${folder}/01-项目背景与边界.md`,
      projectId: project.id,
      personId: null,
      category: "projects",
      title: "01-项目背景与边界",
      content: renderProjectBackgroundNote(project, vault),
      tags: ["项目背景", "能力边界", project.code],
      source,
      summary: `${summaryPrefix}项目背景、能力边界与缺失参数`,
      preserveManual: source === "agent_ingest",
    }),
  );

  pushChange(
    upsertVaultNote({
      relPath: `${folder}/02-项目进展与快照.md`,
      projectId: project.id,
      personId: null,
      category: "projects",
      title: "02-项目进展与快照",
      content: renderProjectProgressNote(project, vault, runs),
      tags: ["项目进展", "快照", "草稿", project.code],
      source,
      summary: `${summaryPrefix}项目进展、行动项、隔离草稿与历史快照`,
      preserveManual: source === "agent_ingest",
    }),
  );

  pushChange(
    upsertVaultNote({
      relPath: `${folder}/03-涉及人员.md`,
      projectId: project.id,
      personId: null,
      category: "projects",
      title: "03-涉及人员",
      content: renderProjectPeopleNote(project, vault),
      tags: ["人物关系", "口径红线", project.code],
      source,
      summary: `${summaryPrefix}涉及人员双向链接与口径红线矩阵`,
      preserveManual: source === "agent_ingest",
    }),
  );

  pushChange(
    upsertVaultNote({
      relPath: `${folder}/04-对话历史与事实索引.md`,
      projectId: project.id,
      personId: null,
      category: "projects",
      title: "04-对话历史与事实索引",
      content: renderProjectFactsNote(project, materials, facts),
      tags: ["对话历史", "事实索引", "溯源", project.code],
      source,
      summary: `${summaryPrefix} ${facts.length} 条确定性事实与原对话锚点`,
      preserveManual: source === "agent_ingest",
    }),
  );

  // 3. People Profiles + people/<slug>.md
  const affectedPeople: ChatPersonAlertChange[] = [];
  if (!skipGlobalPeopleUpsert) {
    const computedPeople = buildPersonProfilesForProject({
      project,
      vault,
      previousVault: params.previousVault,
      newlyIngestedMaterials: params.newlyIngestedMaterials,
      existingPeopleMap,
      source,
    });

    for (const person of computedPeople) {
      const existing = existingPeopleMap.get(person.id);
      if (!existing) {
        db.insert(peopleProfiles).values(person).run();
      } else {
        db.update(peopleProfiles)
          .set({
            slug: person.slug,
            name: person.name,
            aliases: person.aliases,
            org: person.org,
            roleType: person.roleType,
            stance: person.stance,
            coreConcerns: person.coreConcerns,
            redlines: person.redlines,
            mustNotMention: person.mustNotMention,
            linkedProjects: person.linkedProjects,
            notePath: person.notePath,
            hasUnreadUpdate: person.hasUnreadUpdate,
            hasRedlineAlert: person.hasRedlineAlert,
            unreadSummary: person.unreadSummary,
            updatedAt: person.updatedAt,
          })
          .where(eq(peopleProfiles.id, person.id))
          .run();
      }

      const relatedDrafts = getDraftsForPerson(vault, person);
      pushChange(
        upsertVaultNote({
          relPath: person.notePath,
          projectId: project.id,
          personId: person.id,
          category: "people",
          title: person.name,
          content: renderPersonNote({ person, relatedDrafts }),
          tags: ["人物档案", person.roleType, ...person.linkedProjects.map((p) => p.projectCode)],
          source,
          summary: `${summaryPrefix}人物档案「${person.name}」`,
          preserveManual: source === "agent_ingest",
        }),
      );

      if (
        person.hasUnreadUpdate &&
        (!existing || !existing.hasUnreadUpdate || existing.unreadSummary !== person.unreadSummary)
      ) {
        affectedPeople.push({
          personId: person.id,
          name: person.name,
          hasUnreadUpdate: person.hasUnreadUpdate,
          hasRedlineAlert: person.hasRedlineAlert,
          summary: person.unreadSummary ?? "有新动态待阅",
        });
      }
    }
  }

  try {
    indexProjectDerivedData(project.id);
  } catch {}
  return { updatedNotes, affectedPeople };
}

export function flagPeopleUnreadFromMaterials(
  projectId: string,
  newMaterials: MaterialRow[],
): ChatPersonAlertChange[] {
  const allPeople = db.select().from(peopleProfiles).all();
  const changed: ChatPersonAlertChange[] = [];
  const now = Date.now();

  for (const mat of newMaterials) {
    const meta = inferMaterialMetadata({ fileName: mat.title, content: mat.content });
    const detectedIds = new Set(
      meta.detectedPeople.map((name) => resolveCanonicalPersonIdentity(name).id),
    );

    for (const person of allPeople) {
      const matched =
        detectedIds.has(person.id) ||
        person.aliases.some((alias) => alias.length >= 2 && mat.content.includes(alias));
      if (!matched) continue;

      const summary = `新导入材料「${mat.title}」提及 ${person.name}`;
      db.update(peopleProfiles)
        .set({ hasUnreadUpdate: true, unreadSummary: summary, updatedAt: now })
        .where(eq(peopleProfiles.id, person.id))
        .run();

      // Sync unread badge in person markdown frontmatter on disk & DB
      const note = db.select().from(vaultNotes).where(eq(vaultNotes.path, person.notePath)).get();
      if (note) {
        const nextContent = note.content
          .replace(/^unread:\s*(true|false)$/m, "unread: true")
          .replace(/- \*\*状态标记\*\*：.*/, (line) =>
            line.replace("⚪ 已阅", "🔵 有新信息待查阅"),
          );
        if (nextContent !== note.content) {
          db.update(vaultNotes)
            .set({ content: nextContent, updatedAt: now })
            .where(eq(vaultNotes.path, note.path))
            .run();
          writeDiskNote(note.path, nextContent);
        }
      }

      if (!changed.some((c) => c.personId === person.id)) {
        changed.push({
          personId: person.id,
          name: person.name,
          hasUnreadUpdate: true,
          hasRedlineAlert: person.hasRedlineAlert,
          summary,
        });
      }
    }
  }

  // Keep project reference validated cleanly if needed later
  void projectId;
  return changed;
}

export function getLatestCompletedVault(projectId: string): KnowledgeVault | null {
  const latestRun = db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.projectId, projectId), eq(agentRuns.status, "completed")))
    .orderBy(desc(agentRuns.createdAt))
    .limit(1)
    .get();
  return latestRun?.vaultSnapshot
    ? { ...latestRun.vaultSnapshot, actionRoadmap: readRoadmap(projectId) }
    : null;
}

function toNoteMeta(row: VaultNoteRow): VaultNoteMeta {
  const { content: _c, releaseFilePath: _r, ...rest } = row;
  return {
    ...rest,
    noteId: row.noteId ?? stableNoteIdForPath(row.path, row.category, row.projectId, row.personId),
    moduleKey: row.moduleKey ?? inferModuleKeyFromPath(row.path, row.category),
    contentHash: row.contentHash ?? null,
    publishedRevisionId: row.publishedRevisionId ?? null,
    frozen: Boolean(row.frozen),
  };
}

export function getVaultTree(projectId?: string): VaultNoteMeta[] {
  const rows = db
    .select()
    .from(vaultNotes)
    .orderBy(asc(vaultNotes.path))
    .all()
    .filter((r) => !isReservedInternalVaultPath(r.path));

  if (!projectId) {
    return rows.map(toNoteMeta);
  }

  const linkedPersonIds = new Set(
    db
      .select()
      .from(peopleProfiles)
      .all()
      .filter((p) =>
        p.linkedProjects.some((lp) => lp.projectId === projectId || lp.projectCode === projectId),
      )
      .map((p) => p.id),
  );

  const filtered = rows.filter((r) => {
    if (r.category === "rules") return r.projectId === null;
    if (r.category === "projects") return r.projectId === projectId;
    if (r.category === "people") {
      return Boolean(r.personId && linkedPersonIds.has(r.personId));
    }
    return r.projectId === projectId;
  });
  return filtered.map(toNoteMeta);
}

export function getVaultNote(relPathOrId: string): VaultNoteDetail | null {
  let row: VaultNoteRow | undefined;
  if (relPathOrId.startsWith("note-") && !relPathOrId.includes("/")) {
    row = db.select().from(vaultNotes).where(eq(vaultNotes.noteId, relPathOrId)).get();
  } else {
    const normalized = normalizeVaultPath(relPathOrId);
    row = db.select().from(vaultNotes).where(eq(vaultNotes.path, normalized)).get();
    if (!row) {
      const alias = db
        .select()
        .from(vaultPathAliases)
        .where(eq(vaultPathAliases.aliasPath, normalized))
        .get();
      if (alias) {
        row = db.select().from(vaultNotes).where(eq(vaultNotes.path, alias.canonicalPath)).get();
      }
    }
  }
  if (!row) return null;
  const content = readVerifiedPublishedNoteContent(row);
  return {
    ...toNoteMeta(row),
    content,
  };
}

export function getPeopleGraph(filters?: {
  projectId?: string;
  roleType?: PersonRoleType;
  onlyUnread?: boolean;
  onlyAlert?: boolean;
  excludeSales?: boolean;
  q?: string;
}): {
  people: PersonProfile[];
  projectNodes: PeopleGraphProjectNode[];
  edges: PeopleGraphEdge[];
  stats: { totalPeople: number; unreadCount: number; redlineAlertCount: number };
} {
  const allRows = db.select().from(peopleProfiles).orderBy(asc(peopleProfiles.id)).all();
  const scopeRows = allRows.filter((p) => {
    if (filters?.excludeSales && p.roleType === "sales") return false;
    if (
      filters?.projectId &&
      !p.linkedProjects.some(
        (lp) => lp.projectId === filters.projectId || lp.projectCode === filters.projectId,
      )
    ) {
      return false;
    }
    return true;
  });

  const stats = {
    totalPeople: scopeRows.length,
    unreadCount: scopeRows.filter((p) => p.hasUnreadUpdate).length,
    redlineAlertCount: scopeRows.filter((p) => p.hasRedlineAlert).length,
  };

  const qLower = filters?.q?.trim().toLowerCase() ?? "";
  const filtered = scopeRows.filter((p) => {
    if (filters?.roleType && p.roleType !== filters.roleType) {
      return false;
    }
    if (filters?.onlyUnread && !p.hasUnreadUpdate) {
      return false;
    }
    if (filters?.onlyAlert && !p.hasRedlineAlert) {
      return false;
    }
    if (qLower) {
      const hay =
        `${p.name} ${p.aliases.join(" ")} ${p.org} ${p.stance} ${p.coreConcerns.join(" ")} ${p.redlines.join(" ")}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  const projectNodeMap = new Map<string, PeopleGraphProjectNode>();
  const edges: PeopleGraphEdge[] = [];
  const edgeIds = new Set<string>();
  const pushEdge = (edge: PeopleGraphEdge) => {
    if (edgeIds.has(edge.id)) return;
    edgeIds.add(edge.id);
    edges.push(edge);
  };

  for (const person of filtered) {
    for (const lp of person.linkedProjects) {
      const isPrimaryMatch =
        !filters?.projectId ||
        lp.projectId === filters.projectId ||
        lp.projectCode === filters.projectId;
      // In single-project mode, include cross-project link for channel partners (e.g. 贺旭 -> 望桐桥)
      const isRelevantCrossLink =
        Boolean(filters?.projectId) &&
        !isPrimaryMatch &&
        (lp.isCrossProject || person.roleType === "channel_partner");
      if (!isPrimaryMatch && !isRelevantCrossLink) {
        continue;
      }

      const nodeId = `proj:${lp.projectId}`;
      const treatAsCross = Boolean(filters?.projectId ? !isPrimaryMatch : lp.isCrossProject);
      if (!projectNodeMap.has(nodeId)) {
        projectNodeMap.set(nodeId, {
          id: nodeId,
          projectId: lp.projectId,
          code: lp.projectCode,
          name: lp.projectName,
          isCrossProject: treatAsCross,
        });
      }
      pushEdge({
        id: `edge:${person.id}->${nodeId}`,
        source: person.id,
        target: nodeId,
        relation: treatAsCross ? `串台隔离 · ${lp.projectCode}` : lp.relationLabel,
        isAlert: treatAsCross,
        kind: treatAsCross ? "cross_project" : "project",
      });
    }
  }

  const ids = new Set(filtered.map((p) => p.id));

  // Intra-org hierarchy edges: owner_decision -> owner_ops sharing a direct project
  const decisions = filtered.filter((p) => p.roleType === "owner_decision");
  const opsList = filtered.filter((p) => p.roleType === "owner_ops");
  for (const dec of decisions) {
    for (const ops of opsList) {
      const sharedProj = dec.linkedProjects.some(
        (dp) =>
          !dp.isCrossProject &&
          ops.linkedProjects.some((op) => !op.isCrossProject && op.projectId === dp.projectId),
      );
      if (sharedProj) {
        pushEdge({
          id: `edge:hierarchy:${dec.id}->${ops.id}`,
          source: dec.id,
          target: ops.id,
          relation: "内部协同",
          isAlert: false,
          kind: "hierarchy",
        });
      }
    }
  }

  // Known cross-stakeholder conflict & channel coordination edges
  if (ids.has("person-he-xu") && ids.has("person-qiu-zhuren")) {
    pushEdge({
      id: "edge:he-xu-conflict-qiu-zhuren",
      source: "person-he-xu",
      target: "person-qiu-zhuren",
      relation: "16万口径隔离冲突",
      isAlert: true,
      kind: "conflict",
    });
  }
  if (ids.has("person-he-xu") && ids.has("person-yuan-gong")) {
    pushEdge({
      id: "edge:he-xu-channel-yuan-gong",
      source: "person-he-xu",
      target: "person-yuan-gong",
      relation: "代理样表转达",
      isAlert: false,
      kind: "channel",
    });
  }

  // Sales rep edges when sales rep is present in filtered set
  if (ids.has("person-lin-ke")) {
    for (const p of filtered) {
      if (p.id === "person-lin-ke") continue;
      pushEdge({
        id: `edge:person-lin-ke<->${p.id}`,
        source: "person-lin-ke",
        target: p.id,
        relation: p.roleType === "channel_partner" ? "渠道协同" : "现场对接",
        isAlert: false,
        kind: p.roleType === "channel_partner" ? "channel" : "project",
      });
    }
  }

  return {
    people: filtered,
    projectNodes: [...projectNodeMap.values()],
    edges,
    stats,
  };
}

function findPersonRow(personIdOrSlug: string): PersonProfileRow | undefined {
  const byId = db.select().from(peopleProfiles).where(eq(peopleProfiles.id, personIdOrSlug)).get();
  if (byId) return byId;
  const bySlug = db
    .select()
    .from(peopleProfiles)
    .where(eq(peopleProfiles.slug, personIdOrSlug))
    .get();
  if (bySlug) return bySlug;
  const canonical = resolveCanonicalPersonIdentity(personIdOrSlug);
  return db.select().from(peopleProfiles).where(eq(peopleProfiles.id, canonical.id)).get();
}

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

export function getPersonDetail(personIdOrSlug: string): {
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
  const person = findPersonRow(personIdOrSlug);
  if (!person) return null;
  const note = getVaultNote(person.notePath);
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
    const v = getLatestCompletedVault(lp.projectId);
    if (!v) continue;
    if (
      attentionEnabled(lp.projectId) &&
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
        attentionEnabled(lp.projectId) &&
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
      const hay = `${act.targetParty} ${act.title} ${act.owner}`;
      const matched =
        nameTokens.some((tok) => hay.includes(tok)) ||
        (!attentionEnabled(lp.projectId) &&
          ((person.roleType === "owner_decision" && act.category === "owner_delivery") ||
            (person.roleType === "channel_partner" && act.category === "channel_sync")));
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
    recentRevisions,
    manualMemos,
    relatedActions,
    recentMentions,
  };
}

function setPersonReadState(
  person: PersonProfileRow,
  unread: boolean,
  summary: string | null,
  projectId?: string,
) {
  const now = Date.now();
  db.update(peopleProfiles)
    .set({
      hasUnreadUpdate: unread,
      unreadSummary: summary,
      updatedAt: now,
    })
    .where(eq(peopleProfiles.id, person.id))
    .run();

  if (projectId) {
    db.update(personProjectMemberships)
      .set({
        hasUnreadUpdate: unread,
        unreadSummary: summary,
        updatedAt: now,
      })
      .where(
        and(
          eq(personProjectMemberships.personId, person.id),
          eq(personProjectMemberships.projectId, projectId),
        ),
      )
      .run();
  } else {
    db.update(personProjectMemberships)
      .set({
        hasUnreadUpdate: unread,
        unreadSummary: summary,
        updatedAt: now,
      })
      .where(eq(personProjectMemberships.personId, person.id))
      .run();
  }

  const note = db.select().from(vaultNotes).where(eq(vaultNotes.path, person.notePath)).get();
  if (note && !note.releaseFilePath) {
    const nextContent = note.content
      .replace(/^unread:\s*(true|false)$/m, `unread: ${unread}`)
      .replace(/- \*\*状态标记\*\*：.*/, (line) =>
        unread
          ? line.replace("⚪ 已阅", "🔵 有新信息待查阅")
          : line.replace("🔵 有新信息待查阅", "⚪ 已阅"),
      );
    if (nextContent !== note.content) {
      db.update(vaultNotes)
        .set({ content: nextContent, updatedAt: now })
        .where(eq(vaultNotes.path, note.path))
        .run();
      writeDiskNote(note.path, nextContent);
    }
  }
}

export function markPersonRead(personIdOrSlug: string): PersonProfile | null {
  const person = findPersonRow(personIdOrSlug);
  if (!person) return null;
  setPersonReadState(person, false, null);
  return db.select().from(peopleProfiles).where(eq(peopleProfiles.id, person.id)).get() ?? null;
}

export function markAllPeopleRead(projectId?: string): { clearedCount: number } {
  const all = db.select().from(peopleProfiles).all();
  let clearedCount = 0;
  for (const p of all) {
    if (!p.hasUnreadUpdate) continue;
    if (
      projectId &&
      !p.linkedProjects.some((lp) => lp.projectId === projectId || lp.projectCode === projectId)
    ) {
      continue;
    }
    setPersonReadState(p, false, null, projectId);
    clearedCount++;
  }
  return { clearedCount };
}

function expandSearchTerms(rawQuery: string): string[] {
  const cleaned = rawQuery.replace(/\[\[|\]\]/g, " ").trim();
  if (!cleaned) return [];

  const tokens = cleaned
    .split(/[\s,，、；;]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const expanded = new Set<string>(tokens);

  for (const token of tokens) {
    for (const g of CANGTING_HANDBOOK.glossary) {
      const variants = [g.term, ...g.asrVariants];
      if (variants.some((v) => v.includes(token) || token.includes(v))) {
        for (const v of variants) {
          expanded.add(v);
        }
      }
    }
  }
  return [...expanded];
}

function buildSnippet(content: string, matchLineIndex: number): string {
  const lines = content.split("\n");
  const start = Math.max(0, matchLineIndex - 1);
  const end = Math.min(lines.length, matchLineIndex + 2);
  return lines.slice(start, end).join("\n").trim().slice(0, 320);
}

export function searchVault(params: {
  query: string;
  projectId?: string;
  category?: "all" | "notes" | "materials" | "people";
  limit?: number;
}): VaultSearchHit[] {
  return queryScopedVaultIndex(params).hits;
}

function checkRawOwnerDraftSectionPolicy(
  candidateText: string,
  vault: KnowledgeVault,
): { passed: boolean; violations: string[] } {
  const sections = candidateText.split(/(?=^###\s+)/m);
  const ownerChunks = sections.filter(
    (s) =>
      s.includes("audienceType`: `owner`") ||
      s.includes("`owner`") ||
      /邱主任/.test(s.slice(0, 80)),
  );
  if (ownerChunks.length === 0) {
    return { passed: true, violations: [] };
  }

  const pseudoDrafts: IsolatedDraftItem[] = ownerChunks.map((chunk, i) => {
    const fenceMatch = /```text\n([\s\S]*?)```/.exec(chunk);
    const content = fenceMatch?.[1] ?? chunk;
    return {
      id: `raw-owner-check-${i}`,
      audienceType: "owner",
      recipient: "邱主任（砚湖水库运行中心）",
      channel: "wechat",
      title: chunk.split("\n")[0]?.replace(/^#+\s*/, "") ?? "业主草稿",
      purpose: "红线编辑校验",
      content,
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    };
  });

  const audit = verifyDraftsAgainstPolicy({
    drafts: pseudoDrafts,
    stakeholderProtocol: vault.stakeholderProtocol,
    truthReconciliation: vault.truthReconciliation,
  });
  return { passed: audit.passed, violations: audit.allViolations };
}

export function applyVaultPatch(params: ApplyVaultPatchParams): ApplyVaultPatchResult {
  if (params.structuredPatch) return sqlite.transaction(() => applyPatch(params)).immediate();
  return applyPatch(params);
}
function applyPatch(params: ApplyVaultPatchParams): ApplyVaultPatchResult {
  const normalizedPath = normalizeVaultPath(params.notePath);
  const project = db.select().from(projects).where(eq(projects.id, params.projectId)).get();
  if (!project) {
    return {
      ok: false,
      policyBlocked: false,
      violations: [],
      error: `项目不存在：${params.projectId}`,
      affectedPeople: [],
    };
  }

  const existingNote = db
    .select()
    .from(vaultNotes)
    .where(eq(vaultNotes.path, normalizedPath))
    .get();
  const latestVault = getLatestCompletedVault(params.projectId);
  const affectedPeople: ChatPersonAlertChange[] = [];

  // 1. Handle structuredPatch first (atomic Policy Verifier gate + KnowledgeVault sync)
  if (params.structuredPatch) {
    if (!latestVault) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "当前项目暂无已完成整理的 KnowledgeVault 快照，无法执行结构化纠错。",
        affectedPeople: [],
      };
    }

    const nextVault: KnowledgeVault = structuredClone(latestVault);
    const sp = params.structuredPatch;

    if (sp.updateDraft) {
      const change = sp.updateDraft;
      const draft = nextVault.isolatedDrafts.drafts.find((d) => d.id === change.draftIdOrRecipient);
      const blocked = (reason: string) => ({
        ok: false,
        policyBlocked: true,
        error: reason,
        affectedPeople: [],
        violations: [reason],
      });
      if (
        !draft ||
        !existingNote ||
        existingNote.projectId !== params.projectId ||
        existingNote.frozen ||
        existingNote.moduleKey !== "progress" ||
        typeof change.newContent !== "string" ||
        Object.keys(sp).length !== 1 ||
        params.newText !== undefined ||
        params.oldText !== undefined
      )
        return blocked("请先对当前项目、收件人和正文重新审核");
      const audit = reviewDraft(
        latestVault,
        {
          projectId: params.projectId,
          draftId: draft.id,
          recipient: draft.recipient,
          audienceType: draft.audienceType,
          content: change.newContent,
          title: change.newTitle ?? draft.title,
          recheck: change.recheck,
        },
        typeof change.credential === "string" ? change.credential : "",
      );
      if (!audit.passed)
        return { ...blocked(audit.violations.join("；")), violations: audit.violations };
      if (
        existingNote.manualOverride &&
        existingNote.content.includes("## 分口径隔离沟通草稿") &&
        !existingNote.content.includes(draft.content)
      )
        return blocked("人工稿已修改，请先重新比较");
      draft.content = change.newContent;
      draft.editVersion = crypto.randomUUID();
      draft.invalidReason = undefined;
      draft.policyCheck = {
        passed: true,
        checkedRules: audit.checkedRules,
        violationsFound: [],
        autoRevised: false,
      };
    }

    let resolvedParamMeta: ApplyVaultPatchResult["resolvedParam"];
    let confirmedParamRecordText: string | null = null;

    if (sp.resolveMissingParam) {
      const kw = (
        typeof sp.resolveMissingParam === "string"
          ? sp.resolveMissingParam
          : sp.resolveMissingParam.paramName
      ).trim();
      const confirmedValue =
        typeof sp.resolveMissingParam === "object"
          ? sp.resolveMissingParam.confirmedValue?.trim()
          : undefined;
      const id = typeof sp.resolveMissingParam === "object" ? sp.resolveMissingParam.id : undefined;
      const matches = nextVault.techBoundary.missingParameters.filter((m) =>
        id
          ? m.id === id && m.paramName === kw
          : m.paramName === kw ||
            (!attentionEnabled(params.projectId) && kw.length > 0 && m.paramName.includes(kw)),
      );
      if (matches.length !== 1)
        return {
          ok: false,
          policyBlocked: false,
          violations: [],
          affectedPeople: [],
          error: "参数已变化或重名，请刷新",
        };
      const matchedItem = matches[0];
      if (matchedItem) {
        resolvedParamMeta = {
          paramName: matchedItem.paramName,
          whyCritical: matchedItem.whyCritical,
          askWhom: matchedItem.askWhom,
          blockingStep: matchedItem.blockingStep,
          confirmedValue,
        };
      }
      nextVault.techBoundary.missingParameters = nextVault.techBoundary.missingParameters.filter(
        (m) => m.id !== matchedItem.id,
      );
      if (confirmedValue) {
        const stamp = new Date().toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        });
        confirmedParamRecordText = `- [${stamp}] 已确认参数「${matchedItem?.paramName ?? kw}」：${confirmedValue}`;
      }
    }

    if (sp.upsertMissingParam) {
      const p = sp.upsertMissingParam;
      const existingIdx = nextVault.techBoundary.missingParameters.findIndex((m) =>
        p.id ? m.id === p.id : m.paramName === p.paramName,
      );
      const original = p.id
        ? db
            .select()
            .from(agentRuns)
            .where(eq(agentRuns.projectId, params.projectId))
            .orderBy(desc(agentRuns.createdAt))
            .all()
            .flatMap((run) => run.vaultSnapshot?.techBoundary.missingParameters ?? [])
            .find((m) => m.id === p.id && m.paramName === p.paramName)
        : undefined;
      if (p.id && !original)
        return {
          ok: false,
          policyBlocked: false,
          violations: [],
          affectedPeople: [],
          error: "原参数不存在",
        };
      const item = original ?? {
        id:
          existingIdx >= 0
            ? (nextVault.techBoundary.missingParameters[existingIdx]?.id ?? `miss-${Date.now()}`)
            : (p.id ?? `miss-${crypto.randomUUID().slice(0, 6)}`),
        paramName: p.paramName,
        whyCritical: p.whyCritical,
        askWhom: p.askWhom,
        blockingStep: p.blockingStep,
        evidence:
          existingIdx >= 0
            ? (nextVault.techBoundary.missingParameters[existingIdx]?.evidence ?? [])
            : [],
      };
      if (existingIdx >= 0) {
        nextVault.techBoundary.missingParameters[existingIdx] = item;
      } else {
        nextVault.techBoundary.missingParameters.push(item);
      }
    }

    if (sp.updateProjectStage) {
      nextVault.truthReconciliation.projectStage = sp.updateProjectStage;
    }

    if (sp.updateBudgetStatus) {
      nextVault.truthReconciliation.budgetStatus = sp.updateBudgetStatus;
    }

    if (sp.updatePerson) {
      const ident = resolveCanonicalPersonIdentity(sp.updatePerson.nameOrSlug);
      const st = nextVault.stakeholderProtocol.stakeholders.find(
        (s) => resolveCanonicalPersonIdentity(s.name).id === ident.id,
      );
      if (st) {
        if (sp.updatePerson.stance) st.stance = sp.updatePerson.stance;
        if (sp.updatePerson.addConcern && !st.coreConcerns.includes(sp.updatePerson.addConcern)) {
          st.coreConcerns.push(sp.updatePerson.addConcern);
        }
      }
      if (sp.updatePerson.addRedline) {
        const targetAudience =
          st?.roleType === "owner_decision" || st?.roleType === "owner_ops"
            ? "owner"
            : st?.roleType === "channel_partner"
              ? "channel_partner"
              : "all";
        nextVault.stakeholderProtocol.communicationRedlines.push({
          id: `red-patch-${crypto.randomUUID().slice(0, 6)}`,
          targetAudience,
          rule: sp.updatePerson.addRedline,
          mustNotMention: [],
          mustDo: [],
          reason: params.reason,
          severity: "high",
          evidence: [],
        });
      }
    }

    const paramId =
      typeof sp.resolveMissingParam === "object"
        ? sp.resolveMissingParam.id
        : sp.upsertMissingParam?.id;
    const marker = ` · 参数编号 ${paramId}`;
    if (
      paramId &&
      (!existingNote ||
        existingNote.projectId !== params.projectId ||
        (existingNote.moduleKey ??
          inferModuleKeyFromPath(existingNote.path, existingNote.category)) !== "background" ||
        existingNote.frozen ||
        (sp.upsertMissingParam &&
          !existingNote.content.split("\n").some((line) => line.endsWith(marker))))
    )
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        affectedPeople: [],
        error: "参数基线已变化",
      };
    if (paramId && attentionEnabled(params.projectId))
      invalidateDrafts(nextVault, [
        resolvedParamMeta?.paramName ?? sp.upsertMissingParam?.paramName ?? "",
      ]);
    const { diffSummary, changeMap } = computeVaultDiff(latestVault, nextVault);
    const runId = `run-patch-${crypto.randomUUID().slice(0, 8)}`;
    const now = Date.now();

    db.insert(agentRuns)
      .values({
        id: runId,
        projectId: params.projectId,
        status: "completed",
        triggerReason: `${params.source === "agent_patch" ? "Agent 对话纠错" : "手动修订"}：${params.reason}`,
        modelName: params.source,
        traceEvents: [
          {
            type: "stage",
            stage: "patch",
            title: "Vault 精准修订并生成新进度快照",
            status: "done",
            detail: params.reason,
            timestamp: now,
          },
        ],
        diffSummary,
        vaultSnapshot: nextVault,
        policyViolationsIntercepted: 0,
        durationMs: 0,
        createdAt: now,
      })
      .run();

    persistVaultCards({
      projectId: params.projectId,
      runId,
      vault: nextVault,
      changeMap,
    });

    if (sp.updateDraft && existingNote) {
      const original = latestVault.isolatedDrafts.drafts.find(
        (d) => d.id === sp.updateDraft?.draftIdOrRecipient,
      );
      const old = original?.content;
      const start = existingNote.content.indexOf(
        `### ${original?.title}（受众：${original?.recipient}｜`,
      );
      const end = existingNote.content.indexOf("\n##", start + 1);
      const section = existingNote.content.slice(start, end < 0 ? undefined : end);
      const next =
        start >= 0 && old && section.includes(old)
          ? existingNote.content.replace(section, () =>
              section.replace(old, () => sp.updateDraft?.newContent ?? ""),
            )
          : existingNote.content;
      reviseBlock(existingNote, next, params.reason);
      return {
        ok: true,
        policyBlocked: false,
        violations: [],
        affectedPeople: [],
        note: getVaultNote(normalizedPath) ?? undefined,
      };
    }
    if (paramId && existingNote) {
      const content = sp.upsertMissingParam
        ? existingNote.content
            .split("\n")
            .filter((line) => !line.endsWith(marker))
            .join("\n")
        : `${existingNote.content}\n${(confirmedParamRecordText ?? `已确认参数 ${resolvedParamMeta?.paramName}`).replace(/[\r\n]/g, " ")}${marker}`;
      reviseBlock(existingNote, content, params.reason);
      db.update(structuredFacts)
        .set({ supersededByFactId: sp.upsertMissingParam ? null : runId })
        .where(
          and(
            eq(structuredFacts.id, paramId),
            eq(structuredFacts.projectId, params.projectId),
            eq(structuredFacts.category, "missing_param"),
          ),
        )
        .run();
      return {
        ok: true,
        policyBlocked: false,
        violations: [],
        affectedPeople: [],
        note: getVaultNote(normalizedPath) ?? undefined,
        resolvedParam: resolvedParamMeta,
      };
    }
    const materials = db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, params.projectId))
      .orderBy(asc(sourceMaterials.sortOrder))
      .all();

    const syncRes = syncObsidianVaultFromRun({
      project,
      materials,
      vault: nextVault,
      previousVault: latestVault,
      source: "agent_ingest",
      resetVault: false,
    });

    if (confirmedParamRecordText) {
      const bgPath = `${projectVaultFolder(project)}/01-项目背景与边界.md`;
      const bgRow = db.select().from(vaultNotes).where(eq(vaultNotes.path, bgPath)).get();
      if (bgRow) {
        const nextBg = bgRow.content.includes(MANUAL_ANNOTATION_MARKER)
          ? `${bgRow.content.trim()}\n${confirmedParamRecordText}\n`
          : `${bgRow.content.trim()}\n\n${MANUAL_ANNOTATION_MARKER}\n${confirmedParamRecordText}\n`;
        db.update(vaultNotes)
          .set({ content: nextBg, updatedAt: Date.now() })
          .where(eq(vaultNotes.path, bgPath))
          .run();
        writeDiskNote(bgPath, nextBg);
      }
    }

    // If caller didn't also supply raw text edit, return target note + revision now
    if (!params.newText && !params.oldText) {
      const targetNote =
        getVaultNote(normalizedPath) ??
        getVaultNote(syncRes.updatedNotes[0]?.notePath ?? normalizedPath);
      const rev = db
        .select()
        .from(vaultRevisions)
        .where(eq(vaultRevisions.notePath, targetNote?.path ?? normalizedPath))
        .orderBy(desc(vaultRevisions.createdAt))
        .get();
      return {
        ok: true,
        policyBlocked: false,
        violations: [],
        note: targetNote ?? undefined,
        revision: rev,
        affectedPeople: syncRes.affectedPeople,
        resolvedParam: resolvedParamMeta,
      };
    }

    affectedPeople.push(...syncRes.affectedPeople);
  }

  // 2. Raw Markdown text edit
  if (!existingNote && !params.structuredPatch) {
    return {
      ok: false,
      policyBlocked: false,
      violations: [],
      error: `未找到 Vault 文件：${normalizedPath}`,
      affectedPeople: [],
    };
  }

  const baseNote =
    db.select().from(vaultNotes).where(eq(vaultNotes.path, normalizedPath)).get() ?? existingNote;
  if (!baseNote) {
    return {
      ok: false,
      policyBlocked: false,
      violations: [],
      error: `未找到 Vault 文件：${normalizedPath}`,
      affectedPeople: [],
    };
  }

  const operation = params.operation ?? "replace_text";
  let nextContent = baseNote.content;

  if (operation === "replace_text") {
    if (!params.oldText || params.newText === undefined) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "replace_text 操作必须同时提供 oldText 和 newText。",
        affectedPeople: [],
      };
    }
    if (!baseNote.content.includes(params.oldText)) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "未在文件中找到完全匹配的 oldText，请先调用 vault_read 查看最新原文后再精确替换。",
        affectedPeople: [],
      };
    }
    nextContent = baseNote.content.replace(params.oldText, params.newText);
  } else if (operation === "append_section") {
    const addition = params.newText?.trim() ?? "";
    if (!addition) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "append_section 操作的 newText 不能为空。",
        affectedPeople: [],
      };
    }
    const heading = params.heading?.trim();
    if (heading && baseNote.content.includes(heading)) {
      nextContent = baseNote.content.replace(heading, `${heading}\n${addition}`);
    } else {
      const header = heading ?? MANUAL_ANNOTATION_MARKER;
      nextContent = baseNote.content.includes(header)
        ? `${baseNote.content.trim()}\n- ${addition}\n`
        : `${baseNote.content.trim()}\n\n${header}\n- ${addition}\n`;
    }
  } else if (operation === "overwrite_full") {
    if (params.newText === undefined) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "overwrite_full 操作必须提供 newText。",
        affectedPeople: [],
      };
    }
    nextContent = params.newText;
  }

  // Deterministic guardrail if editing owner draft text directly in 02-项目进展与快照.md
  if (latestVault && normalizedPath.endsWith("02-项目进展与快照.md")) {
    const draftSection = (text: string) =>
      text.match(/## 分口径隔离沟通草稿[\s\S]*?(?=\n## |$)/)?.[0];
    if (draftSection(nextContent) !== draftSection(baseNote.content))
      return {
        ok: false,
        policyBlocked: true,
        violations: ["请在发消息页审核后保存草稿"],
        affectedPeople: [],
      };
    const check = checkRawOwnerDraftSectionPolicy(nextContent, latestVault);
    if (!check.passed) {
      return {
        ok: false,
        policyBlocked: true,
        violations: check.violations,
        error: "口径红线自检拦截：修改后的业主草稿区块触发业务红线，未写入文件。",
        affectedPeople: [],
      };
    }
  }

  const now = Date.now();
  const nextVersion = baseNote.version + 1;
  const wikilinks = extractWikilinks(nextContent);
  db.update(vaultNotes)
    .set({
      content: nextContent,
      wikilinks,
      manualOverride: true,
      contentHash: sha256Hex(nextContent),
      releaseFilePath: null,
      publishedRevisionId: null,
      version: nextVersion,
      updatedAt: now,
    })
    .where(eq(vaultNotes.path, normalizedPath))
    .run();
  writeDiskNote(normalizedPath, nextContent);

  const revision: VaultRevisionRow = {
    id: `rev-${crypto.randomUUID().slice(0, 10)}`,
    revisionId: null,
    notePath: normalizedPath,
    projectId: baseNote.projectId,
    source: params.source,
    summary: params.reason,
    contentHash: sha256Hex(nextContent),
    beforeExcerpt: (params.oldText ?? baseNote.content).slice(0, 260),
    afterExcerpt: (params.newText ?? nextContent).slice(0, 260),
    excerptOnly: true,
    createdAt: now,
  };
  db.insert(vaultRevisions).values(revision).run();

  if (baseNote.projectId) {
    try {
      indexProjectDerivedData(baseNote.projectId);
    } catch {}
  }

  if (params.source === "agent_patch") {
    const targets = new Set<string>(wikilinks);
    if (baseNote.personId) {
      const p = db
        .select()
        .from(peopleProfiles)
        .where(eq(peopleProfiles.id, baseNote.personId))
        .get();
      if (p) targets.add(p.name);
    }
    for (const target of targets) {
      const pRow = findPersonRow(target);
      if (!pRow) continue;
      setPersonReadState(pRow, true, `Agent 修订了「${baseNote.title}」：${params.reason}`);
      if (!affectedPeople.some((ap) => ap.personId === pRow.id)) {
        affectedPeople.push({
          personId: pRow.id,
          name: pRow.name,
          hasUnreadUpdate: true,
          hasRedlineAlert: pRow.hasRedlineAlert,
          summary: `Agent 修订：${params.reason}`,
        });
      }
    }
  }

  const updatedNote = getVaultNote(normalizedPath) ?? undefined;
  return {
    ok: true,
    policyBlocked: false,
    violations: [],
    note: updatedNote,
    revision,
    affectedPeople,
  };
}

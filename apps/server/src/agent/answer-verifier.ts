import type {
  ChatCitationItem,
  HarnessAnswerPart,
  HarnessAnswerV1,
  HarnessClaimItem,
  HarnessClaimKind,
  HarnessEvidenceItem,
  KnownHarnessAnswerPart,
} from "@cangting/shared";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  archiveJobDecisions,
  archivePlanItems,
  peopleProfiles,
  projects,
  vaultPublishRevisions,
} from "../db/schema.js";
import { readMaterialSegmentContext, resolveScopedEvidence } from "../vault/derived-index.js";
import { getProjectCurrentRevisionId } from "../vault/publish-service.js";
import { CANGTING_HANDBOOK, verifyDraftsAgainstPolicy } from "./cangting-skill.js";
import { type BoundTurnScope, getHarnessFeatureFlag } from "./harness-flags.js";

const KNOWN_PART_TYPES = new Set([
  "markdown",
  "change",
  "task",
  "risk",
  "timeline",
  "evidence",
  "confirmation",
]);

const CROSS_PROJECT_NOISE_WORDS = ["望桐桥", "7号墩", "七号墩", "北洄河", "CT-26110"];

const POSITIVE_COMMITMENT_PATTERNS = [
  /已答应/,
  /已经答应/,
  /我方答应/,
  /答应周三/,
  /承诺清理/,
  /已承诺/,
  /保证清干净/,
  /保证能清/,
  /保证完成/,
  /100%清干净/,
  /确保清干净/,
  /已成交/,
  /已经成交/,
  /已批准报价/,
  /报价已批/,
  /确认周三交付/,
  /周三交付/,
  /已接单/,
  /研发已确认能做/,
  /研发已拒绝/,
];

const NEGATION_PREFIX_RE =
  /(?:未|没有|没|尚未|暂未|暂不|暂不能|不能|不可|并未|并非|不是|未找到|无|禁止)/;

export interface DraftEvidenceCandidate {
  id?: string;
  materialId: string;
  quote: string;
  segmentId?: string | null;
  startOffset?: number;
  endOffset?: number;
  occurrenceIndex?: number;
  speaker?: string | null;
  occurredAt?: string | null;
  paragraphIndex?: number;
  sheetName?: string;
  cellRef?: string;
}

export interface DraftClaimCandidate {
  id?: string;
  kind: HarnessClaimKind;
  projectId?: string;
  evidenceIds: string[];
  factId?: string | null;
  auditId?: string | null;
  text: string;
  amountValue?: number | null;
  amountUnit?: string | null;
  amountCurrency?: string | null;
  amountBasis?: string | null;
}

export interface DraftHarnessAnswerInput {
  evidences: DraftEvidenceCandidate[];
  claims: DraftClaimCandidate[];
  parts: HarnessAnswerPart[];
  searchStatus?: "complete" | "not_found" | "budget_truncated" | "source_unavailable" | "offline";
  nextCursor?: string | null;
  includePendingConfirmations?: boolean;
}

export function isSafeWhitelistedUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (/^(?:javascript|data|vbscript|file|blob|about):/i.test(trimmed)) {
    return false;
  }
  if (
    trimmed.startsWith("#") ||
    trimmed.startsWith("/projects/") ||
    trimmed.startsWith("/people/")
  ) {
    return true;
  }
  return false;
}

export function sanitizeHarnessInlineText(rawInput: string): string {
  let out = rawInput;
  out = out.replace(/<script[\s\S]*?<\/script>/gi, "");
  out = out.replace(/<style[\s\S]*?<\/style>/gi, "");
  out = out.replace(/<iframe[\s\S]*?<\/iframe>/gi, "");
  out = out.replace(/<\/?[a-zA-Z!][^>]*>/g, "");
  out = out.replace(/\bon[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_full, label: string, url: string) => {
    const cleanLabel = label.trim();
    if (/确认变更|批准发布|确认覆盖|立即外发/.test(cleanLabel)) {
      return cleanLabel;
    }
    if (isSafeWhitelistedUrl(url)) {
      return `[${cleanLabel}](${url.trim()})`;
    }
    return cleanLabel;
  });
  out = out.replace(/(?:javascript|data|vbscript|file):[^\s)]+/gi, "[已拦截链接]");
  return out.trim();
}

export interface ParsedAmountSpec {
  value: number;
  unit: string;
  currency: string;
  basis: "estimate" | "limit" | "general";
}

export function parseIntegerAmountSpec(
  text: string,
  explicitBasis?: string | null,
): ParsedAmountSpec | null {
  const match = text.match(/([+-]?\d+)\s*(万|元|千|亿)(?:元|人民币|RMB|CNY)?/i);
  if (!match || !match[1] || !match[2]) {
    return null;
  }
  const value = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(value)) {
    return null;
  }
  let currency = "CNY";
  if (/USD|美元|\$/i.test(text)) {
    currency = "USD";
  } else if (/EUR|欧元|€/i.test(text)) {
    currency = "EUR";
  }
  const basisSource = `${explicitBasis ?? ""} ${text}`;
  let basis: ParsedAmountSpec["basis"] = "general";
  if (/上限|封顶|最高/.test(basisSource)) {
    basis = "limit";
  } else if (/原估|初估|估算|先按.*估|预估/.test(basisSource)) {
    basis = "estimate";
  }
  return {
    value,
    unit: match[2],
    currency,
    basis,
  };
}

export function computeDeterministicAmountDelta(params: {
  beforeText: string;
  afterText: string;
  beforeBasis?: string | null;
  afterBasis?: string | null;
}): {
  deltaValue: number | null;
  deltaText: string | null;
  unit: string | null;
  basisNote: string | null;
} {
  const before = parseIntegerAmountSpec(params.beforeText, params.beforeBasis);
  const after = parseIntegerAmountSpec(params.afterText, params.afterBasis);
  if (!before || !after) {
    return { deltaValue: null, deltaText: null, unit: null, basisNote: null };
  }
  if (before.currency !== after.currency || before.unit !== after.unit) {
    return {
      deltaValue: null,
      deltaText: null,
      unit: after.unit,
      basisNote: "币种或金额单位不同，不自动折算差额",
    };
  }
  const diff = after.value - before.value;
  const sign = diff < 0 ? "−" : diff > 0 ? "+" : "";
  const deltaText = `${sign}${Math.abs(diff)} ${after.unit}`;
  let basisNote: string | null = null;
  if (
    (before.basis === "estimate" && after.basis === "limit") ||
    (before.basis === "limit" && after.basis === "estimate")
  ) {
    basisNote = "数值差，估算与上限口径不同";
  } else if (
    before.basis !== after.basis &&
    before.basis !== "general" &&
    after.basis !== "general"
  ) {
    basisNote = "数值差，前后金额口径不同";
  }
  return {
    deltaValue: diff,
    deltaText,
    unit: after.unit,
    basisNote,
  };
}

function isPatternNegatedInText(text: string, pattern: RegExp): boolean {
  const match = pattern.exec(text);
  if (!match || match.index === undefined) return false;
  const prefix = text.slice(Math.max(0, match.index - 8), match.index);
  return NEGATION_PREFIX_RE.test(prefix);
}

function isOurSideExplicitCommitmentQuote(ev: HarnessEvidenceItem, contextText: string): boolean {
  const speaker = ev.speaker ?? "";
  const isCustomer = /客户|业主|主任|甲方/.test(speaker);
  if (isCustomer) return false;
  const quoteAndCtx = `${ev.quote} ${contextText}`;
  if (/还没确认|尚未确认|未确认|不能保证|暂不能|希望|请.*回复|待评估/.test(quoteAndCtx)) {
    return false;
  }
  return /我方承诺|我方已答应|确认按期交付|合同已签|正式报价已批准/.test(ev.quote);
}

function checkCommitmentAndNegationGate(params: {
  claim: DraftClaimCandidate;
  linkedEvidences: HarnessEvidenceItem[];
  scope: BoundTurnScope;
}): { ok: true } | { ok: false; reason: string } {
  const { claim, linkedEvidences, scope } = params;
  const cleanText = claim.text.trim();

  if (/节省了\s*\d+|降价率|\d+(?:\.\d+)?%/.test(cleanText)) {
    if (!linkedEvidences.some((e) => e.quote.includes("%") || e.quote.includes("节省"))) {
      return {
        ok: false,
        reason: "禁止将估算与上限差额推导为节省金额或降价率百分比",
      };
    }
  }

  for (const pat of POSITIVE_COMMITMENT_PATTERNS) {
    if (pat.test(cleanText) && !isPatternNegatedInText(cleanText, pat)) {
      const hasExplicitSupport = linkedEvidences.some((ev) => {
        const ctxRes = ev.segmentId
          ? readMaterialSegmentContext({ scope, segmentId: ev.segmentId, before: 2, after: 2 })
          : null;
        const ctxBlob = ctxRes?.ok
          ? [...ctxRes.beforeSegments, ctxRes.target, ...ctxRes.afterSegments]
              .map((s) => s.text)
              .join(" ")
          : ev.quote;
        return isOurSideExplicitCommitmentQuote(ev, ctxBlob);
      });
      if (!hasExplicitSupport) {
        return {
          ok: false,
          reason: `断言「${cleanText}」缺少我方明确承诺或成交证据，禁止将客户请求或待确认状态推导为承诺`,
        };
      }
    }
  }

  const claimNumbers = cleanText.match(/\d+(?:\.\d+)?\s*(?:米|万|天|小时|吨|mm|cm)/g) ?? [];
  if (claimNumbers.length > 0 && !NEGATION_PREFIX_RE.test(cleanText)) {
    for (const numPhrase of claimNumbers) {
      const compactNum = numPhrase.replace(/\s+/g, "");
      let contradicted = false;
      let affirmedElsewhere = false;

      for (const ev of linkedEvidences) {
        const ctxRes = ev.segmentId
          ? readMaterialSegmentContext({ scope, segmentId: ev.segmentId, before: 2, after: 2 })
          : null;
        const windowTexts = ctxRes?.ok
          ? [...ctxRes.beforeSegments, ctxRes.target].map((s) => s.text.replace(/\s+/g, ""))
          : [ev.quote.replace(/\s+/g, "")];
        const joined = windowTexts.join(" ");
        const negRe = new RegExp(
          `(?:不是|并非|错了不是|而不是|非)${compactNum.replace(".", "\\.")}`,
        );
        if (negRe.test(joined)) {
          contradicted = true;
        } else if (ev.quote.replace(/\s+/g, "").includes(compactNum)) {
          affirmedElsewhere = true;
        }
      }

      if (contradicted && !affirmedElsewhere) {
        return {
          ok: false,
          reason: `上下文包含对「${numPhrase}」的明确前句否定，已拦截断章取义结论`,
        };
      }
    }
  }

  return { ok: true };
}

export function checkAudienceAndPolicyRedlines(params: {
  scope: BoundTurnScope;
  texts: string[];
}): string[] {
  const { scope, texts } = params;
  const combined = texts.join("\n");
  if (!combined.trim()) return [];

  const violations: string[] = [];
  const projectRow = db
    .select({ name: projects.name, code: projects.code })
    .from(projects)
    .where(eq(projects.id, scope.projectId))
    .get();

  for (const kw of CROSS_PROJECT_NOISE_WORDS) {
    if (combined.includes(kw) && !projectRow?.name.includes(kw) && !projectRow?.code.includes(kw)) {
      violations.push(`跨项目串台红线拦截：当前项目回答禁止混入「${kw}」`);
    }
  }

  const forbiddenOverpromisePhrases = [
    "16万打包清干净",
    "保证清干净",
    "一定能清干净",
    "一次性清理干净",
    "包过验收",
  ];
  for (const phrase of forbiddenOverpromisePhrases) {
    if (combined.includes(phrase)) {
      const idx = combined.indexOf(phrase);
      const prefix = combined.slice(Math.max(0, idx - 8), idx);
      if (!/(?:禁止|不可|不能|严禁|切勿|不得)/.test(prefix)) {
        violations.push(`触发产品能力红线禁词：「${phrase}」`);
      }
    }
  }

  if (scope.audience === "owner" || scope.audience === "channel_partner") {
    const draftAudit = verifyDraftsAgainstPolicy({
      drafts: [
        {
          id: "turn-answer-check",
          audienceType: scope.audience === "owner" ? "owner" : "channel_partner",
          recipient: scope.audience === "owner" ? "业主方" : "渠道方",
          channel: "wechat",
          title: "会话受众输出核验",
          purpose: "在线确定性受众红线核验",
          content: combined,
          policyCheck: {
            passed: true,
            checkedRules: [],
            violationsFound: [],
            autoRevised: false,
          },
        },
      ],
    });
    if (!draftAudit.passed) {
      violations.push(...draftAudit.allViolations);
    }

    if (
      scope.audience === "channel_partner" &&
      /整套照片|全套照片|全部原图|未脱敏照片/.test(combined)
    ) {
      if (!/(?:禁止|不能|不可|仅限脱敏|不发送)/.test(combined)) {
        violations.push("渠道口径红线拦截：禁止直接向渠道发送未脱敏整套现场照片");
      }
    }

    const projectPeople = db
      .select()
      .from(peopleProfiles)
      .all()
      .filter((p) => p.linkedProjects.some((lp) => lp.projectId === scope.projectId));

    for (const person of projectPeople) {
      if (
        (scope.audience === "owner" &&
          (person.roleType === "owner_decision" || person.roleType === "owner_ops")) ||
        (scope.audience === "channel_partner" && person.roleType === "channel_partner")
      ) {
        for (const forbidden of person.mustNotMention) {
          const term = forbidden.trim();
          if (term && combined.includes(term)) {
            violations.push(`触发干系人「${person.name}」禁提红线：「${term}」`);
          }
        }
      }
    }
  }

  return [...new Set(violations)];
}

export function buildServerPendingConfirmationParts(projectId: string): KnownHarnessAnswerPart[] {
  const currentRevision = getProjectCurrentRevisionId(projectId);
  const pendingRows = db
    .select()
    .from(archivePlanItems)
    .where(
      and(
        eq(archivePlanItems.projectId, projectId),
        eq(archivePlanItems.status, "pending_confirmation"),
      ),
    )
    .orderBy(asc(archivePlanItems.createdAt))
    .all();

  return pendingRows.map((row) => ({
    type: "confirmation" as const,
    taskId: row.taskId,
    itemId: row.id,
    baseRevision: currentRevision,
    summary: sanitizeHarnessInlineText(row.title),
    diffText: sanitizeHarnessInlineText(
      row.beforeValue || row.afterValue
        ? `${row.beforeValue ? `原值 ${row.beforeValue} → ` : ""}待确认 ${row.afterValue ?? row.summary}`
        : row.summary,
    ),
    allowedActions: ["confirm", "revise", "reject"],
    actionsDisabled: true,
    disabledReason: "首批仅展示待确认项，完整裁决与撤销将在 AH-05 开放",
  }));
}

function buildFallbackTextFromVerifiedParts(
  parts: HarnessAnswerPart[],
  claimsById: Map<string, HarnessClaimItem>,
): string {
  const lines: string[] = [];

  const formatCiteSuffix = (claimIds: string[] | undefined): string => {
    if (!claimIds || claimIds.length === 0) return "";
    const evIds = [...new Set(claimIds.flatMap((cid) => claimsById.get(cid)?.evidenceIds ?? []))];
    return evIds.length > 0 ? ` ${evIds.map((id) => `[${id}]`).join("")}` : "";
  };

  for (const rawPart of parts) {
    if (!KNOWN_PART_TYPES.has(rawPart.type)) {
      continue;
    }
    const part = rawPart as KnownHarnessAnswerPart;
    if (part.type === "markdown") {
      const prefix = part.isSuggestion ? "【建议】" : "";
      lines.push(`${prefix}${part.text}${formatCiteSuffix(part.claimIds)}`);
    } else if (part.type === "change") {
      const statusText =
        part.status === "pending_confirmation"
          ? "待确认"
          : part.status === "disputed"
            ? "存在冲突"
            : "已核实";
      const deltaSeg = part.deltaText ? `，差额 ${part.deltaText}` : "";
      const basisSeg = part.basisNote ? `（${part.basisNote}）` : "";
      lines.push(
        `${part.label}：${part.beforeText} → ${part.afterText}（${statusText}${deltaSeg}）${basisSeg}${formatCiteSuffix(part.claimIds)}`,
      );
    } else if (part.type === "task") {
      const due = part.dueText ? `${part.dueText}回复` : (part.title ?? "待跟进事项");
      const owner = part.ownerLabel?.trim() || "负责人未定";
      lines.push(
        `请求：${due.replace(/回复回复$/, "回复")} · ${owner}${formatCiteSuffix(part.claimIds)}`,
      );
    } else if (part.type === "risk") {
      const detail = part.detail ? `（${part.detail}）` : "";
      lines.push(`风险与缺口：${part.summary}${detail}${formatCiteSuffix(part.claimIds)}`);
    } else if (part.type === "timeline") {
      const itemsText = part.items
        .map((it) => {
          const tag = it.isInternalStatus
            ? `${it.label}（内部状态）`
            : it.timeText
              ? `${it.label} ${it.timeText}`
              : it.label;
          return `${tag}：${it.text}`;
        })
        .join(" → ");
      if (itemsText) {
        lines.push(`时间线：${itemsText}`);
      }
    } else if (part.type === "confirmation") {
      lines.push(`待确认变更：${part.summary}（${part.diffText}）`);
    }
  }

  return lines.filter(Boolean).join("\n").trim() || "当前范围内未找到已核实记录。";
}

export function evidencesToLegacyCitations(evidences: HarnessEvidenceItem[]): ChatCitationItem[] {
  return evidences.map((ev) => ({
    evidenceId: ev.id,
    segmentId: ev.segmentId ?? null,
    materialId: ev.materialId,
    materialTitle: ev.materialTitle,
    quote: ev.quote,
    speaker: ev.speaker ?? undefined,
    timestamp: ev.occurredAt ?? undefined,
    startOffset: ev.startOffset ?? undefined,
    endOffset: ev.endOffset ?? undefined,
    lineStart: ev.lineStart ?? undefined,
    paragraphIndex: ev.paragraphIndex ?? null,
    sheetName: ev.sheetName ?? null,
    cellRef: ev.cellRef ?? null,
  }));
}

export function applyRichAnswerFeatureFlag(answer: HarnessAnswerV1): HarnessAnswerV1 {
  const richEnabled = getHarnessFeatureFlag("ah03_rich_answer");
  return {
    ...answer,
    fallbackText: sanitizeHarnessInlineText(answer.fallbackText),
    richRenderEnabled: richEnabled,
  };
}

export function verifyAndFinalizeHarnessAnswer(params: {
  scope: BoundTurnScope;
  draft: DraftHarnessAnswerInput;
  isFinalAttempt?: boolean;
}):
  | {
      ok: true;
      answer: HarnessAnswerV1;
      strippedReasons: string[];
      redlineViolations: string[];
    }
  | {
      ok: false;
      reason: "redline_violation" | "empty_verified_claims";
      violations: string[];
      strippedReasons: string[];
    } {
  const { scope, draft, isFinalAttempt = false } = params;
  const strippedReasons: string[] = [];

  const draftEvIdToVerifiedId = new Map<string, string>();
  const verifiedEvidences: HarnessEvidenceItem[] = [];
  const dedupCoordToId = new Map<string, string>();

  for (let i = 0; i < draft.evidences.length; i++) {
    const cand = draft.evidences[i];
    if (!cand) continue;
    const rawDraftId = cand.id?.trim() || `draft_ev_${i + 1}`;
    const resolved = resolveScopedEvidence({
      scope,
      materialId: cand.materialId,
      quote: cand.quote,
      segmentId: cand.segmentId,
      startOffset: cand.startOffset,
      endOffset: cand.endOffset,
      occurrenceIndex: cand.occurrenceIndex,
      speaker: cand.speaker,
      occurredAt: cand.occurredAt,
      paragraphIndex: cand.paragraphIndex,
      sheetName: cand.sheetName,
      cellRef: cand.cellRef,
    });

    if (!resolved.ok) {
      strippedReasons.push(resolved.error);
      continue;
    }

    const coordKey = `${resolved.evidence.materialId}:${resolved.evidence.startOffset}:${resolved.evidence.endOffset}`;
    const existingId = dedupCoordToId.get(coordKey);
    if (existingId) {
      draftEvIdToVerifiedId.set(rawDraftId, existingId);
      continue;
    }

    const nextId = `e${verifiedEvidences.length + 1}`;
    const finalizedEv: HarnessEvidenceItem = {
      ...resolved.evidence,
      id: nextId,
    };
    verifiedEvidences.push(finalizedEv);
    dedupCoordToId.set(coordKey, nextId);
    draftEvIdToVerifiedId.set(rawDraftId, nextId);
  }

  const verifiedEvById = new Map(verifiedEvidences.map((e) => [e.id, e]));
  const draftClaimIdToVerifiedId = new Map<string, string>();
  const verifiedClaims: HarnessClaimItem[] = [];

  for (let i = 0; i < draft.claims.length; i++) {
    const cand = draft.claims[i];
    if (!cand) continue;
    const rawClaimId = cand.id?.trim() || `draft_claim_${i + 1}`;

    if (cand.projectId && cand.projectId !== scope.projectId) {
      strippedReasons.push(`结论越出本轮项目范围：${cand.projectId}`);
      continue;
    }

    const cleanText = sanitizeHarnessInlineText(cand.text);
    if (!cleanText) {
      continue;
    }

    const mappedEvIds = [
      ...new Set(
        cand.evidenceIds
          .map((id) => draftEvIdToVerifiedId.get(id))
          .filter((id): id is string => Boolean(id)),
      ),
    ];

    if (cand.kind === "audit" && scope.allowedMaterialIds) continue;
    if (cand.kind === "audit") {
      const auditId = cand.auditId?.trim();
      const validDecision = auditId
        ? db
            .select({ id: archiveJobDecisions.id })
            .from(archiveJobDecisions)
            .where(
              and(
                eq(archiveJobDecisions.id, auditId),
                eq(archiveJobDecisions.projectId, scope.projectId),
              ),
            )
            .get()
        : null;
      const validRev =
        !validDecision && auditId
          ? db
              .select({ id: vaultPublishRevisions.id })
              .from(vaultPublishRevisions)
              .where(
                and(
                  eq(vaultPublishRevisions.id, auditId),
                  eq(vaultPublishRevisions.projectId, scope.projectId),
                ),
              )
              .get()
          : null;
      if (!validDecision && !validRev) {
        strippedReasons.push(`审计记录引用无效或不属于当前项目：${auditId ?? "空"}`);
        continue;
      }
    } else if (cand.kind !== "suggestion" && mappedEvIds.length === 0) {
      strippedReasons.push(`结论缺少通过核验的原话证据：「${cleanText.slice(0, 36)}」`);
      continue;
    }

    const linkedEvidences = mappedEvIds
      .map((id) => verifiedEvById.get(id))
      .filter((e): e is HarnessEvidenceItem => Boolean(e));

    if (cand.kind !== "suggestion" && cand.kind !== "audit") {
      const gate = checkCommitmentAndNegationGate({
        claim: { ...cand, text: cleanText },
        linkedEvidences,
        scope,
      });
      if (!gate.ok) {
        strippedReasons.push(gate.reason);
        continue;
      }
    }

    const claimRedlines = checkAudienceAndPolicyRedlines({
      scope,
      texts: [cleanText],
    });
    if (claimRedlines.length > 0) {
      if (!isFinalAttempt) {
        return {
          ok: false,
          reason: "redline_violation",
          violations: claimRedlines,
          strippedReasons,
        };
      }
      strippedReasons.push(...claimRedlines);
      continue;
    }

    const parsedAmt = parseIntegerAmountSpec(cleanText, cand.amountBasis);
    const nextClaimId = `k${verifiedClaims.length + 1}`;
    verifiedClaims.push({
      id: nextClaimId,
      kind: cand.kind,
      projectId: scope.projectId,
      evidenceIds: cand.kind === "audit" ? [] : mappedEvIds,
      factId: cand.factId ?? null,
      auditId: cand.auditId ?? null,
      text: cleanText,
      amountValue: cand.amountValue ?? parsedAmt?.value ?? null,
      amountUnit: cand.amountUnit ?? parsedAmt?.unit ?? null,
      amountCurrency: cand.amountCurrency ?? parsedAmt?.currency ?? null,
      amountBasis: cand.amountBasis ?? parsedAmt?.basis ?? null,
    });
    draftClaimIdToVerifiedId.set(rawClaimId, nextClaimId);
  }

  const verifiedClaimById = new Map(verifiedClaims.map((c) => [c.id, c]));
  const mapClaimIds = (ids: string[] | undefined): string[] => {
    if (!ids) return [];
    return [
      ...new Set(
        ids.map((id) => draftClaimIdToVerifiedId.get(id)).filter((id): id is string => Boolean(id)),
      ),
    ];
  };

  const partTextsForRedline: string[] = [];
  for (const rawPart of draft.parts) {
    if (!KNOWN_PART_TYPES.has(rawPart.type)) continue;
    const p = rawPart as KnownHarnessAnswerPart;
    if (p.type === "markdown") partTextsForRedline.push(sanitizeHarnessInlineText(p.text));
    if (p.type === "change") {
      partTextsForRedline.push(
        sanitizeHarnessInlineText(`${p.label} ${p.beforeText} ${p.afterText}`),
      );
    }
    if (p.type === "risk") {
      partTextsForRedline.push(sanitizeHarnessInlineText(`${p.summary} ${p.detail ?? ""}`));
    }
    if (p.type === "task") {
      partTextsForRedline.push(sanitizeHarnessInlineText(`${p.title ?? ""} ${p.dueText ?? ""}`));
    }
    if (p.type === "timeline") {
      for (const it of p.items) {
        partTextsForRedline.push(sanitizeHarnessInlineText(`${it.label} ${it.text}`));
      }
    }
  }

  const partRedlines = checkAudienceAndPolicyRedlines({
    scope,
    texts: partTextsForRedline,
  });
  if (partRedlines.length > 0 && !isFinalAttempt) {
    return {
      ok: false,
      reason: "redline_violation",
      violations: partRedlines,
      strippedReasons,
    };
  }

  const finalizedParts: HarnessAnswerPart[] = [];

  for (const rawPart of draft.parts) {
    if (rawPart.type === "confirmation") {
      strippedReasons.push("已丢弃非服务端签发的伪造确认块");
      continue;
    }

    if (!KNOWN_PART_TYPES.has(rawPart.type)) {
      strippedReasons.push(`未知信息块类型「${rawPart.type}」已降级为核验文本`);
      continue;
    }

    const part = rawPart as KnownHarnessAnswerPart;

    if (part.type === "markdown") {
      const cleanText = sanitizeHarnessInlineText(part.text);
      if (!cleanText) continue;
      if (checkAudienceAndPolicyRedlines({ scope, texts: [cleanText] }).length > 0) {
        strippedReasons.push("已剥离触碰受众或跨项目红线的段落");
        continue;
      }
      const mappedClaims = mapClaimIds(part.claimIds);
      if (!part.isSuggestion && mappedClaims.length === 0) {
        continue;
      }
      const hasPositiveCommitment = POSITIVE_COMMITMENT_PATTERNS.some(
        (pat) => pat.test(cleanText) && !isPatternNegatedInText(cleanText, pat),
      );
      if (hasPositiveCommitment) {
        const claimEvs = mappedClaims
          .flatMap((cid) => verifiedClaimById.get(cid)?.evidenceIds ?? [])
          .map((eid) => verifiedEvById.get(eid))
          .filter((e): e is HarnessEvidenceItem => Boolean(e));
        const gate = checkCommitmentAndNegationGate({
          claim: { kind: "fact", evidenceIds: [], text: cleanText },
          linkedEvidences: claimEvs,
          scope,
        });
        if (!gate.ok) {
          strippedReasons.push(gate.reason);
          continue;
        }
      }
      finalizedParts.push({
        type: "markdown",
        text: cleanText,
        claimIds: mappedClaims,
        ...(part.isSuggestion ? { isSuggestion: true } : {}),
      });
      continue;
    }

    if (part.type === "change") {
      const mappedClaims = mapClaimIds(part.claimIds);
      if (mappedClaims.length === 0) continue;
      const beforeClean = sanitizeHarnessInlineText(part.beforeText);
      const afterClean = sanitizeHarnessInlineText(part.afterText);
      const labelClean = sanitizeHarnessInlineText(part.label);
      const fieldClean = sanitizeHarnessInlineText(part.field);
      if (
        checkAudienceAndPolicyRedlines({
          scope,
          texts: [`${labelClean} ${beforeClean} ${afterClean}`],
        }).length > 0
      ) {
        continue;
      }
      const linkedClaims = mappedClaims
        .map((cid) => verifiedClaimById.get(cid))
        .filter((c): c is HarnessClaimItem => Boolean(c));
      const beforeClaim = linkedClaims[0];
      const afterClaim = linkedClaims[1] ?? linkedClaims[0];
      const delta = computeDeterministicAmountDelta({
        beforeText: beforeClean,
        afterText: afterClean,
        beforeBasis: beforeClaim?.amountBasis,
        afterBasis: afterClaim?.amountBasis,
      });

      finalizedParts.push({
        type: "change",
        label: labelClean || "变更",
        field: fieldClean || "value",
        beforeText: beforeClean,
        afterText: afterClean,
        deltaText: delta.deltaText,
        unit: delta.unit ?? part.unit ?? null,
        basisNote: delta.basisNote,
        status: part.status,
        claimIds: mappedClaims,
      });
      continue;
    }

    if (part.type === "task") {
      const mappedClaims = mapClaimIds(part.claimIds);
      if (mappedClaims.length === 0) continue;
      const linkedEvs = mappedClaims
        .flatMap((cid) => verifiedClaimById.get(cid)?.evidenceIds ?? [])
        .map((eid) => verifiedEvById.get(eid))
        .filter((e): e is HarnessEvidenceItem => Boolean(e));
      const evTextBlob = linkedEvs.map((e) => `${e.quote} ${e.occurredAt ?? ""}`).join(" ");

      let verifiedDueAt = part.dueAt ? sanitizeHarnessInlineText(part.dueAt) : null;
      if (verifiedDueAt && !evTextBlob.includes(verifiedDueAt)) {
        verifiedDueAt = null;
      }

      let verifiedOwnerLabel = part.ownerLabel ? sanitizeHarnessInlineText(part.ownerLabel) : null;
      let verifiedOwnerId = part.ownerId ? sanitizeHarnessInlineText(part.ownerId) : null;
      if (verifiedOwnerLabel && !evTextBlob.includes(verifiedOwnerLabel)) {
        verifiedOwnerLabel = null;
        verifiedOwnerId = null;
      }
      if (!verifiedOwnerLabel) {
        verifiedOwnerId = null;
      }

      let verifiedStatus = part.status;
      if (
        (verifiedStatus === "confirmed" || verifiedStatus === "done") &&
        !linkedEvs.some((e) => isOurSideExplicitCommitmentQuote(e, e.quote))
      ) {
        verifiedStatus = "requested";
      }

      finalizedParts.push({
        type: "task",
        ...(part.title ? { title: sanitizeHarnessInlineText(part.title) } : {}),
        claimIds: mappedClaims,
        status: verifiedStatus,
        dueText: part.dueText ? sanitizeHarnessInlineText(part.dueText) : null,
        dueAt: verifiedDueAt,
        ownerId: verifiedOwnerId,
        ownerLabel: verifiedOwnerLabel,
      });
      continue;
    }

    if (part.type === "risk") {
      const summaryClean = sanitizeHarnessInlineText(part.summary);
      if (!summaryClean) continue;
      if (checkAudienceAndPolicyRedlines({ scope, texts: [summaryClean] }).length > 0) {
        continue;
      }
      const mappedClaims = mapClaimIds(part.claimIds);
      const allowsEmptyClaims =
        part.gapKind === "not_found" ||
        part.gapKind === "unverified" ||
        part.gapKind === "budget_truncated" ||
        part.gapKind === "source_unavailable" ||
        part.gapKind === "missing_param";
      if (!allowsEmptyClaims && mappedClaims.length === 0) {
        continue;
      }
      finalizedParts.push({
        type: "risk",
        summary: summaryClean,
        ...(part.gapKind ? { gapKind: part.gapKind } : {}),
        detail: part.detail ? sanitizeHarnessInlineText(part.detail) : null,
        claimIds: mappedClaims,
      });
      continue;
    }

    if (part.type === "timeline") {
      const validItems: Extract<KnownHarnessAnswerPart, { type: "timeline" }>["items"] = [];
      for (const item of part.items) {
        const mappedClaims = mapClaimIds(item.claimIds);
        if (mappedClaims.length === 0) continue;
        const cleanLabel = sanitizeHarnessInlineText(item.label);
        const cleanText = sanitizeHarnessInlineText(item.text);
        if (
          checkAudienceAndPolicyRedlines({
            scope,
            texts: [`${cleanLabel} ${cleanText}`],
          }).length > 0
        ) {
          continue;
        }
        const linkedEvs = mappedClaims
          .flatMap((cid) => verifiedClaimById.get(cid)?.evidenceIds ?? [])
          .map((eid) => verifiedEvById.get(eid))
          .filter((e): e is HarnessEvidenceItem => Boolean(e));
        const timeAllowedBlob = linkedEvs
          .map((e) => `${e.occurredAt ?? ""} ${e.quote} ${e.materialTitle}`)
          .join(" ");
        let verifiedTimeText = item.timeText ? sanitizeHarnessInlineText(item.timeText) : null;
        if (verifiedTimeText && !timeAllowedBlob.includes(verifiedTimeText)) {
          verifiedTimeText = null;
        }
        const isInternal =
          Boolean(item.isInternalStatus) || /研发|内部|技术评估/.test(`${cleanLabel} ${cleanText}`);
        if (
          isInternal &&
          verifiedTimeText &&
          !linkedEvs.some((e) => e.occurredAt === verifiedTimeText)
        ) {
          verifiedTimeText = null;
        }
        validItems.push({
          label: cleanLabel || "记录",
          timeText: verifiedTimeText,
          ...(isInternal ? { isInternalStatus: true } : {}),
          text: cleanText,
          claimIds: mappedClaims,
        });
      }
      if (validItems.length > 0) {
        finalizedParts.push({
          type: "timeline",
          items: validItems,
        });
      }
    }
  }

  const searchStatus = draft.searchStatus ?? "complete";

  if (
    verifiedClaims.length === 0 &&
    searchStatus === "complete" &&
    draft.claims.length > 0 &&
    !isFinalAttempt
  ) {
    return {
      ok: false,
      reason: "empty_verified_claims",
      violations: [],
      strippedReasons,
    };
  }

  const hasMarkdownOrContent = finalizedParts.some(
    (p) => p.type === "markdown" || p.type === "change" || p.type === "task" || p.type === "risk",
  );
  if (!hasMarkdownOrContent && verifiedClaims.length > 0) {
    finalizedParts.unshift({
      type: "markdown",
      text: verifiedClaims.map((c) => c.text).join(" "),
      claimIds: verifiedClaims.map((c) => c.id),
    });
  }

  const safeUserGapDetail =
    strippedReasons.length > 0
      ? `已自动剥离 ${strippedReasons.length} 处缺少逐字原话支撑或超出当前受众口径的内容`
      : null;

  if (strippedReasons.length > 0) {
    const alreadyHasUnverifiedGap = finalizedParts.some(
      (p) =>
        p.type === "risk" &&
        (p as Extract<KnownHarnessAnswerPart, { type: "risk" }>).gapKind === "unverified",
    );
    if (!alreadyHasUnverifiedGap) {
      finalizedParts.push({
        type: "risk",
        summary: "部分陈述未通过逐字证据或口径核验，已降级为待核实缺口",
        gapKind: "unverified",
        detail: safeUserGapDetail,
        claimIds: [],
      });
    }
  }

  if (verifiedClaims.length === 0 && finalizedParts.length === 0) {
    const gapKind =
      searchStatus === "source_unavailable"
        ? "source_unavailable"
        : searchStatus === "budget_truncated"
          ? "budget_truncated"
          : "not_found";
    const gapSummary =
      searchStatus === "source_unavailable"
        ? "部分原始材料校验失败（源不可用），无法核实对应原话"
        : searchStatus === "budget_truncated"
          ? "当前检索预算内尚未查完匹配消息，请缩小范围或继续翻页"
          : "当前获准材料与已发布记录中未找到相关原话，列为未知缺口";
    finalizedParts.push({
      type: "risk",
      summary: gapSummary,
      gapKind,
      detail: safeUserGapDetail,
      claimIds: [],
    });
  }

  if (verifiedEvidences.length > 0) {
    finalizedParts.push({
      type: "evidence",
      evidenceIds: verifiedEvidences.map((e) => e.id),
      totalCount: verifiedEvidences.length,
    });
  }

  if (
    !scope.allowedMaterialIds &&
    scope.audience === "internal" &&
    draft.includePendingConfirmations !== false
  ) {
    const serverConfirmations = buildServerPendingConfirmationParts(scope.projectId);
    for (const confPart of serverConfirmations) {
      finalizedParts.push(confPart);
    }
  }

  const fallbackText = buildFallbackTextFromVerifiedParts(finalizedParts, verifiedClaimById);
  const richRenderEnabled = getHarnessFeatureFlag("ah03_rich_answer");

  const answer: HarnessAnswerV1 = {
    schemaVersion: 1,
    conversationId: scope.conversationId,
    turnId: scope.turnId,
    scope: scope.scope,
    audience: scope.audience,
    searchStatus,
    nextCursor: draft.nextCursor ?? null,
    evidences: verifiedEvidences,
    claims: verifiedClaims,
    parts: finalizedParts,
    fallbackText,
    richRenderEnabled,
  };

  return {
    ok: true,
    answer,
    strippedReasons,
    redlineViolations: partRedlines,
  };
}

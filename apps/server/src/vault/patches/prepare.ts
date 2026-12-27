import crypto from "node:crypto";
import type { KnowledgeVault } from "@cangting/shared";
import { desc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { type VaultNoteRow, agentRuns } from "../../db/schema.js";
import { invalidateDrafts, reviewDraft } from "../draft-review.js";
import { attentionEnabled } from "../impact-planner.js";
import { resolveCanonicalPersonIdentity } from "../people/identity.js";
import { inferModuleKeyFromPath } from "../storage/paths.js";
import type {
  ApplyVaultPatchParams,
  ApplyVaultPatchResult,
  StructuredVaultPatch,
} from "./types.js";

export function prepareStructuredPatch(
  params: ApplyVaultPatchParams,
  sp: StructuredVaultPatch,
  latestVault: KnowledgeVault,
  existingNote: VaultNoteRow | undefined,
) {
  const nextVault: KnowledgeVault = structuredClone(latestVault);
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
      (existingNote.content.includes("## 分口径隔离沟通草稿") ||
        existingNote.content.includes("**沟通草稿（按对象分开）**")) &&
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

  return { nextVault, resolvedParamMeta, confirmedParamRecordText, paramId, marker };
}

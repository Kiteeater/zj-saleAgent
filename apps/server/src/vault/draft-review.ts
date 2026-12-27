import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type {
  DraftReview,
  DraftReviewInput,
  IsolatedDraftItem,
  KnowledgeVault,
} from "@cangting/shared";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  archivePlanItems,
  peopleProfiles,
  personProjectMemberships,
  structuredFacts,
} from "../db/schema.js";
import { verifyDraftsAgainstPolicy } from "./cangting-policy.js";
import { attentionEnabled } from "./impact-planner.js";

const secret = randomBytes(32);
const fields = [
  ["预算", /预算|报价|估价|上限|原估|\d+\s*万/],
  ["清理", /清理|清淤/],
  ["水深", /水深|测深/],
  ["现场风险", /缠绕|旧绳|现场风险/],
  ["查坝", /查坝/],
] as const;

const NEGATION_BEFORE_RE =
  /(?:还未|仍未|尚未|暂未|未曾|未获|尚未获|没有|并未|并非|不是|暂不|不做|不作|不会|不能|不可|不得|禁止|严禁|请勿|切勿|勿|不要|无权|绝不|未|没|不)[^，,。！？；\n]{0,12}$/;

const INQUIRY_CLAUSE_RE =
  /(?:是否|有没有|能否|可否|请问|批了没有|批复了吗|批准了吗|进展如何|什么进度|有没有批|可不可以|待确认|尚待确认|等待确认|待批复|等待批复|尚待批复|未确认|仍在确认)/;

const AFFIRMATIVE_APPROVAL_RE =
  /(?:(?:预算|金额|报价|经费|费用|上限|项目)[^，,。！？；\n]{0,12}(?:已|已经|正式|完成)(?:批复|批准|审批|通过)|(?:已|已经|正式)(?:批复|批准)\s*\d+(?:\.\d+)?\s*(?:万|元|亿)|(?:预算|报价)已获批)/;

const AFFIRMATIVE_AMOUNT_COMMITMENT_RE =
  /(?:正式承诺|对外承诺|我方承诺|承诺按|承诺执行|保证按|锁定金额|确认按此金额|按此金额执行|按该金额执行|按\s*\d+(?:\.\d+)?\s*(?:万|元|亿)[^，,。！？；\n]{0,8}(?:执行|报价|签约|结算)|承诺[^，,。！？；\n]{0,10}(?:金额|预算|报价|价格|\d+(?:\.\d+)?\s*(?:万|元|亿)))/;

const AFFIRMATIVE_PENDING_BUDGET_RE =
  /(?:(?:预算|上限|报价|金额)[^，,。！？；\n]{0,8}(?:定为|确定为|已定|为|按|批复|批准)\s*\d+(?:\.\d+)?\s*(?:万|元|亿)|按\s*\d+(?:\.\d+)?\s*(?:万|元|亿)[^，,。！？；\n]{0,8}(?:执行|报价|签约|结算)|按此金额执行|按该金额执行)/;

function splitDraftClauses(text: string): Array<{ clause: string; sentenceIsQuestion: boolean }> {
  const result: Array<{ clause: string; sentenceIsQuestion: boolean }> = [];
  const sentences = text
    .split(/(?<=[。！？?!\n])/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const sentence of sentences) {
    const sentenceIsQuestion = /[？?]\s*$/.test(sentence) || INQUIRY_CLAUSE_RE.test(sentence);
    const clauses = sentence
      .split(/[，,；;。！？?!\n]+/)
      .map((c) => c.trim())
      .filter(Boolean);
    for (const clause of clauses) {
      result.push({ clause, sentenceIsQuestion });
    }
  }
  return result;
}

function hasUnnegatedMatch(
  clauses: Array<{ clause: string; sentenceIsQuestion: boolean }>,
  pattern: RegExp,
  allowQuestionSentence: boolean,
): boolean {
  for (const { clause, sentenceIsQuestion } of clauses) {
    if (INQUIRY_CLAUSE_RE.test(clause)) continue;
    if (allowQuestionSentence && sentenceIsQuestion) continue;
    const match = pattern.exec(clause);
    if (!match || match.index === undefined) continue;
    const prefix = clause.slice(0, match.index);
    if (NEGATION_BEFORE_RE.test(prefix)) continue;
    const matchedText = match[0];
    const innerVerb = /(?:批复|批准|审批|通过|承诺|保证|执行|锁定|定为|确定为)/.exec(matchedText);
    if (innerVerb && innerVerb.index !== undefined) {
      const innerPrefix = clause.slice(0, match.index + innerVerb.index);
      if (NEGATION_BEFORE_RE.test(innerPrefix)) continue;
    }
    return true;
  }
  return false;
}

function dependencies(d: IsolatedDraftItem) {
  const text = [d.title, d.purpose, d.content].join("\n");
  return [
    ...new Set([
      ...(d.dependencies ?? []),
      ...fields.filter(([, pattern]) => pattern.test(text)).map(([field]) => field),
    ]),
  ];
}

export function invalidateDrafts(vault: KnowledgeVault, predicates: string[]) {
  if (!predicates.length) return;
  for (const d of vault.isolatedDrafts.drafts) {
    const deps = dependencies(d);
    const changed = fields.find(
      ([field, pattern]) =>
        field !== "查坝" && deps.includes(field) && predicates.some((p) => pattern.test(p)),
    );
    if (deps.length && !changed) continue;
    const line = d.content.split(/[。！？\n]/).find((l) => changed?.[1].test(l)) ?? d.title;
    d.invalidReason = changed
      ? `${changed[0]}依据已变，请重审「${line}」`
      : "缺少引用关系，请核对来源";
    d.dependencies = deps;
    d.dependencyVersion = randomUUID();
    d.policyCheck = {
      passed: false,
      checkedRules: [],
      autoRevised: false,
      violationsFound: [d.invalidReason],
    };
  }
}

export function reviewDraft(
  vault: KnowledgeVault | null,
  input: DraftReviewInput,
  token?: string,
): DraftReview {
  const deny = (reason: string): DraftReview => ({
    passed: false,
    checkedRules: [],
    violations: [reason],
  });
  const { projectId, draftId, recipient, audienceType, title, content } = input;
  const matches = vault?.isolatedDrafts.drafts.filter((d) => d.id === draftId) ?? [];
  const stored = matches[0];
  if (
    !vault ||
    matches.length !== 1 ||
    !stored ||
    stored.audienceType !== audienceType ||
    stored.recipient !== recipient ||
    stored.title !== title ||
    !content.trim()
  )
    return deny("草稿或收件人已变，请刷新");
  const pilot = attentionEnabled(projectId);
  const members = db
    .select()
    .from(personProjectMemberships)
    .innerJoin(peopleProfiles, eq(peopleProfiles.id, personProjectMemberships.personId))
    .where(eq(personProjectMemberships.projectId, projectId))
    .all()
    .filter(({ people_profiles: p }) =>
      stored.memberId
        ? p.id === stored.memberId
        : [p.name, ...p.aliases].some((n) => n && recipient.split(/[（(]/)[0].trim() === n),
    );
  const member = members[0];
  if ((pilot || stored.memberId || members.length) && (!member || members.length !== 1))
    return deny("收件人权限已变或身份不明确");
  if (member) {
    const role = member.person_project_memberships.roleType;
    if (
      audienceType === "owner"
        ? !role.startsWith("owner_")
        : audienceType === "channel_partner"
          ? role !== "channel_partner"
          : role !== "internal" && role !== "sales"
    )
      return deny("受众与成员权限不符");
  }
  if (
    member &&
    stored.memberId &&
    ![member.people_profiles.name, ...member.people_profiles.aliases].includes(
      recipient.split(/[（(]/)[0].trim(),
    )
  )
    return deny("收件人成员已变化");
  const draft = { ...stored, content };
  const deps = [...new Set([...dependencies(stored), ...dependencies(draft)])];
  const allProjectFacts = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, projectId))
    .all();
  const activeFacts = allProjectFacts.filter((f) => !f.supersededByFactId && !f.validUntil);
  const pendingPlanItems = db
    .select()
    .from(archivePlanItems)
    .where(
      and(
        eq(archivePlanItems.projectId, projectId),
        eq(archivePlanItems.status, "pending_confirmation"),
      ),
    )
    .all();
  const facts = allProjectFacts.filter(
    (f) =>
      deps.includes(f.id) ||
      fields.some(
        ([field, pattern]) => field !== "查坝" && deps.includes(field) && pattern.test(f.predicate),
      ),
  );
  const audit = verifyDraftsAgainstPolicy({
    drafts: [draft],
    stakeholderProtocol: vault.stakeholderProtocol,
    truthReconciliation: vault.truthReconciliation,
    forbidden: member?.people_profiles.mustNotMention,
  });
  const checkedRules = [...(audit.draftResults[0]?.checkedRules ?? [])];
  const violations = [...audit.allViolations];
  const draftClauses = splitDraftClauses(`${title}\n${content}`);

  const approvalFacts = activeFacts.filter(
    (f) =>
      f.status === "verified" &&
      /审批|批复|批准|预算/.test(`${f.predicate} ${f.title} ${f.statement} ${f.value}`),
  );
  const hasExplicitApprovedBudget = approvalFacts.some((f) => {
    const blob = `${f.value} ${f.statement}`;
    return (
      /(?:已|已经|正式|完成)(?:批复|批准|审批|获批)/.test(blob) &&
      !/(?:还未|仍未|尚未|暂未|未|还没)(?:批复|批准|审批|获批)/.test(blob)
    );
  });
  const hasUnapprovedBudget =
    !hasExplicitApprovedBudget &&
    approvalFacts.some((f) =>
      /(?:还未|仍未|尚未|暂未|未|还没)(?:批复|批准|审批|获批)/.test(`${f.value} ${f.statement}`),
    );
  if (hasUnapprovedBudget) {
    checkedRules.push("审批状态核验（未批复不得宣称已批复）");
    if (hasUnnegatedMatch(draftClauses, AFFIRMATIVE_APPROVAL_RE, false)) {
      violations.push("当前依据明确预算尚未批复，禁止对外宣称预算已批复或已批准");
    }
  }

  const amountBanFacts = activeFacts.filter(
    (f) =>
      f.status === "verified" &&
      (f.category === "redline_rule" ||
        /红线|禁令|口径|请勿|不得|禁止|严禁/.test(`${f.predicate} ${f.value} ${f.statement}`)) &&
      /(?:请勿|不得|禁止|严禁|不要|切勿)[^。！？\n]{0,12}(?:承诺|保证|确认|锁定|对外承诺)[^。！？\n]{0,12}(?:金额|预算|价格|报价|费用)/.test(
        `${f.value} ${f.statement}`,
      ),
  );
  if (amountBanFacts.length > 0 && audienceType !== "internal_rd") {
    checkedRules.push("项目禁令核验（请勿对外承诺金额）");
    if (hasUnnegatedMatch(draftClauses, AFFIRMATIVE_AMOUNT_COMMITMENT_RE, false)) {
      violations.push("当前依据包含禁令「请勿对外承诺金额」，禁止对外作出金额或按金额执行的承诺");
    }
  }

  const pendingBudgetItems = pendingPlanItems.filter(
    (item) =>
      item.waitReason === "budget_change" ||
      /预算|上限|原估|报价|金额/.test(
        `${item.title} ${item.summary} ${item.beforeValue ?? ""} ${item.afterValue ?? ""}`,
      ),
  );
  const pendingBudgetFacts = activeFacts.filter(
    (f) =>
      f.status === "pending" &&
      /预算|上限|原估|报价|金额/.test(`${f.predicate} ${f.title} ${f.value}`),
  );
  if (
    audienceType !== "internal_rd" &&
    (pendingBudgetItems.length > 0 || pendingBudgetFacts.length > 0)
  ) {
    checkedRules.push("待裁决变更核验（预算待确认期间禁止对外确认金额）");
    if (
      hasUnnegatedMatch(draftClauses, AFFIRMATIVE_PENDING_BUDGET_RE, true) ||
      hasUnnegatedMatch(draftClauses, AFFIRMATIVE_AMOUNT_COMMITMENT_RE, false)
    ) {
      violations.push("预算变更尚待裁决，暂不可对外确认或承诺预算金额");
    }
  }

  if (!checkedRules.length) violations.push("无有效规则，无法放行");
  if ((stored.invalidReason || (pilot && !deps.length)) && !input.recheck)
    violations.push(stored.invalidReason ?? "引用关系缺失，请核对来源后重审");
  if (deps.some((d) => d.startsWith("fact-") && !facts.some((f) => f.id === d)))
    violations.push("无法核对引用事实");
  if (facts.some((f) => f.supersededByFactId && deps.includes(f.id)))
    violations.push("引用事实已被替代");
  if (facts.some((f) => f.predicate.startsWith("业务原话/新上限") && f.status === "pending"))
    violations.push("预算仍待裁决，暂停使用报价");
  if (facts.some((f) => f.predicate.startsWith("业务原话/新上限") && f.status === "verified")) {
    const amounts = Array.from(`${title} ${content}`.matchAll(/(\d+(?:\.\d+)?)\s*万/g));
    if (
      amounts.some(
        (m) =>
          Number(m[1]) >
          Number.parseFloat(vault.truthReconciliation.budgetStatus.replace(/^上限\s*/, "")),
      )
    )
      violations.push("金额与当前上限不一致，请重算报价");
  }
  if (
    facts.some((f) => f.predicate === "业务原话/清理范围") &&
    /清理|清淤/.test(content) &&
    !/暂缓|暂停/.test(content)
  )
    violations.push("清理已暂缓，请调整原范围");
  const dedupViolations = [...new Set(violations)];
  const dedupCheckedRules = [...new Set(checkedRules)];
  if (dedupViolations.length)
    return { passed: false, checkedRules: dedupCheckedRules, violations: dedupViolations };
  const expiresAt = token ? Number(token.split(".")[0]) : Date.now() + 120000;
  const binding = [
    projectId,
    stored,
    content,
    pilot,
    member
      ? [
          member.person_project_memberships.id,
          member.person_project_memberships.roleType,
          member.people_profiles.name,
          member.people_profiles.mustNotMention,
        ]
      : null,
    dedupCheckedRules,
    vault.stakeholderProtocol.communicationRedlines.filter((r) =>
      dedupCheckedRules.includes(r.rule),
    ),
    facts.map((f) => [f.id, f.status, f.revisionId, f.supersededByFactId]),
    approvalFacts.map((f) => [f.id, f.status, f.value, f.revisionId]),
    amountBanFacts.map((f) => [f.id, f.status, f.value, f.revisionId]),
    pendingBudgetItems.map((i) => [i.id, i.status, i.waitReason, i.afterValue]),
    pendingBudgetFacts.map((f) => [f.id, f.status, f.value]),
    deps.includes("预算") ? vault.truthReconciliation.budgetStatus : null,
    expiresAt,
  ];
  const credential = `${expiresAt}.${createHmac("sha256", secret).update(JSON.stringify(binding)).digest("hex")}`;
  if (token !== undefined && (token !== credential || expiresAt <= Date.now()))
    return deny("校验已过期或依据变化，请重审");
  return {
    passed: true,
    checkedRules: dedupCheckedRules,
    violations: dedupViolations,
    credential,
    expiresAt,
  };
}

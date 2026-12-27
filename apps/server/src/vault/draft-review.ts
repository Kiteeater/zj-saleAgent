import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type {
  DraftReview,
  DraftReviewInput,
  IsolatedDraftItem,
  KnowledgeVault,
} from "@cangting/shared";
import { eq } from "drizzle-orm";
import { verifyDraftsAgainstPolicy } from "../agent/cangting-skill.js";
import { db } from "../db/index.js";
import { peopleProfiles, personProjectMemberships, structuredFacts } from "../db/schema.js";
import { attentionEnabled } from "./impact-planner.js";

const secret = randomBytes(32);
const fields = [
  ["预算", /预算|报价|估价|上限|原估|\d+\s*万/],
  ["清理", /清理|清淤/],
  ["水深", /水深|测深/],
  ["现场风险", /缠绕|旧绳|现场风险/],
  ["查坝", /查坝/],
] as const;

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
  const facts = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, projectId))
    .all()
    .filter(
      (f) =>
        deps.includes(f.id) ||
        fields.some(
          ([field, pattern]) =>
            field !== "查坝" && deps.includes(field) && pattern.test(f.predicate),
        ),
    );
  const audit = verifyDraftsAgainstPolicy({
    drafts: [draft],
    stakeholderProtocol: vault.stakeholderProtocol,
    truthReconciliation: vault.truthReconciliation,
    forbidden: member?.people_profiles.mustNotMention,
  });
  const checkedRules = audit.draftResults[0]?.checkedRules ?? [];
  const violations = [...audit.allViolations];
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
  if (violations.length) return { passed: false, checkedRules, violations };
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
    checkedRules,
    vault.stakeholderProtocol.communicationRedlines.filter((r) => checkedRules.includes(r.rule)),
    facts.map((f) => [f.id, f.status, f.revisionId, f.supersededByFactId]),
    deps.includes("预算") ? vault.truthReconciliation.budgetStatus : null,
    expiresAt,
  ];
  const credential = `${expiresAt}.${createHmac("sha256", secret).update(JSON.stringify(binding)).digest("hex")}`;
  if (token !== undefined && (token !== credential || expiresAt <= Date.now()))
    return deny("校验已过期或依据变化，请重审");
  return { passed: true, checkedRules, violations, credential, expiresAt };
}

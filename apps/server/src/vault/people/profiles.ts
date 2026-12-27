import type {
  IsolatedDraftItem,
  KnowledgeVault,
  PersonProfile,
  PersonProjectLink,
  PersonRoleType,
} from "@cangting/shared";
import type { MaterialRow, PersonProfileRow, ProjectRow } from "../../db/schema.js";
import { inferMaterialMetadata } from "../file-parser.js";
import { resolveCanonicalPersonIdentity } from "./identity.js";

export function getDraftsForPerson(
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

export function buildPersonProfilesForProject(params: {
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
              ? "业主现场负责人"
              : st.roleType === "channel_partner"
                ? "渠道代理"
                : "相关人员",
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
            ? "拜访后发来微信：周四短会不用到场、资料室旧图不能外发；且与 16 万旧预算有冲突"
            : "发来微信催办：周五中午前要分项估价，还附带催了望桐桥 7 号墩表格";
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
      stance: "守住产品边界，对业主和代理分开说话，先查清现场再报价",
      coreConcerns: [
        "周三下午前把精简资料清单发给邱主任（不提 16 万、不带公司介绍）",
        "周四前找研发确认机械爪能不能清缠绕物",
        "周五中午前给贺旭回分项估价，并把望桐桥 7 号墩表格单独处理",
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

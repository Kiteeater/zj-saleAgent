import type { CardDiffItem, KnowledgeCardType, KnowledgeVault } from "@cangting/shared";

function diffSets(
  oldItems: string[],
  newItems: string[],
  label: string,
): { added: string[]; removed: string[] } {
  const oldSet = new Set(oldItems.map((s) => s.trim()));
  const newSet = new Set(newItems.map((s) => s.trim()));
  const added = [...newSet].filter((x) => !oldSet.has(x)).map((x) => `新增${label}：${x}`);
  const removed = [...oldSet].filter((x) => !newSet.has(x)).map((x) => `已解除/移除${label}：${x}`);
  return { added, removed };
}

export function computeVaultDiff(
  previous: KnowledgeVault | null | undefined,
  current: KnowledgeVault,
): {
  diffSummary: CardDiffItem[];
  changeMap: Record<
    KnowledgeCardType,
    { changeType: "added" | "updated" | "resolved" | "unchanged"; summary: string }
  >;
} {
  if (!previous) {
    const initial: CardDiffItem[] = [
      {
        cardType: "truth_reconciliation",
        cardTitle: "项目现状与冲突",
        changeType: "added",
        summary: `首次整理完成：发现 ${current.truthReconciliation.conflicts.length} 处矛盾和 ${current.truthReconciliation.crossProjectNoise.length} 条其他项目串台`,
        details: current.truthReconciliation.conflicts.map((c) => `${c.field}：${c.newValue}`),
      },
      {
        cardType: "stakeholder_protocol",
        cardTitle: "相关人员与红线",
        changeType: "added",
        summary: `理清 ${current.stakeholderProtocol.stakeholders.length} 位相关人员和 ${current.stakeholderProtocol.communicationRedlines.length} 条沟通红线`,
        details: current.stakeholderProtocol.communicationRedlines.map((r) => r.rule),
      },
      {
        cardType: "tech_boundary",
        cardTitle: "技术边界与缺项",
        changeType: "added",
        summary: `理清 ${current.techBoundary.capabilityItems.length} 项技术边界，列出 ${current.techBoundary.missingParameters.length} 项还缺的参数`,
        details: current.techBoundary.missingParameters.map((m) => `待补参数：${m.paramName}`),
      },
      {
        cardType: "action_roadmap",
        cardTitle: "下一步待办",
        changeType: "added",
        summary: `排好 ${current.actionRoadmap.actions.length} 项按时间排序的待办`,
        details: current.actionRoadmap.actions.map((a) => `[${a.deadline}] ${a.title}`),
      },
      {
        cardType: "isolated_drafts",
        cardTitle: "沟通草稿",
        changeType: "added",
        summary: `按对象分开写了 ${current.isolatedDrafts.drafts.length} 份草稿，全部通过红线检查`,
        details: current.isolatedDrafts.drafts.map((d) => `${d.recipient}：${d.title}`),
      },
    ];

    const changeMap = Object.fromEntries(
      initial.map((item) => [
        item.cardType,
        { changeType: item.changeType, summary: item.summary },
      ]),
    ) as Record<
      KnowledgeCardType,
      { changeType: "added" | "updated" | "resolved" | "unchanged"; summary: string }
    >;

    return { diffSummary: initial, changeMap };
  }

  const diffSummary: CardDiffItem[] = [];

  // 1. Truth reconciliation diff
  {
    const details: string[] = [];
    if (previous.truthReconciliation.projectStage !== current.truthReconciliation.projectStage) {
      details.push(
        `阶段变更：${previous.truthReconciliation.projectStage} → ${current.truthReconciliation.projectStage}`,
      );
    }
    if (previous.truthReconciliation.budgetStatus !== current.truthReconciliation.budgetStatus) {
      details.push(`预算口径更新：${current.truthReconciliation.budgetStatus}`);
    }
    const confDiff = diffSets(
      previous.truthReconciliation.conflicts.map((c) => c.field),
      current.truthReconciliation.conflicts.map((c) => c.field),
      "冲突项",
    );
    details.push(...confDiff.added, ...confDiff.removed);
    const noiseDiff = diffSets(
      previous.truthReconciliation.crossProjectNoise.map((n) => n.title),
      current.truthReconciliation.crossProjectNoise.map((n) => n.title),
      "跨项目噪声",
    );
    details.push(...noiseDiff.added, ...noiseDiff.removed);

    const changed =
      details.length > 0 ||
      previous.truthReconciliation.summary !== current.truthReconciliation.summary;
    diffSummary.push({
      cardType: "truth_reconciliation",
      cardTitle: "项目现状与冲突",
      changeType: changed ? "updated" : "unchanged",
      summary: changed ? (details[0] ?? "项目现状和冲突记录已更新") : "现状与冲突没变化",
      details,
    });
  }

  // 2. Stakeholder & redlines diff
  {
    const details: string[] = [];
    const stDiff = diffSets(
      previous.stakeholderProtocol.stakeholders.map((s) => s.name),
      current.stakeholderProtocol.stakeholders.map((s) => s.name),
      "人员",
    );
    const rlDiff = diffSets(
      previous.stakeholderProtocol.communicationRedlines.map((r) => r.rule),
      current.stakeholderProtocol.communicationRedlines.map((r) => r.rule),
      "红线",
    );
    details.push(...stDiff.added, ...stDiff.removed, ...rlDiff.added, ...rlDiff.removed);
    const changed =
      details.length > 0 ||
      JSON.stringify(previous.stakeholderProtocol) !== JSON.stringify(current.stakeholderProtocol);
    diffSummary.push({
      cardType: "stakeholder_protocol",
      cardTitle: "相关人员与红线",
      changeType: changed ? "updated" : "unchanged",
      summary: changed ? (details[0] ?? "人员关注点或红线要求已更新") : "相关人员和红线没变化",
      details,
    });
  }

  // 3. Tech boundary & missing params diff
  {
    const details: string[] = [];
    const missDiff = diffSets(
      previous.techBoundary.missingParameters.map((m) => m.paramName),
      current.techBoundary.missingParameters.map((m) => m.paramName),
      "待补参数",
    );
    const capDiff = diffSets(
      previous.techBoundary.capabilityItems.map((c) => c.customerPhrase),
      current.techBoundary.capabilityItems.map((c) => c.customerPhrase),
      "边界项",
    );
    details.push(...missDiff.removed, ...missDiff.added, ...capDiff.added, ...capDiff.removed);

    const hasResolvedParam = missDiff.removed.length > 0 && missDiff.added.length === 0;
    const changed =
      details.length > 0 ||
      JSON.stringify(previous.techBoundary) !== JSON.stringify(current.techBoundary);

    diffSummary.push({
      cardType: "tech_boundary",
      cardTitle: "技术边界与缺项",
      changeType: !changed ? "unchanged" : hasResolvedParam ? "resolved" : "updated",
      summary: !changed ? "技术边界和缺项没变化" : (details[0] ?? "技术边界或参数状态已更新"),
      details,
    });
  }

  // 4. Action roadmap diff
  {
    const actDiff = diffSets(
      previous.actionRoadmap.actions.map((a) => a.title),
      current.actionRoadmap.actions.map((a) => a.title),
      "待办",
    );
    const details = [...actDiff.added, ...actDiff.removed];
    const changed =
      details.length > 0 ||
      JSON.stringify(previous.actionRoadmap) !== JSON.stringify(current.actionRoadmap);
    diffSummary.push({
      cardType: "action_roadmap",
      cardTitle: "下一步待办",
      changeType: changed ? "updated" : "unchanged",
      summary: changed ? (details[0] ?? "待办顺序或截止时间已更新") : "待办没变化",
      details,
    });
  }

  // 5. Isolated drafts diff
  {
    const details: string[] = [];
    const prevMap = new Map(previous.isolatedDrafts.drafts.map((d) => [d.recipient, d.content]));
    for (const d of current.isolatedDrafts.drafts) {
      const oldContent = prevMap.get(d.recipient);
      if (!oldContent) {
        details.push(`新增草稿：${d.recipient}（${d.title}）`);
      } else if (oldContent !== d.content) {
        details.push(`更新草稿：${d.recipient}（${d.title}）`);
      }
      if (d.policyCheck.autoRevised) {
        details.push(`红线检查后已自动修改：${d.recipient}`);
      }
    }
    const changed = details.length > 0;
    diffSummary.push({
      cardType: "isolated_drafts",
      cardTitle: "沟通草稿",
      changeType: changed ? "updated" : "unchanged",
      summary: changed ? (details[0] ?? "沟通草稿已按新信息更新") : "沟通草稿没变化",
      details,
    });
  }

  const changeMap = Object.fromEntries(
    diffSummary.map((item) => [
      item.cardType,
      { changeType: item.changeType, summary: item.summary },
    ]),
  ) as Record<
    KnowledgeCardType,
    { changeType: "added" | "updated" | "resolved" | "unchanged"; summary: string }
  >;

  return { diffSummary, changeMap };
}

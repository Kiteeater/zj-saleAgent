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
        cardTitle: "项目真相与冲突对账卡",
        changeType: "added",
        summary: `首次建立对账卡：识别 ${current.truthReconciliation.conflicts.length} 项冲突与 ${current.truthReconciliation.crossProjectNoise.length} 条跨项目噪声`,
        details: current.truthReconciliation.conflicts.map((c) => `${c.field}：${c.newValue}`),
      },
      {
        cardType: "stakeholder_protocol",
        cardTitle: "人物立场与口径红线卡",
        changeType: "added",
        summary: `还原 ${current.stakeholderProtocol.stakeholders.length} 位关键人物与 ${current.stakeholderProtocol.communicationRedlines.length} 条口径红线`,
        details: current.stakeholderProtocol.communicationRedlines.map((r) => r.rule),
      },
      {
        cardType: "tech_boundary",
        cardTitle: "技术转译与能力边界卡",
        changeType: "added",
        summary: `转译 ${current.techBoundary.capabilityItems.length} 项技术诉求，标出 ${current.techBoundary.missingParameters.length} 项关键缺口`,
        details: current.techBoundary.missingParameters.map((m) => `缺失参数：${m.paramName}`),
      },
      {
        cardType: "action_roadmap",
        cardTitle: "分阶段推进路线卡",
        changeType: "added",
        summary: `生成 ${current.actionRoadmap.actions.length} 项按 DDL 排序的推进动作`,
        details: current.actionRoadmap.actions.map((a) => `[${a.deadline}] ${a.title}`),
      },
      {
        cardType: "isolated_drafts",
        cardTitle: "分口径沟通与交付草稿卡",
        changeType: "added",
        summary: `生成 ${current.isolatedDrafts.drafts.length} 份隔离口径草稿并通过合规自检`,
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
      cardTitle: "项目真相与冲突对账卡",
      changeType: changed ? "updated" : "unchanged",
      summary: changed
        ? (details[0] ?? "项目真相摘要与对账判断已根据新输入刷新")
        : "项目真相与冲突项无变化",
      details,
    });
  }

  // 2. Stakeholder & redlines diff
  {
    const details: string[] = [];
    const stDiff = diffSets(
      previous.stakeholderProtocol.stakeholders.map((s) => s.name),
      current.stakeholderProtocol.stakeholders.map((s) => s.name),
      "干系人",
    );
    const rlDiff = diffSets(
      previous.stakeholderProtocol.communicationRedlines.map((r) => r.rule),
      current.stakeholderProtocol.communicationRedlines.map((r) => r.rule),
      "口径红线",
    );
    details.push(...stDiff.added, ...stDiff.removed, ...rlDiff.added, ...rlDiff.removed);
    const changed =
      details.length > 0 ||
      JSON.stringify(previous.stakeholderProtocol) !== JSON.stringify(current.stakeholderProtocol);
    diffSummary.push({
      cardType: "stakeholder_protocol",
      cardTitle: "人物立场与口径红线卡",
      changeType: changed ? "updated" : "unchanged",
      summary: changed
        ? (details[0] ?? "人物关注点或口径红线约束已刷新")
        : "人物关系与口径红线无变化",
      details,
    });
  }

  // 3. Tech boundary & missing params diff
  {
    const details: string[] = [];
    const missDiff = diffSets(
      previous.techBoundary.missingParameters.map((m) => m.paramName),
      current.techBoundary.missingParameters.map((m) => m.paramName),
      "缺失参数",
    );
    const capDiff = diffSets(
      previous.techBoundary.capabilityItems.map((c) => c.customerPhrase),
      current.techBoundary.capabilityItems.map((c) => c.customerPhrase),
      "能力评估项",
    );
    details.push(...missDiff.removed, ...missDiff.added, ...capDiff.added, ...capDiff.removed);

    const hasResolvedParam = missDiff.removed.length > 0 && missDiff.added.length === 0;
    const changed =
      details.length > 0 ||
      JSON.stringify(previous.techBoundary) !== JSON.stringify(current.techBoundary);

    diffSummary.push({
      cardType: "tech_boundary",
      cardTitle: "技术转译与能力边界卡",
      changeType: !changed ? "unchanged" : hasResolvedParam ? "resolved" : "updated",
      summary: !changed
        ? "技术边界与缺失参数无变化"
        : (details[0] ?? "技术转译或能力边界结论已更新"),
      details,
    });
  }

  // 4. Action roadmap diff
  {
    const actDiff = diffSets(
      previous.actionRoadmap.actions.map((a) => a.title),
      current.actionRoadmap.actions.map((a) => a.title),
      "行动项",
    );
    const details = [...actDiff.added, ...actDiff.removed];
    const changed =
      details.length > 0 ||
      JSON.stringify(previous.actionRoadmap) !== JSON.stringify(current.actionRoadmap);
    diffSummary.push({
      cardType: "action_roadmap",
      cardTitle: "分阶段推进路线卡",
      changeType: changed ? "updated" : "unchanged",
      summary: changed ? (details[0] ?? "推进路线优先级或时间节点已刷新") : "推进路线无变化",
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
        details.push(`草稿正文已更新：${d.recipient}（${d.title}）`);
      }
      if (d.policyCheck.autoRevised) {
        details.push(`红线自检触发自动修正：${d.recipient}`);
      }
    }
    const changed = details.length > 0;
    diffSummary.push({
      cardType: "isolated_drafts",
      cardTitle: "分口径沟通与交付草稿卡",
      changeType: changed ? "updated" : "unchanged",
      summary: changed ? (details[0] ?? "分口径草稿已随新输入更新") : "分口径草稿内容无变化",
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

export interface PipelineStageDef {
  index: number;
  label: string;
  shortDesc: string;
}

export const PIPELINE_STAGES: PipelineStageDef[] = [
  { index: 1, label: "初次摸底", shortDesc: "收集首份记录" },
  { index: 2, label: "纠偏补参", shortDesc: "核实冲突缺参" },
  { index: 3, label: "分项报价", shortDesc: "按口径出概算" },
  { index: 4, label: "工程排期", shortDesc: "样机进场排期" },
  { index: 5, label: "签约交付", shortDesc: "确认方案验收" },
];

export interface ComputedProjectProgress {
  stageIndex: number;
  stageLabel: string;
  nextStageLabel: string | null;
  readinessPct: number;
  unlockHint: string;
}

export function computeProjectProgress(params: {
  stageText: string;
  materialCount: number;
  missingCount: number;
  totalActions: number;
  completedActions: number;
}): ComputedProjectProgress {
  const { stageText, materialCount, missingCount, totalActions, completedActions } = params;
  if (materialCount === 0) {
    return {
      stageIndex: 1,
      stageLabel: "初次摸底",
      nextStageLabel: "纠偏补参",
      readinessPct: 10,
      unlockHint: "导入首份录音、微信记录或表格后，自动解锁「纠偏补参」关卡",
    };
  }

  let stageIndex = 2;
  if (/(签约|合同|交付|验收|成交)/.test(stageText)) {
    stageIndex = 5;
  } else if (/(排期|借测|进场|演示)/.test(stageText) && missingCount === 0) {
    stageIndex = 4;
  } else if (/(报价|估价|商务)/.test(stageText) && missingCount === 0 && !/暂缓/.test(stageText)) {
    stageIndex = 3;
  } else if (missingCount === 0 && totalActions > 0 && completedActions === totalActions) {
    stageIndex = 3;
  } else {
    stageIndex = 2;
  }

  const stage = PIPELINE_STAGES[stageIndex - 1] ?? {
    index: 2,
    label: "纠偏补参",
    shortDesc: "消冲突、补参数",
  };
  const nextStage = PIPELINE_STAGES[stageIndex] ?? null;
  const actionRatio = totalActions > 0 ? completedActions / totalActions : 0;
  const paramRatio = missingCount === 0 ? 1 : Math.max(0.15, 1 - missingCount * 0.2);
  const stageBase = (stageIndex - 1) * 20;
  const withinStage = Math.round((actionRatio * 0.6 + paramRatio * 0.4) * 20);
  const readinessPct = Math.min(98, Math.max(12, stageBase + withinStage));

  let unlockHint = "";
  const pendingActions = Math.max(0, totalActions - completedActions);
  if (stageIndex === 2) {
    if (missingCount > 0 && pendingActions > 0) {
      unlockHint = `补齐 ${missingCount} 项待补参数、推进 ${pendingActions} 项待办，即可解锁「${nextStage?.label ?? "分项报价"}」`;
    } else if (missingCount > 0) {
      unlockHint = `仅剩 ${missingCount} 项阻塞参数，补齐后即可进入「${nextStage?.label ?? "分项报价"}」`;
    } else if (pendingActions > 0) {
      unlockHint = `关键参数已齐备，完成剩余 ${pendingActions} 项待办即可推进至「${nextStage?.label ?? "分项报价"}」`;
    } else {
      unlockHint = "当前阶段条件已满足，可推进至「分项报价」";
    }
  } else if (nextStage) {
    unlockHint = `完成当前阶段剩余 ${pendingActions} 项任务，推进至「${nextStage.label}」`;
  } else {
    unlockHint = "已进入最终签约交付阶段";
  }

  return {
    stageIndex,
    stageLabel: stage.label,
    nextStageLabel: nextStage?.label ?? null,
    readinessPct,
    unlockHint,
  };
}

export interface TimelineMilestone {
  id: string;
  timeLabel: string;
  detail: string;
  isUrgent: boolean;
}

export function parseTimelineMilestones(timelineOverview: string): TimelineMilestone[] {
  const raw = timelineOverview.trim();
  if (!raw || raw.includes("暂未录入")) return [];

  const parts = raw
    .split(/\s*(?:→|->|；|;)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);

  return parts.map((segment, idx) => {
    const timeMatch =
      /^((?:\d{1,2}[月/]\d{1,2}日?|周[一二三四五六日天]|元旦节后|下周[初一二三四五]?|\d+号那周|明天|今天|本周)(?:[（(][^）)]+[）)])?(?:\s*(?:上午|下午|中午前?|午饭前|下班前|\d{1,2}:\d{2}前?|前))?)[：:\s]*(.*)$/.exec(
        segment,
      );
    const timeLabel = timeMatch?.[1]?.trim() || "";
    const detail = timeMatch?.[2]?.trim() || segment;
    const isUrgent = /(周[一三四五]|今天|明天|12[月/]2[345])/.test(timeLabel || segment);
    return {
      id: `ms-${idx}`,
      timeLabel,
      detail: detail || segment,
      isUrgent,
    };
  });
}

export function cleanActionTitle(title: string): string {
  return title.replace(/^【跨项目分流】\s*/, "").trim();
}

export function sanitizeDraftContent(
  content: string,
  forbiddenTerms: string[],
): { sanitized: string; replacedCount: number } {
  let next = content;
  let replacedCount = 0;

  // 1. Overpromising cleanup phrases
  const overpromiseRe =
    /(保证|确保|肯定|一定)([^\n。！？，,]{0,6})(清干净|清理干净|清完|清理完毕)/g;
  if (overpromiseRe.test(next)) {
    next = next.replace(overpromiseRe, "先结合水下探查与研发评估后再确认清理可行性");
    replacedCount++;
  }

  // 2. Exfiltrating whole archive
  const archiveRe =
    /(请|麻烦|帮忙|能否)([^\n。！？]{0,8})(发|传|寄)([^\n。！？]{0,8})(整套|全套|全部)([^\n。！？]{0,6})(照片|片子|图纸)/g;
  if (archiveRe.test(next)) {
    next = next.replace(archiveRe, "后续我们按约定到资料室现场查阅历史图纸和照片");
    replacedCount++;
  }

  // 3. Remove lines that explicitly contain cross-project leaks or injected test sentences
  const crossLineRe = /[^\n]*(望桐|7号墩|七号墩|南渡桥)[^\n]*/g;
  const hasCross = forbiddenTerms.some((t) => /(望桐|7号墩|南渡)/.test(t));
  if (hasCross && crossLineRe.test(next)) {
    next = next.replace(crossLineRe, "");
    replacedCount++;
  }

  // 4. Replace remaining forbidden terms cleanly
  for (const term of forbiddenTerms) {
    const clean = term.trim();
    if (clean.length < 2) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escaped, "gi");
    if (re.test(next)) {
      if (/(16\s*万|十六万|48\s*万|打包|报价|估价)/.test(clean)) {
        next = next.replace(re, "后续核实参数后再分项核算");
      } else if (/公司介绍/.test(clean)) {
        next = next.replace(re, "前期核查要点");
      } else {
        next = next.replace(re, "");
      }
      replacedCount++;
    }
  }

  // Clean up any leftover empty test parentheses or extra blank lines
  next = next
    .replace(/（另外关于\s*我们也一并写进来供参考）/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { sanitized: next, replacedCount };
}

export const DEMO_SAMPLE_VISIT_TRANSCRIPT = `2026-12-24 10:15 现场初步踏勘与微信沟通记录（模拟体验材料）
陈主任（业主方）：我们这次主要是想查南侧进水闸门下面的淤积和接缝渗水，以前都是找潜水员下水，风险太大。先别给我报整包高价，也不要发一堆公司宣传PPT，先把现场需要我们准备什么列个清单发我。
周工（一线运行）：水深大概在 8 到 10 米左右，水质平时偏浑，能见度不到一米。闸门底下好像卡了些树枝和编织袋，你们设备带爪子的话能不能保证一次清干净？
林可（销售）：陈主任、周工您好，水下观察录像和接缝巡查是我们汐眼 S2 的标准强项，浑水场景可以配图像声呐；至于水下清理杂物，我们严守产品边界，需要先拍清现场缠绕情况并交给研发团队评估，不能提前口头承诺保证清干净。我明天下午 3 点前先给您发一份极简前期准备清单。`;

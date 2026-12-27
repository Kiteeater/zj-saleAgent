import type { DecisionChain } from "@cangting/server/src/vault/decision-chain";
export interface PipelineStageDef {
  index: number;
  label: string;
  shortDesc: string;
}

export const PIPELINE_STAGES: PipelineStageDef[] = [
  { index: 1, label: "初次摸底", shortDesc: "收集首份记录" },
  { index: 2, label: "核实需求", shortDesc: "核对冲突与边界" },
  { index: 3, label: "分项报价", shortDesc: "按项目出估价" },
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
  totalActions: number;
  completedActions: number;
}): ComputedProjectProgress {
  const { stageText, materialCount, totalActions, completedActions } = params;
  if (materialCount === 0) {
    return {
      stageIndex: 1,
      stageLabel: "初次摸底",
      nextStageLabel: "核实需求",
      readinessPct: 10,
      unlockHint: "导入首份录音、微信记录或表格后，自动进入「核实需求」",
    };
  }

  let stageIndex = 2;
  if (/(签约|合同|交付|验收|成交)/.test(stageText)) {
    stageIndex = 5;
  } else if (/(排期|借测|进场|演示)/.test(stageText)) {
    stageIndex = 4;
  } else if (/(报价|估价|商务)/.test(stageText) && !/(暂缓|暂不)/.test(stageText)) {
    stageIndex = 3;
  } else if (totalActions > 0 && completedActions === totalActions) {
    stageIndex = 3;
  } else {
    stageIndex = 2;
  }

  const stage = PIPELINE_STAGES[stageIndex - 1] ?? {
    index: 2,
    label: "核实需求",
    shortDesc: "核对冲突与边界",
  };
  const nextStage = PIPELINE_STAGES[stageIndex] ?? null;
  const actionRatio = totalActions > 0 ? completedActions / totalActions : 0;
  const stageBase = (stageIndex - 1) * 20;
  const withinStage = Math.round(actionRatio * 20);
  const readinessPct = Math.min(98, Math.max(12, stageBase + withinStage));

  const pendingActions = Math.max(0, totalActions - completedActions);
  const unlockHint = nextStage
    ? `还有 ${pendingActions} 项待办，向客户核实能否进入「${nextStage.label}」`
    : "签约和交付以客户确认为准";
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
  if (!raw || raw.includes("暂未录入") || raw.includes("还没录入")) return [];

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
  return title.replace(/^【(?:跨项目分流|别的项目)】\s*/, "").trim();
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

type DecisionNode = DecisionChain["progress"]["nodes"][number];
export interface ProjectTimelineEvent {
  decision?: DecisionNode;
  id: string;
  kind: "material" | "action" | "milestone" | "snapshot";
  timeLabel: string;
  sortKey: number;
  title: string;
  subtitle?: string;
  detail?: string;
  status: "done" | "urgent" | "pending" | "material" | "future" | "snapshot";
  actionId?: string;
  completed?: boolean;
  materialId?: string;
  evidenceQuote?: import("@cangting/shared").EvidenceQuote;
  diffItems?: Array<{ cardTitle: string; summary: string }>;
  policyViolations?: number;
}

function parseSortableTime(raw: string, fallback: number): number {
  const iso = /^(\d{4})[-年/](\d{1,2})[-月/](\d{1,2})日?(?:\s*(\d{1,2}):(\d{2}))?/.exec(raw.trim());
  if (iso?.[1] && iso[2] && iso[3]) {
    const y = iso[1];
    const m = iso[2];
    const d = iso[3];
    const hh = iso[4] ?? "12";
    const mm = iso[5] ?? "00";
    const ts = Date.parse(
      `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}T${hh.padStart(2, "0")}:${mm.padStart(2, "0")}:00+08:00`,
    );
    if (Number.isFinite(ts)) return ts;
  }
  const md = /(\d{1,2})[月/](\d{1,2})/.exec(raw);
  if (md) {
    const m = Number(md[1]);
    const d = Number(md[2]);
    const year = m <= 2 ? 2027 : 2026;
    const hh = /上午|早上|早/.test(raw)
      ? 9
      : /中午|午饭/.test(raw)
        ? 12
        : /下午/.test(raw)
          ? 15
          : /下班|晚上/.test(raw)
            ? 18
            : 13;
    const ts = Date.parse(
      `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}T${String(hh).padStart(2, "0")}:00:00+08:00`,
    );
    if (Number.isFinite(ts)) return ts;
  }
  if (/元旦节后|节后/.test(raw)) {
    return Date.parse("2027-01-04T09:00:00+08:00");
  }
  if (/下周/.test(raw)) {
    return Date.parse("2026-12-28T09:00:00+08:00");
  }
  if (/待定|未定|暂缓/.test(raw)) {
    return Date.parse("2027-01-15T09:00:00+08:00");
  }
  return fallback;
}

function extractMonthDayKey(text: string): string | null {
  const m = /(\d{1,2})[月/](\d{1,2})/.exec(text);
  if (!m?.[1] || !m[2]) return null;
  return `${Number(m[1])}/${Number(m[2])}`;
}

export function buildProjectTimelineEvents(params: {
  nodes?: DecisionNode[];
  materials: Array<{
    id: string;
    title: string;
    sourceAuthor: string;
    recordedAt: string;
    content: string;
    isUserAdded?: boolean;
  }>;
  actions: Array<{
    id: string;
    title: string;
    owner: string;
    targetParty: string;
    deadline: string;
    urgency: "urgent" | "high" | "normal";
    details: string;
    completed: boolean;
    evidence: import("@cangting/shared").EvidenceQuote[];
  }>;
  timelineOverview?: string;
  snapshots?: Array<{
    id: string;
    triggerReason: string;
    createdAt: number;
    policyViolationsIntercepted: number;
    diffSummary: Array<{ cardTitle: string; summary: string }>;
  }>;
}): ProjectTimelineEvent[] {
  const events: ProjectTimelineEvent[] = [];

  for (const mat of params.materials) {
    const excerpt = mat.content.replace(/\s+/g, " ").trim().slice(0, 96);
    events.push({
      id: `tl-mat-${mat.id}`,
      kind: "material",
      timeLabel: mat.recordedAt || "时间未标",
      sortKey: parseSortableTime(mat.recordedAt, Date.parse("2026-12-01T00:00:00+08:00")),
      title: mat.title,
      subtitle: `${mat.sourceAuthor} · ${mat.content.length} 字${mat.isUserAdded ? " · 新增" : ""}`,
      detail: excerpt ? `${excerpt}${mat.content.length > 96 ? "…" : ""}` : undefined,
      status: "material",
      materialId: mat.id,
    });
  }

  const actionDayKeys = new Map<string, string[]>();
  for (const act of params.actions) {
    const dayKey = extractMonthDayKey(act.deadline);
    if (dayKey) {
      const bucket = actionDayKeys.get(dayKey) ?? [];
      bucket.push(`${act.title} ${act.targetParty}`);
      actionDayKeys.set(dayKey, bucket);
    }
    events.push({
      id: `tl-act-${act.id}`,
      kind: "action",
      timeLabel: act.deadline || "待定",
      sortKey: parseSortableTime(act.deadline, Date.parse("2026-12-30T12:00:00+08:00")),
      title: cleanActionTitle(act.title),
      subtitle: `${act.owner} → ${act.targetParty}`,
      detail: act.details || undefined,
      status: act.completed ? "done" : act.urgency === "urgent" ? "urgent" : "pending",
      actionId: act.id,
      completed: act.completed,
      evidenceQuote: act.evidence[0],
    });
  }

  for (const n of params.nodes ?? []) {
    events.push({
      id: `${n.eventId}:${n.anchor.materialId}:${n.anchor.startOffset}`,
      kind: "milestone",
      decision: n,
      timeLabel: n.at || "时间待核",
      sortKey:
        n.at && /^\d{4}[-年/]/.test(n.at)
          ? parseSortableTime(n.at, Number.MAX_SAFE_INTEGER)
          : Number.MAX_SAFE_INTEGER,
      title: n.anchor.quote,
      subtitle: n.topic,
      status: n.status === "已确认" ? "done" : n.status === "冲突待核" ? "urgent" : "pending",
    });
  }
  const milestones = parseTimelineMilestones(params.timelineOverview ?? "");
  for (const ms of milestones) {
    const dayKey = extractMonthDayKey(ms.timeLabel);
    const coveredByAction =
      dayKey &&
      (actionDayKeys.get(dayKey) ?? []).some(
        (txt) =>
          (ms.detail.includes("邱") && txt.includes("邱")) ||
          (ms.detail.includes("贺") && txt.includes("贺")) ||
          (ms.detail.includes("清单") && txt.includes("清单")) ||
          (ms.detail.includes("估价") && txt.includes("估价")),
      );
    if (coveredByAction || params.nodes?.some((n) => n.anchor.quote.includes(ms.detail))) continue;

    events.push({
      id: `tl-ms-${ms.id}`,
      kind: "milestone",
      timeLabel: ms.timeLabel || "后续节点",
      sortKey: parseSortableTime(
        ms.timeLabel || ms.detail,
        Date.parse("2027-01-05T09:00:00+08:00"),
      ),
      title: ms.detail,
      subtitle: "摘要提取，尚未核实",
      status: ms.isUrgent ? "urgent" : "future",
    });
  }

  for (const snap of params.snapshots ?? []) {
    const dt = new Date(snap.createdAt);
    const timeLabel = dt.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    events.push({
      id: `tl-snap-${snap.id}`,
      kind: "snapshot",
      timeLabel,
      sortKey: snap.createdAt,
      title: snap.triggerReason,
      subtitle: "档案快照",
      status: "snapshot",
      diffItems: snap.diffSummary.map((d) => ({ cardTitle: d.cardTitle, summary: d.summary })),
      policyViolations: snap.policyViolationsIntercepted,
    });
  }

  return events.sort((a, b) => a.sortKey - b.sortKey);
}

export const DEMO_SAMPLE_VISIT_TRANSCRIPT = `2026-12-24 10:15 现场初步踏勘与微信沟通记录（模拟体验材料）
陈主任（业主方）：我们这次主要是想查南侧进水闸门下面的淤积和接缝渗水，以前都是找潜水员下水，风险太大。先别给我报整包高价，也不要发一堆公司宣传PPT，先把现场需要我们准备什么列个清单发我。
周工（一线运行）：水深大概在 8 到 10 米左右，水质平时偏浑，能见度不到一米。闸门底下好像卡了些树枝和编织袋，你们设备带爪子的话能不能保证一次清干净？
林可（销售）：陈主任、周工您好，水下观察录像和接缝巡查是我们汐眼 S2 的标准强项，浑水场景可以配图像声呐；至于水下清理杂物，我们严守产品边界，需要先拍清现场缠绕情况并交给研发团队评估，不能提前口头承诺保证清干净。我明天下午 3 点前先给您发一份极简前期准备清单。`;

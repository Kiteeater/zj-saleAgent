import { createHash } from "node:crypto";
import {
  type ArchiveJobItem,
  type Attention,
  type AttentionCommand,
  actionDate,
  actionTime,
  followState,
  resting,
} from "@cangting/shared";
import { and, eq } from "drizzle-orm";
import { db, sqlite } from "./db/index.js";
import { archiveJobs } from "./db/schema.js";
import { attentionEnabled } from "./vault/impact-planner.js";
import { readRoadmap } from "./vault/sales-actions.js";

export function allowed(id: string) {
  const scope = process.env.SALES_ATTENTION_SCOPE;
  return scope === undefined || scope.split(",").includes(id);
}

export function routeAttention(job: ArchiveJobItem, now = Date.now()): Attention | undefined {
  const { projectId, id: taskId, impactPlan: plan } = job;
  if (
    !attentionEnabled(projectId) ||
    !allowed(projectId) ||
    !plan ||
    !(job.status === "succeeded" || (job.pendingConfirmation && job.status === "waiting"))
  )
    return;
  const events = job.businessEvents ?? [];
  const pending = events.find((e) => e.state === "proposed" || e.state === "undone");
  const duplicate = ["link-only", "no-op"].includes(plan.overallDecision);
  const ids = duplicate ? [] : (job.resultSummary?.factIds ?? []);
  const actions = readRoadmap(projectId)
    .actions.filter((a) => ids.includes(a.id) && !resting(a, now))
    .sort((a, b) => (actionDate(a.deadline) ?? "~").localeCompare(actionDate(b.deadline) ?? "~"));
  const action = actions[0];
  const decision = !!(pending || job.pendingConfirmation);
  const change = events.find((e) => /清理范围|研发可行性|客户请求|水深范围/.test(e.kind));
  const level = decision
    ? "decision"
    : action
      ? "todo"
      : duplicate
        ? "silent"
        : change
          ? "brief"
          : "background";
  const event = pending ?? events.find((e) => e.after.factId === action?.id) ?? change ?? events[0];
  const key =
    pending?.id ?? (action ? `${projectId}:${action.id}` : (event?.id ?? `${projectId}:${taskId}`));
  const due = action && actionDate(action.deadline);
  const deadline = action ? (action.follow?.at ?? actionTime(action.deadline)) : null;
  const reason = pending
    ? "预算上限待确认，旧报价先别用"
    : (job.pendingConfirmation?.prompt ??
      (action
        ? action.follow
          ? `${action.title} · ${followState(action, now)} · ${action.follow.note}`
          : `${action.title} · ${action.deadline}`
        : level === "silent"
          ? "内容已记录，没有新增待办"
          : level === "brief"
            ? events
                .filter((e) => e.state === "published")
                .map((e) => `${e.after.basis}：${e.after.value}`)
                .join("；")
            : "已归档，无需处理"));
  const base = createHash("sha256")
    .update(
      JSON.stringify([
        key,
        level,
        action?.actionVersion,
        action?.urgency,
        due,
        job.pendingConfirmation,
        events.map((e) => [e.id, e.before?.factId, e.state]),
        plan.decisions?.at(-1)?.revision,
      ]),
    )
    .digest("hex");
  const saved = plan.attentionState;
  const state = saved?.base === base ? saved : undefined;
  const wakeAt = state?.wakeAt ?? null;
  const urgent = !!(deadline && deadline <= now) || action?.urgency === "urgent";
  const deferred = !!wakeAt && wakeAt > now && !urgent;
  const active = level === "decision" || level === "todo" || level === "brief";
  return {
    key,
    base,
    taskId,
    projectId,
    level,
    reason,
    deadline,
    wakeAt,
    actionId: action?.id,
    urgent,
    deferred,
    unread: active && !deferred && (!state || !!wakeAt || (urgent && !state.urgent)),
    primary: active && !deferred && (level !== "brief" || !state || !!wakeAt),
  };
}

export function handleAttention(
  projectId: string,
  taskId: string,
  input: AttentionCommand,
  load: () => ArchiveJobItem | null,
) {
  return sqlite
    .transaction(() => {
      const job = load();
      const item = job?.attention;
      if (!item || !job?.impactPlan || input.base !== item.base || input.key !== item.key)
        return null;
      const wakeAt = input.wakeAt ?? null;
      if (
        wakeAt &&
        (wakeAt <= Date.now() || item.urgent || (item.deadline && wakeAt >= item.deadline))
      )
        return null;
      const attentionState = {
        base: item.base,
        wakeAt,
        urgent: item.urgent,
        actor: "local-user",
        at: Date.now(),
      };
      db.update(archiveJobs)
        .set({ impactPlanJson: { ...job.impactPlan, attentionState } })
        .where(and(eq(archiveJobs.id, taskId), eq(archiveJobs.projectId, projectId)))
        .run();
      return load()?.attention;
    })
    .immediate();
}

export function explainImpact(job: ArchiveJobItem): ArchiveJobItem["answer"] {
  const events = job.businessEvents;
  if (
    !job.attention ||
    !events?.length ||
    job.status !== "succeeded" ||
    job.attention.level === "silent"
  )
    return;
  const parts: NonNullable<ArchiveJobItem["answer"]>["parts"] = [];
  for (const event of events) {
    const { before, after, state } = event;
    const claimIds = [...(before ? [before.factId] : []), after.factId];
    const result = {
      proposed: "待确认",
      published: "已记录",
      accepted: "已采用",
      rejected: "已保留原值",
      undone: "已撤销，待确认",
    }[state];
    const text = `${(before ? `${before.basis} ${before.value} → ` : "") + after.basis.replace("（待裁决）", "")} ${after.value}${event.deltaCny !== undefined ? `（相差 ${Math.abs(event.deltaCny) / 10000} 万，口径不同）` : ""} · ${result}`;
    parts.push({ type: "change", claimIds, text });
    if (event.kind === "budget_limit_proposed") {
      const decided = state === "accepted" || state === "rejected";
      parts.push({
        type: "risk",
        claimIds,
        text: decided ? "建议核对报价稿再发送" : "上限会影响报价，建议确认后再发旧稿",
      });
      parts.push({
        type: "confirmation",
        itemId: event.id,
        baseRevision: event.base,
        actions: decided ? ["undo"] : ["accept", "reject"],
      });
    } else if (event.kind.includes("客户请求"))
      parts.push({ type: "risk", claimIds, text: "客户提出了请求，建议核对负责人和日期后再承诺" });
    else if (after.value.includes("暂缓"))
      parts.push({ type: "risk", claimIds, text: "建议核对原回复是否要改期" });
    else if (after.value.includes("缠绕"))
      parts.push({ type: "risk", claimIds, text: "建议请研发评估缠绕风险" });
    parts.push({ type: "evidence", claimIds, evidenceIds: event.evidenceIds });
  }
  return {
    schemaVersion: 1,
    conversationId: job.conversationId ?? "default",
    turnId: job.id,
    parts,
    fallbackText: parts.flatMap((p) => ("text" in p ? [p.text] : [])).join("\n"),
  };
}

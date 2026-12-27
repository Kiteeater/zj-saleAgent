import { createHash } from "node:crypto";
import {
  type ArchiveJobItem,
  type Attention,
  type AttentionCommand,
  actionDate,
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
    .actions.filter((a) => ids.includes(a.id) && !a.completed)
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
  const deadline = due ? Date.parse(`${due}T00:00:00+08:00`) : null;
  const reason = pending
    ? "预算上限待确认，旧报价先别用"
    : (job.pendingConfirmation?.prompt ??
      (action
        ? `${action.title} · ${action.deadline}`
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

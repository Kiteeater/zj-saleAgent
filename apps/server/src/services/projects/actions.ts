import crypto from "node:crypto";
import { ActionSideSchema, FollowCommandSchema } from "@cangting/shared";
import { z } from "zod";
import { allowed } from "../../attention.js";
import { insertAgentRun, lastCompletedRun } from "../../db/agent-run-repository.js";
import { saveActionRoadmap, withActionRoadmap } from "../../db/knowledge-repository.js";
import { listArchiveJobs } from "../../vault/archive-jobs.js";
import { transition } from "../../vault/follow-up.js";
import { attentionEnabled } from "../../vault/impact-planner.js";
import { listSalesActions } from "../../vault/sales-actions.js";

export const patchActionBodySchema = z
  .object({
    followUp: FollowCommandSchema.optional(),
    expectedVersion: z.number().int().nonnegative().optional(),
    completed: z.boolean().optional(),
    confirmed: z.boolean().optional(),
    title: z.string().trim().min(1).max(500).optional(),
    details: z.string().trim().max(5000).optional(),
    deadline: z.string().trim().min(1).max(100).optional(),
    owner: z.string().trim().min(1).max(100).optional(),
    targetParty: z.string().trim().min(1).max(100).optional(),
    side: ActionSideSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== "expectedVersion"));

export function listActionsWithAttention(scope: ReadonlySet<string>) {
  const items = listSalesActions().filter((i) => allowed(i.projectId) && scope.has(i.projectId));
  const refs = new Map(
    [...new Set(items.map((i) => i.projectId))]
      .filter(attentionEnabled)
      .flatMap((id) =>
        listArchiveJobs(id).flatMap((j) =>
          j.attention?.actionId ? [[`${id}:${j.attention.actionId}`, j.attention] as const] : [],
        ),
      ),
  );
  return items.map((i) => ({ ...i, attention: refs.get(`${i.projectId}:${i.action.id}`) }));
}

export function updateAction(
  projectId: string,
  actionId: string,
  input: z.infer<typeof patchActionBodySchema>,
  actor: string,
) {
  const { expectedVersion, followUp, ...patch } = input;
  return withActionRoadmap(projectId, (card) => {
    if (!card) {
      return { error: "推进路线卡不存在", status: 404 as const };
    }

    const { payload } = card;
    const current = payload.actions.find((a) => a.id === actionId);
    if (!current) return { error: "待办不存在", status: 404 as const };
    const enabled = attentionEnabled(projectId) || !!followUp || !!current.history?.length;
    const prior = followUp && current.history?.find((h) => h.command.key === followUp.key);
    if (prior)
      return JSON.stringify(prior.command) === JSON.stringify(followUp) && prior.actor === actor
        ? { ok: true as const, actions: payload.actions }
        : { error: "重复操作不一致", status: 409 as const };
    if (followUp && (expectedVersion === undefined || Object.keys(patch).length))
      return { error: "请单独核对跟进版本", status: 400 as const };
    if (
      !followUp &&
      patch.completed !== undefined &&
      (current.follow || current.reviewReason) &&
      patch.completed !== current.completed
    )
      return { error: "请在跟进里确认解决或撤销", status: 409 as const };
    if (
      !followUp &&
      patch.targetParty &&
      patch.targetParty !== current.targetParty &&
      current.binding
    )
      return { error: "请先撤销草稿关联", status: 409 as const };
    if (
      !followUp &&
      current.manual &&
      Object.entries(patch).every(([k, v]) => current[k as keyof typeof current] === v)
    )
      return { ok: true as const, actions: payload.actions };
    if (enabled && (expectedVersion ?? 0) !== (current.actionVersion ?? 0))
      return { error: "行动版本已变化，请刷新后重新比较", status: 409 as const };
    const changed = followUp ? transition(projectId, current, followUp, actor) : patch;
    if (!changed) return { error: "状态、版本或原话不匹配，请重新核对", status: 409 as const };
    const updatedActions = payload.actions.map((a) =>
      a.id === actionId
        ? {
            ...a,
            ...changed,
            manual: true,
            ...(enabled ? { actionVersion: (a.actionVersion ?? 0) + 1 } : {}),
          }
        : a,
    );
    const nextPayload = { ...payload, actions: updatedActions };
    let runId = card.runId;
    if (enabled) {
      const previous = lastCompletedRun(projectId);
      if (!previous?.vaultSnapshot) return { error: "缺少行动基线", status: 409 as const };
      runId = crypto.randomUUID();
      insertAgentRun({
        ...previous,
        id: runId,
        modelName: "local-user",
        triggerReason: `人工修订行动 ${actionId}`,
        traceEvents: [],
        diffSummary: [],
        vaultSnapshot: { ...previous.vaultSnapshot, actionRoadmap: nextPayload },
        createdAt: Math.max(Date.now(), previous.createdAt + 1),
      });
    }
    saveActionRoadmap(card.id, runId, nextPayload);

    return { ok: true as const, actions: updatedActions };
  });
}

import { AttentionCommandSchema } from "@cangting/shared";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import type { z } from "zod";
import { resolveOperatorContext } from "../../agent/harness-flags.js";
import { handleAttention } from "../../attention.js";
import {
  listActionsWithAttention,
  patchActionBodySchema,
  updateAction,
} from "../../services/projects/actions.js";
import { todayBoard } from "../../today.js";
import { getArchiveJob } from "../../vault/archive-jobs.js";

function runActionUpdate(
  operatorHeader: string | undefined,
  projectId: string,
  actionId: string,
  body: z.infer<typeof patchActionBodySchema>,
) {
  const op = resolveOperatorContext(operatorHeader);
  if (!op.ok || !op.context.allowedProjectIds.has(projectId)) {
    return { status: 403 as const, error: "无权访问" };
  }
  return updateAction(projectId, actionId, body, op.context.operatorId);
}

export const actionRoutes = new Hono()
  .get("/today", (c) => {
    const op = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!op.ok) return c.json({ error: "无权访问" }, 403);
    c.header("Cache-Control", "no-store");
    return c.json(todayBoard(op.context.allowedProjectIds));
  })
  .get("/actions", (c) => {
    const op = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!op.ok) return c.json({ error: "无权访问" }, 403);
    return c.json({ items: listActionsWithAttention(op.context.allowedProjectIds) });
  })
  .post(
    "/projects/:projectId/archive-jobs/:taskId/attention",
    zValidator("json", AttentionCommandSchema),
    (c) => {
      const { projectId, taskId } = c.req.param();
      const attention = handleAttention(projectId, taskId, c.req.valid("json"), () =>
        getArchiveJob(projectId, taskId),
      );
      return attention
        ? c.json({ attention })
        : c.json({ error: "事项已变化或即将到期，请重新核对" }, 409);
    },
  )
  .patch(
    "/projects/:projectId/actions/:actionId",
    zValidator("json", patchActionBodySchema),
    (c) => {
      const { projectId, actionId } = c.req.param();
      const result = runActionUpdate(
        c.req.header("x-operator-id"),
        projectId,
        actionId,
        c.req.valid("json"),
      );
      if (result.status === 403) return c.json({ error: result.error }, 403);
      if (result.status === 400) return c.json({ error: result.error }, 400);
      if (result.status === 404) return c.json({ error: result.error }, 404);
      if (result.ok) return c.json(result);
      return c.json({ error: result.error }, 409);
    },
  )
  .post(
    "/projects/:projectId/actions/:actionId",
    zValidator("json", patchActionBodySchema),
    (c) => {
      const { projectId, actionId } = c.req.param();
      const result = runActionUpdate(
        c.req.header("x-operator-id"),
        projectId,
        actionId,
        c.req.valid("json"),
      );
      if (result.status === 403) return c.json({ error: result.error }, 403);
      if (result.status === 400) return c.json({ error: result.error }, 400);
      if (result.status === 404) return c.json({ error: result.error }, 404);
      if (result.ok) return c.json(result);
      return c.json({ error: result.error }, 409);
    },
  );

import { Hono } from "hono";
import { resolveOperatorContext } from "../../agent/harness-flags.js";
import {
  decisionChangeSchema,
  getDecisionChain,
  reviewDecisionChain,
} from "../../vault/decision-chain.js";

export const decisionRoutes = new Hono()
  .use("/:projectId/decision-chain", async (c, next) => {
    const op = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!op.ok || !op.context.allowedProjectIds.has(c.req.param("projectId")))
      return c.json({ error: "无权访问" }, 403);
    c.header("Cache-Control", "no-store");
    await next();
  })
  .get("/:projectId/decision-chain", (c) => {
    const chain = getDecisionChain(c.req.param("projectId"));
    return chain ? c.json(chain) : c.json({ error: "项目不存在" }, 404);
  })
  .post("/:projectId/decision-chain", async (c) => {
    const result = decisionChangeSchema.safeParse(await c.req.json().catch(() => null));
    if (!result.success) return c.json({ error: "请填写角色、关系和修订依据" }, 400);
    const review = reviewDecisionChain(c.req.param("projectId"), result.data);
    if (review.status) return c.json({ error: review.error }, review.status);
    return c.json(review.chain);
  });

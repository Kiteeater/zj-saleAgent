import { Hono } from "hono";
import {
  decisionChangeSchema,
  getDecisionChain,
  reviewDecisionChain,
} from "../../vault/decision-chain.js";

export const decisionRoutes = new Hono()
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

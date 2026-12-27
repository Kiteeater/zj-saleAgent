import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { resolveOperatorContext } from "../agent/harness-flags.js";
import { briefingWindow, dailyBriefing } from "../daily-briefing.js";

export const briefingRoutes = new Hono().get(
  "/daily-briefing",
  zValidator("query", briefingWindow),
  (c) => {
    c.header("Cache-Control", "no-store");
    const op = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!op.ok) return c.json({ error: "无权访问" }, 403);
    const q = c.req.valid("query");
    return c.json(
      dailyBriefing({ ...q, scope: q.scope.filter((id) => op.context.allowedProjectIds.has(id)) }),
    );
  },
);

import { ProjectCreateInputSchema } from "@cangting/shared";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { resolveOperatorContext } from "../../agent/harness-flags.js";
import {
  createProject,
  getProjectDetail,
  listProjects,
  resetDemoProject,
} from "../../services/projects/projects.js";
import { isDemoSeedEnabled } from "../shared/demo-seed.js";

export const projectRoutes = new Hono()
  .get("/", (c) => {
    const op = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!op.ok) return c.json({ error: "无权访问" }, 403);
    return c.json({ projects: listProjects(op.context.allowedProjectIds) });
  })
  .post("/", zValidator("json", ProjectCreateInputSchema), (c) =>
    c.json({ project: createProject(c.req.valid("json")) }, 201),
  )
  .get("/:projectId", (c) => {
    const detail = getProjectDetail(c.req.param("projectId"));
    if (!detail) return c.json({ error: "项目不存在" }, 404);
    return c.json(detail);
  });

export const projectResetRoutes = new Hono().post("/:projectId/reset", (c) => {
  const result = resetDemoProject(c.req.param("projectId"), isDemoSeedEnabled());
  if (result.status === 400) return c.json({ error: result.error }, 400);
  if (result.status === 403) return c.json({ error: result.error }, 403);
  return c.json(result);
});

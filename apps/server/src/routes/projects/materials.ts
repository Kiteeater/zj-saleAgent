import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import {
  createMaterial,
  createMaterialBodySchema,
  deleteMaterial,
  updateMaterial,
  updateMaterialBodySchema,
} from "../../services/projects/materials.js";
import { getProject } from "../../services/projects/projects.js";

export const materialRoutes = new Hono()
  .post("/:projectId/materials", zValidator("json", createMaterialBodySchema), (c) => {
    const projectId = c.req.param("projectId");
    const project = getProject(projectId);
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    return c.json({ material: createMaterial(projectId, c.req.valid("json")) }, 201);
  })
  .put("/:projectId/materials/:materialId", zValidator("json", updateMaterialBodySchema), (c) => {
    const { projectId, materialId } = c.req.param();

    const result = updateMaterial(projectId, materialId, c.req.valid("json"));
    if (result.status === 404) return c.json({ error: result.error }, 404);
    if (result.status === 403) return c.json({ error: result.error }, 403);
    return c.json(result);
  })
  .delete("/:projectId/materials/:materialId", (c) => {
    const { projectId, materialId } = c.req.param();

    const result = deleteMaterial(projectId, materialId);
    if (result.status === 404) return c.json({ error: result.error }, 404);
    if (result.status === 403) return c.json({ error: result.error }, 403);
    return c.json(result);
  });

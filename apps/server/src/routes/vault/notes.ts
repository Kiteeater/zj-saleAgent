import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import type { z } from "zod";
import { resolveOperatorContext } from "../../agent/harness-flags.js";

import { editProjectNote, patchVaultNoteBodySchema } from "../../services/notes.js";
import { getVaultOverview } from "../../services/projects/overview.js";
import { VaultIntegrityError } from "../../vault/publish-service.js";
import { getVaultNote, getVaultTree, searchVault } from "../../vault/vault-manager.js";

function handleNotePatch(c: Context, body: z.infer<typeof patchVaultNoteBodySchema>) {
  const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
  if (!opRes.ok) {
    return c.json({ error: opRes.error }, opRes.status);
  }
  if (!opRes.context.allowedProjectIds.has(body.projectId)) {
    return c.json({ error: "无权编辑该项目笔记" }, 403);
  }

  const edit = editProjectNote(body, opRes.context.operatorId);
  if (edit.status === 404) return c.json({ error: edit.error }, 404);
  if (edit.status === 503) return c.json({ error: edit.error }, 503);
  if (edit.status === 409) return c.json({ error: edit.error }, 409);
  if (edit.locked) return c.json(edit.locked);
  const { result } = edit;
  if (result.policyBlocked) {
    return c.json(result, 422);
  }
  if (!result.ok) {
    return c.json(result, 400);
  }
  return c.json(result);
}

export const vaultRoutes = new Hono()
  .get("/tree", (c) => {
    const projectId = c.req.query("projectId") || undefined;
    const notes = getVaultTree(projectId);
    return c.json({ notes });
  })
  .get("/note", (c) => {
    const notePath = c.req.query("path") || c.req.query("noteId");
    if (!notePath) {
      return c.json({ error: "缺少 path 或 noteId 查询参数" }, 400);
    }
    try {
      const note = getVaultNote(notePath);
      if (!note) {
        return c.json({ error: "笔记不存在" }, 404);
      }
      return c.json({ note });
    } catch (err) {
      if (err instanceof VaultIntegrityError) {
        return c.json(
          {
            error: err.message,
            frozen: true,
            revisionId: err.revisionId,
          },
          503,
        );
      }
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  })
  .patch("/note", zValidator("json", patchVaultNoteBodySchema), (c) => {
    return handleNotePatch(c, c.req.valid("json"));
  })
  .post("/note", zValidator("json", patchVaultNoteBodySchema), (c) => {
    return handleNotePatch(c, c.req.valid("json"));
  });

export const vaultSearchRoutes = new Hono().get("/search", (c) => {
  const q = c.req.query("q") ?? "";
  const projectId = c.req.query("projectId") || undefined;
  const rawCat = c.req.query("category");
  const category =
    rawCat === "notes" || rawCat === "materials" || rawCat === "people" ? rawCat : "all";
  const hits = searchVault({ query: q, projectId, category });
  return c.json({ query: q, hits });
});

export const vaultOverviewRoutes = new Hono().get("/:projectId/vault-overview", (c) => {
  const projectId = c.req.param("projectId");

  const op = resolveOperatorContext(c.req.header("x-operator-id"));
  if (!op.ok || !op.context.allowedProjectIds.has(c.req.param("projectId")))
    return c.json({ error: "无权访问" }, 403);
  c.header("Cache-Control", "no-store");
  const overview = getVaultOverview(projectId, op.context.allowedProjectIds);
  if (!overview) return c.json({ error: "项目不存在" }, 404);
  return c.json(overview);
});

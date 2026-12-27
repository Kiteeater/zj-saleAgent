import { PersonRoleTypeSchema } from "@cangting/shared";
import { Hono } from "hono";
import { z } from "zod";
import { prepareContact } from "../vault/contact-prep.js";
import {
  getPeopleGraph,
  getPersonDetail,
  markAllPeopleRead,
  markPersonRead,
} from "../vault/vault-manager.js";

const markAllReadBodySchema = z
  .object({
    projectId: z.string().optional(),
  })
  .optional();

export const peopleRoutes = new Hono()
  .get("/graph", (c) => {
    const projectId = c.req.query("projectId") || undefined;
    const rawRole = c.req.query("roleType");
    const roleParsed = rawRole ? PersonRoleTypeSchema.safeParse(rawRole) : null;
    const roleType = roleParsed?.success ? roleParsed.data : undefined;
    const onlyUnread = c.req.query("onlyUnread") === "true" || c.req.query("onlyUnread") === "1";
    const onlyAlert = c.req.query("onlyAlert") === "true" || c.req.query("onlyAlert") === "1";
    const excludeSales =
      c.req.query("excludeSales") === "true" || c.req.query("excludeSales") === "1";
    const q = c.req.query("q") || undefined;

    const graph = getPeopleGraph({ projectId, roleType, onlyUnread, onlyAlert, excludeSales, q });
    return c.json(graph);
  })
  .post("/mark-all-read", async (c) => {
    let projectId: string | undefined;
    try {
      const raw = await c.req.json();
      const parsed = markAllReadBodySchema.safeParse(raw);
      if (parsed.success) {
        projectId = parsed.data?.projectId;
      }
    } catch {
      // Allow empty POST body
    }
    const result = markAllPeopleRead(projectId);
    return c.json({ ok: true, ...result });
  })
  .get("/:personId/contact-prep", (c) => {
    const projectId = c.req.query("projectId");
    if (!projectId) return c.json({ error: "请选择项目" }, 400);
    const prep = prepareContact(c.req.param("personId"), projectId);
    c.header("Cache-Control", "no-store");
    return prep ? c.json(prep) : c.json({ error: "未找到该项目的人物成员记录" }, 404);
  })
  .get("/:personId", (c) => {
    const personId = c.req.param("personId");
    const detail = getPersonDetail(personId);
    if (!detail) {
      return c.json({ error: "人物不存在" }, 404);
    }
    return c.json(detail);
  })
  .post("/:personId/mark-read", (c) => {
    const personId = c.req.param("personId");
    const updated = markPersonRead(personId);
    if (!updated) {
      return c.json({ error: "人物不存在" }, 404);
    }
    return c.json({ ok: true, person: updated });
  });

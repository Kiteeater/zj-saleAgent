import { DraftReviewInputSchema } from "@cangting/shared";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { resolveOperatorContext } from "../../agent/harness-flags.js";
import { sqlite } from "../../db/index.js";
import { checkDelivery } from "../../vault/check-delivery.js";
import { prepareContact } from "../../vault/contact-prep.js";
function operator(header: string | undefined, id: string) {
  const op = resolveOperatorContext(header);
  return op.ok && op.context.allowedProjectIds.has(id) ? op.context.operatorId : null;
}

export const draftRoutes = new Hono()
  .post("/vault/check-redlines", zValidator("json", DraftReviewInputSchema), (c) => {
    const body = c.req.valid("json");
    if (!operator(c.req.header("x-operator-id"), body.projectId))
      return c.json({ error: "无权访问" }, 403);
    return c.json(checkDelivery(body));
  })
  .post(
    "/people/:personId/contact-prep",
    zValidator("json", DraftReviewInputSchema.extend({ credential: z.string().min(1) })),
    (c) => {
      const body = c.req.valid("json");
      const actor = operator(c.req.header("x-operator-id"), body.projectId);
      if (!actor) return c.json({ error: "无权访问" }, 403);
      const personId = c.req.param("personId");
      return sqlite
        .transaction(() => {
          const command = JSON.stringify([
            body.projectId,
            personId,
            actor,
            body.draftId,
            body.content,
          ]);
          const current = prepareContact(personId, body.projectId);
          if (!current) return c.json({ error: "无法核实成员" }, 409);
          if (sqlite.prepare("SELECT id FROM contact_edits WHERE command=?").get(command))
            return c.json(current);
          if (
            !current.draft ||
            body.draftId !== current.draft.id ||
            !checkDelivery(body, body.credential).passed
          )
            return c.json({ error: "稿件或依据已变化，请重新审核" }, 409);
          sqlite
            .prepare(
              "INSERT INTO contact_edits(project_id,member,role,version,actor,content,command) SELECT project_id,id,role_type,?,?,?,? FROM person_project_memberships WHERE project_id=? AND person_id=?",
            )
            .run(
              current.draft.dependencyVersion,
              actor,
              body.content,
              command,
              body.projectId,
              personId,
            );
          return c.json(prepareContact(personId, body.projectId));
        })
        .immediate();
    },
  )
  .post(
    "/projects/:projectId/drafts/:id/prepare-copy",
    zValidator("json", DraftReviewInputSchema.extend({ credential: z.string().min(1) })),
    (c) => {
      const body = c.req.valid("json");
      if (body.projectId !== c.req.param("projectId") || body.draftId !== c.req.param("id"))
        return c.json({ error: "草稿不匹配" }, 409);
      if (!operator(c.req.header("x-operator-id"), body.projectId))
        return c.json({ error: "无权访问" }, 403);
      const audit = checkDelivery(body, body.credential);
      if (!audit.passed) return c.json({ error: audit.violations.join("；") }, 422);
      return c.json({ content: body.content });
    },
  );

import { DraftReviewInputSchema } from "@cangting/shared";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { reviewDraft } from "../../vault/draft-review.js";
import { getLatestCompletedVault } from "../../vault/vault-manager.js";

export const draftRoutes = new Hono()
  .post("/vault/check-redlines", zValidator("json", DraftReviewInputSchema), (c) => {
    const body = c.req.valid("json");
    return c.json(reviewDraft(getLatestCompletedVault(body.projectId), body));
  })
  .post(
    "/projects/:projectId/drafts/:id/prepare-copy",
    zValidator("json", DraftReviewInputSchema.extend({ credential: z.string().min(1) })),
    (c) => {
      const body = c.req.valid("json");
      if (body.projectId !== c.req.param("projectId") || body.draftId !== c.req.param("id"))
        return c.json({ error: "草稿不匹配" }, 409);
      const audit = reviewDraft(getLatestCompletedVault(body.projectId), body, body.credential);
      if (!audit.passed) return c.json({ error: audit.violations.join("；") }, 422);
      return c.json({ content: body.content });
    },
  );

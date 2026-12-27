import { CreateConversationInputSchema } from "@cangting/shared";
import { Hono } from "hono";
import {
  createConversation,
  getConversationMessages,
  listConversations,
} from "../../agent/conversation-service.js";
import { resolveOperatorContext } from "../../agent/harness-flags.js";

export const conversationRoutes = new Hono()
  .post("/", async (c) => {
    const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!opRes.ok) {
      return c.json({ error: opRes.error }, opRes.status);
    }
    let raw: unknown = {};
    try {
      raw = await c.req.json();
    } catch {}
    const parsed = CreateConversationInputSchema.safeParse(raw ?? {});
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "参数不合法" }, 400);
    }
    const res = createConversation({
      operator: opRes.context,
      input: parsed.data,
    });
    if (!res.ok) {
      return c.json({ error: res.error }, res.status);
    }
    return c.json({ conversation: res.conversation }, 201);
  })
  .get("/", (c) => {
    const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!opRes.ok) {
      return c.json({ error: opRes.error }, opRes.status);
    }
    const projectId = c.req.query("projectId") || undefined;
    const res = listConversations({
      operator: opRes.context,
      projectId,
    });
    if (!res.ok) {
      return c.json({ error: res.error }, res.status);
    }
    return c.json({ conversations: res.conversations });
  })
  .get("/:conversationId/messages", (c) => {
    const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!opRes.ok) {
      return c.json({ error: opRes.error }, opRes.status);
    }
    const conversationId = c.req.param("conversationId");
    const res = getConversationMessages({
      operator: opRes.context,
      conversationId,
    });
    if (!res.ok) {
      return c.json({ error: res.error }, res.status);
    }
    return c.json({
      conversation: res.conversation,
      messages: res.messages,
    });
  });

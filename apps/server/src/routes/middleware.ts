import { Hono } from "hono";
import { cors } from "hono/cors";
import { getHarnessFeatureFlag, resolveOperatorContext } from "../agent/harness-flags.js";
import { allowed } from "../attention.js";
import { findConversation } from "../services/chat/conversations.js";
import { attentionEnabled } from "../vault/impact-planner.js";
import { isVaultWriteFrozen, recordBlockedWriteAttempt } from "../vault/migration-service.js";

export function createApiRouter() {
  return new Hono()
    .use("*", cors())
    .use("/projects/:projectId/*", async (c, next) => {
      const thread = c.req.query("conversation") ?? "default";
      if (!["default", "second"].includes(thread)) {
        const op = resolveOperatorContext(c.req.header("x-operator-id"));
        const id = c.req.param("projectId");
        const conv = findConversation(thread);
        if (
          !c.req.path.endsWith("/archive-jobs") ||
          !op.ok ||
          !op.context.allowedProjectIds.has(id) ||
          !conv ||
          conv.operatorId !== op.context.operatorId ||
          conv.defaultProjectId !== id
        )
          return c.json({ error: "请重选会话" }, 403);
        if (
          c.req.method !== "GET" &&
          (conv.isLegacyReadonly || !getHarnessFeatureFlag("ah01_conversations"))
        )
          return c.json({ error: "当前会话只读" }, 403);
      }
      if (thread === "second" && !attentionEnabled(c.req.param("projectId")))
        return c.json({ error: "请重选会话" }, 400);
      const target = c.req.query("target");
      if (
        (target && target !== c.req.param("projectId")) ||
        ["target", "entity", "conversation", "compare"].some(
          (k) => (c.req.queries(k)?.length ?? 0) > 1,
        ) ||
        ((c.req.query("compare") || c.req.query("entity")) &&
          c.req.method !== "GET" &&
          !c.req.path.endsWith("/chat/stream"))
      )
        return c.json({ error: "请先选择唯一项目" }, 400);
      if (process.env.HARNESS_ALLOWED_PROJECTS?.trim()) {
        const operator = resolveOperatorContext(c.req.header("x-operator-id"));
        if (!operator.ok || !operator.context.allowedProjectIds.has(c.req.param("projectId")))
          return c.json({ error: "项目不可用" }, 403);
      }
      if (!allowed(c.req.param("projectId"))) return c.json({ error: "项目不可用" }, 403);
      await next();
    })
    .use("*", async (c, next) => {
      const method = c.req.method.toUpperCase();
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        const frozenState = isVaultWriteFrozen();
        if (frozenState.frozen) {
          const projMatch = /^\/api\/projects\/([^/]+)/.exec(c.req.path);
          let rawBodyText = "";
          try {
            rawBodyText = await c.req.raw.clone().text();
          } catch {}
          recordBlockedWriteAttempt({
            method,
            path: c.req.path,
            projectId: projMatch?.[1] ?? null,
            payloadText: rawBodyText.slice(0, 2000),
            reason: frozenState.reason ?? "write_frozen",
          });
          return c.json(
            {
              error: "系统正在执行迁移或回滚写冻结，当前写入已被拦截并记录审计摘要",
              frozen: true,
              reason: frozenState.reason ?? "write_frozen",
            },
            503,
          );
        }
      }
      await next();
    });
}

import {
  type ChatStreamEvent,
  type ConversationAudience,
  type ConversationPageContext,
  ConversationPageContextSchema,
  type ConversationScope,
  ConversationScopeSchema,
  type ConversationTurnMode,
  CreateConversationTurnInputSchema,
} from "@cangting/shared";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { runScopedConversationTurn } from "../../agent/conversation-service.js";
import {
  getHarnessFeatureFlag,
  resolveOperatorContext,
  resolveSingleProjectTurnScope,
} from "../../agent/harness-flags.js";
import { findConversation } from "../../services/chat/conversations.js";

import { archiveConversationTurn } from "../../services/chat/conversations.js";
import { streamArchiveJob } from "../archive/stream.js";
import { collectUploadedFiles } from "../shared/uploads.js";

export const conversationTurnRoutes = new Hono().post("/:conversationId/turns", async (c) => {
  const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
  if (!opRes.ok) {
    return c.json({ error: opRes.error }, opRes.status);
  }
  if (!getHarnessFeatureFlag("ah01_conversations")) {
    return c.json({ error: "多会话新写入口已关闭，当前仅保留存量会话历史只读访问" }, 503);
  }

  const conversationId = c.req.param("conversationId");
  const conv = findConversation(conversationId);
  if (!conv || conv.operatorId !== opRes.context.operatorId) {
    return c.json({ error: "会话不存在或无访问权限" }, 403);
  }
  if (conv.isLegacyReadonly) {
    return c.json({ error: "存量旧会话为只读模式，请新建会话继续提问" }, 409);
  }

  const contentType = c.req.header("content-type") ?? "";
  let message = "";
  let supplementNote: string | undefined;
  let mode: ConversationTurnMode = "ask";
  let audience: ConversationAudience = conv.audience ?? "internal";
  let page: ConversationPageContext | undefined;
  let explicitScope: ConversationScope | undefined;
  let cursor: string | undefined;
  let idempotencyKey: string | undefined =
    c.req.header("idempotency-key") || c.req.header("x-idempotency-key") || undefined;
  let llmOverride: { apiKey?: string; baseURL?: string; model?: string } | undefined;
  const uploads: Array<{ fileName: string; mimeType?: string; buffer: Buffer }> = [];

  if (contentType.includes("multipart/form-data")) {
    const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
    message = typeof formBody.message === "string" ? formBody.message : "";
    supplementNote =
      typeof formBody.supplementNote === "string" ? formBody.supplementNote : undefined;
    const rawMode = typeof formBody.mode === "string" ? formBody.mode : "ask";
    mode = rawMode === "ingest" ? "ingest" : "ask";
    if (
      typeof formBody.audience === "string" &&
      (formBody.audience === "internal" ||
        formBody.audience === "owner" ||
        formBody.audience === "channel_partner")
    ) {
      audience = formBody.audience;
    }
    if (typeof formBody.page === "string" && formBody.page.trim()) {
      try {
        page = ConversationPageContextSchema.parse(JSON.parse(formBody.page));
      } catch {
        return c.json({ error: "请重新选择有效范围" }, 400);
      }
    }
    if (typeof formBody.scope === "string" && formBody.scope.trim()) {
      try {
        explicitScope = ConversationScopeSchema.parse(JSON.parse(formBody.scope));
      } catch {
        return c.json({ error: "请重新选择有效范围" }, 400);
      }
    }
    if (typeof formBody.idempotencyKey === "string" && formBody.idempotencyKey.trim()) {
      idempotencyKey = formBody.idempotencyKey.trim();
    }
    if (typeof formBody.llmOverride === "string" && formBody.llmOverride.trim()) {
      try {
        llmOverride = JSON.parse(formBody.llmOverride) as typeof llmOverride;
      } catch {}
    }
    for (const f of collectUploadedFiles(formBody)) {
      uploads.push({
        fileName: f.name,
        mimeType: f.type || "application/octet-stream",
        buffer: Buffer.from(await f.arrayBuffer()),
      });
    }
  } else {
    let rawJson: unknown = {};
    try {
      rawJson = await c.req.json();
    } catch {
      return c.json({ error: "请求体不是有效 JSON" }, 400);
    }
    const parsed = CreateConversationTurnInputSchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "请求参数不合法" }, 400);
    }
    message = parsed.data.message;
    mode = parsed.data.mode ?? "ask";
    audience = parsed.data.audience ?? conv.audience ?? "internal";
    page = parsed.data.page;
    explicitScope = parsed.data.scope;
    supplementNote = parsed.data.supplementNote;
    cursor = parsed.data.cursor;
    idempotencyKey = parsed.data.idempotencyKey ?? idempotencyKey;
    llmOverride = parsed.data.llmOverride;
  }

  if (!message.trim() && uploads.length === 0) {
    return c.json({ error: "消息内容和上传文件不能同时为空" }, 400);
  }

  const preflightScope = resolveSingleProjectTurnScope({
    operator: opRes.context,
    conversationId,
    turnId: "turn-preflight",
    audience,
    defaultProjectId: conv.defaultProjectId,
    page,
    explicitScope,
    readonly: mode !== "ingest" && uploads.length === 0,
  });
  if (!preflightScope.ok) {
    return c.json({ error: preflightScope.error }, preflightScope.status);
  }

  if (uploads.length && mode !== "ingest")
    return c.json({ error: "请使用只读附件问答或明确选择归档" }, 400);
  const shouldIngest = mode === "ingest";
  if (shouldIngest) {
    const targetProjectId = preflightScope.bound.projectId;
    if (
      preflightScope.bound.allowedMaterialIds ||
      (conv.defaultProjectId && conv.defaultProjectId !== targetProjectId) ||
      (page?.projectId && page.projectId !== targetProjectId)
    )
      return c.json({ error: "请先选择唯一归档项目" }, 400);

    const submitted = archiveConversationTurn(conv, preflightScope.bound.scope, {
      projectId: targetProjectId,
      message,
      supplementNote,
      uploads,
      idempotencyKey,
      llmOverride,
    });

    return streamArchiveJob(c, targetProjectId, submitted);
  }

  return streamSSE(c, async (stream) => {
    const abortController = new AbortController();
    stream.onAbort(() => {
      abortController.abort();
    });

    const sendEvent = async (ev: ChatStreamEvent) => {
      const seqId = "seq" in ev && typeof ev.seq === "number" ? String(ev.seq) : undefined;
      await stream.writeSSE({
        ...(seqId ? { id: seqId } : {}),
        event: ev.type,
        data: JSON.stringify(ev),
      });
    };

    try {
      const turnRes = await runScopedConversationTurn({
        operator: opRes.context,
        conversationId,
        input: {
          message,
          mode: "ask",
          audience,
          page,
          scope: explicitScope,
          supplementNote,
          idempotencyKey,
          cursor,
          llmOverride,
        },
        signal: abortController.signal,
        onEvent: sendEvent,
      });
      if (!turnRes.ok) {
        await sendEvent({
          type: "error",
          conversationId,
          code: String(turnRes.status),
          message: turnRes.error,
          timestamp: Date.now(),
        });
      }
    } catch (err) {
      await sendEvent({
        type: "error",
        conversationId,
        message: err instanceof Error ? err.message : String(err),
        timestamp: Date.now(),
      });
    }
  });
});

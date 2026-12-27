import type { ChatStreamEvent } from "@cangting/shared";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { runVaultChatTurn } from "../../agent/agents/vault-chat.js";
import { resolveOperatorContext } from "../../agent/harness-flags.js";
import {
  compareProjects,
  listProjectMessages,
  resolveChatReference,
} from "../../services/chat/project-chat.js";
import { getProject } from "../../services/projects/projects.js";
import { submitArchiveJob } from "../../vault/archive-jobs.js";
import { attentionEnabled } from "../../vault/impact-planner.js";
import { assertArchiveIntent } from "../archive/intent.js";
import { streamArchiveJob } from "../archive/stream.js";
import { collectUploadedFiles } from "../shared/uploads.js";

export const chatRoutes = new Hono()
  .get("/:projectId/chat/compare", (c) => {
    const comparison = compareProjects(
      c.req.param("projectId"),
      c.req.query("compare") ?? "",
      c.req.query("conversation") ?? "default",
    );
    if (!comparison) return c.json({ error: "请重选两个可查看的项目" }, 403);
    return c.json(comparison);
  })
  .get("/:projectId/chat/messages", (c) => {
    const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!opRes.ok) {
      return c.json({ error: opRes.error }, opRes.status);
    }
    const projectId = c.req.param("projectId");
    if (!opRes.context.allowedProjectIds.has(projectId)) {
      return c.json({ error: "无权访问该项目对话记录" }, 403);
    }

    const messages = listProjectMessages(
      projectId,
      opRes.context.operatorId,
      c.req.query("conversation"),
    );
    return c.json({ messages });
  })
  .post("/:projectId/chat/stream", async (c) => {
    const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!opRes.ok) {
      return c.json({ error: opRes.error }, opRes.status);
    }
    const projectId = c.req.param("projectId");
    if (!opRes.context.allowedProjectIds.has(projectId)) {
      return c.json({ error: "无权访问该项目对话接口" }, 403);
    }
    const project = getProject(projectId);
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    const contentType = c.req.header("content-type") ?? "";
    let message = "";
    let supplementNote: string | undefined;
    let mode: "auto" | "chat" | "ingest" = "auto";
    let idempotencyKey: string | undefined =
      c.req.header("idempotency-key") || c.req.header("x-idempotency-key") || undefined;
    let llmOverride: { apiKey?: string; baseURL?: string; model?: string } | undefined;
    const uploads: Array<{ fileName: string; mimeType?: string; buffer: Buffer }> = [];

    if (contentType.includes("multipart/form-data")) {
      const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
      message = typeof formBody.message === "string" ? formBody.message : "";
      supplementNote =
        typeof formBody.supplementNote === "string" ? formBody.supplementNote : undefined;
      if (formBody.mode === "ingest") {
        try {
          assertArchiveIntent(projectId, formBody);
        } catch {
          return c.json({ error: "请先选择唯一项目" }, 400);
        }
      }
      const rawMode = typeof formBody.mode === "string" ? formBody.mode : "auto";
      mode = rawMode === "chat" || rawMode === "ingest" ? rawMode : "auto";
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
      const json = (await c.req.json()) as {
        message?: string;
        supplementNote?: string;
        mode?: "auto" | "chat" | "ingest";
        idempotencyKey?: string;
        llmOverride?: { apiKey?: string; baseURL?: string; model?: string };
      };
      if (json.mode === "ingest") {
        try {
          assertArchiveIntent(projectId, json);
        } catch {
          return c.json({ error: "请先选择唯一项目" }, 400);
        }
      }
      message = json.message ?? "";
      supplementNote = json.supplementNote;
      mode = json.mode ?? "auto";
      idempotencyKey = json.idempotencyKey ?? idempotencyKey;
      llmOverride = json.llmOverride;
    }

    if (!message.trim() && uploads.length === 0) {
      return c.json({ error: "消息内容和上传文件不能同时为空" }, 400);
    }

    const pilot = attentionEnabled(projectId);
    const entity = c.req.query("entity");
    const comparison = c.req.query("compare");
    if (comparison || (entity && mode === "ingest"))
      return c.json({ error: "限定范围仅支持问答，请先选择唯一归档项目" }, 400);
    let reference = "";
    if (entity) {
      const resolved = resolveChatReference(projectId, entity);
      if (resolved.status) return c.json({ error: resolved.error }, resolved.status);
      reference = resolved.reference;
    }
    if (pilot && /(?:^|\s)@[^\s]+/.test(message))
      return c.json({ error: "请用范围菜单选择具体项目、人物或材料" }, 400);
    const shouldRouteToArchiveJob = mode === "ingest";

    if (shouldRouteToArchiveJob) {
      const submitted = submitArchiveJob({
        conversationId: c.req.query("conversation"),
        projectId,
        message,
        supplementNote,
        uploads,
        idempotencyKey,
        llmOverride,
      });
      return streamArchiveJob(c, projectId, submitted);
    }

    return streamSSE(c, async (stream) => {
      const abortController = new AbortController();
      stream.onAbort(() => {
        abortController.abort();
      });

      const sendEvent = async (ev: ChatStreamEvent) => {
        await stream.writeSSE({
          event: ev.type,
          data: JSON.stringify(ev),
        });
      };

      try {
        await runVaultChatTurn({
          project,
          readonlyOnly: true,
          legacyThread: pilot,
          operatorHeader: c.req.header("x-operator-id"),
          conversationId: pilot ? c.req.query("conversation") : undefined,
          reference,
          message,
          mode,
          uploads,
          llmOverride,
          signal: abortController.signal,
          onEvent: sendEvent,
        });
      } catch (err) {
        await sendEvent({
          type: "error",
          message: err instanceof Error ? err.message : String(err),
          timestamp: Date.now(),
        });
      }
    });
  });

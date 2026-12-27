import { BusinessCommandSchema, ConfirmArchiveJobInputSchema } from "@cangting/shared";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { getProject } from "../../services/projects/projects.js";
import {
  cancelArchiveJob,
  confirmArchiveJob,
  getArchiveJob,
  listArchiveJobEvents,
  listArchiveJobs,
  resumeArchiveJob,
  retryArchiveJob,
  submitArchiveJob,
} from "../../vault/archive-jobs.js";
import { decideBusiness } from "../../vault/publish-service.js";
import { llmOverrideSchema } from "../shared/llm-override.js";
import { collectUploadedFiles } from "../shared/uploads.js";
import { assertArchiveIntent } from "./intent.js";

const createArchiveJobBodySchema = z
  .object({
    message: z.string().trim().max(30000).optional(),
    supplementNote: z.string().trim().max(4000).optional(),
    idempotencyKey: z.string().trim().min(1).max(120).optional(),
    fileName: z.string().trim().max(120).optional(),
    maxAttempts: z.number().int().min(1).max(10).optional(),
    llmOverride: llmOverrideSchema,
  })
  .refine((v) => Boolean(v.message?.trim()), {
    message: "原话内容不能为空",
  });

const resumeArchiveJobBodySchema = z
  .object({
    llmOverride: llmOverrideSchema,
  })
  .optional();

const retryArchiveJobBodySchema = z
  .object({
    skipFailedAttachments: z.boolean().optional(),
    llmOverride: llmOverrideSchema,
  })
  .optional();

export const archiveJobRoutes = new Hono()
  .get("/:projectId/archive-jobs", (c) => {
    const projectId = c.req.param("projectId");
    const project = getProject(projectId);
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }
    const jobs = listArchiveJobs(projectId).filter(
      (j) => j.conversationId === (c.req.query("conversation") ?? "default"),
    );
    return c.json({ jobs });
  })
  .post("/:projectId/archive-jobs", async (c) => {
    const projectId = c.req.param("projectId");
    const project = getProject(projectId);
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }
    const headerKey = c.req.header("idempotency-key") || c.req.header("x-idempotency-key");
    const contentType = c.req.header("content-type") ?? "";
    try {
      if (contentType.includes("multipart/form-data")) {
        const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
        assertArchiveIntent(projectId, formBody);
        const files = collectUploadedFiles(formBody);
        const uploads: Array<{ fileName: string; mimeType?: string; buffer: Buffer }> = [];
        for (const f of files) {
          uploads.push({
            fileName: f.name,
            mimeType: f.type || "application/octet-stream",
            buffer: Buffer.from(await f.arrayBuffer()),
          });
        }
        const message = typeof formBody.message === "string" ? formBody.message : "";
        const supplementNote =
          typeof formBody.supplementNote === "string" ? formBody.supplementNote : undefined;
        const formIdem =
          typeof formBody.idempotencyKey === "string" && formBody.idempotencyKey.trim()
            ? formBody.idempotencyKey.trim()
            : undefined;
        const maxAttempts =
          typeof formBody.maxAttempts === "string"
            ? Number(formBody.maxAttempts) || undefined
            : undefined;
        let llmOverride: { apiKey?: string; baseURL?: string; model?: string } | undefined;
        if (typeof formBody.llmOverride === "string" && formBody.llmOverride.trim()) {
          try {
            llmOverride = JSON.parse(formBody.llmOverride) as typeof llmOverride;
          } catch {}
        }
        const result = submitArchiveJob({
          conversationId: c.req.query("conversation"),
          projectId,
          message,
          supplementNote,
          uploads,
          idempotencyKey: formIdem ?? headerKey ?? undefined,
          maxAttempts,
          llmOverride,
        });
        return c.json(result, 202);
      }

      const raw = await c.req.json();
      assertArchiveIntent(projectId, raw);
      const parsed = createArchiveJobBodySchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: parsed.error.issues[0]?.message ?? "请求参数不合法" }, 400);
      }
      const body = parsed.data;
      const result = submitArchiveJob({
        conversationId: c.req.query("conversation"),
        projectId,
        message: body.message,
        supplementNote: body.supplementNote,
        idempotencyKey: body.idempotencyKey ?? headerKey ?? undefined,
        fileName: body.fileName,
        maxAttempts: body.maxAttempts,
        llmOverride: body.llmOverride,
      });
      return c.json(result, 202);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  })
  .post(
    "/:projectId/archive-jobs/:taskId/:command{decide|undo}",
    zValidator("json", BusinessCommandSchema),
    (c) => {
      const { projectId, taskId, command } = c.req.param();
      const input = c.req.valid("json");
      if ((input.action === "undo") !== (command === "undo"))
        return c.json({ error: "操作不一致" }, 400);
      const result = decideBusiness(projectId, taskId, input);
      const job = getArchiveJob(projectId, taskId);
      if (!result) return c.json({ error: "基线或人工内容已变化，请重新比较", job }, 409);
      return c.json({
        result,
        job,
        effective: input.action === "accept" ? ["02/budget"] : [],
        pending: job?.businessEvents
          ?.filter((e) => e.state === "proposed" || e.state === "undone")
          .map((e) => e.id),
        compensated: input.action === "undo" ? ["02/budget"] : [],
      });
    },
  )
  .post("/:projectId/archive-jobs/:taskId/retry", async (c) => {
    const { projectId, taskId } = c.req.param();
    const contentType = c.req.header("content-type") ?? "";
    let skipFailedAttachments = false;
    let llmOverride: { apiKey?: string; baseURL?: string; model?: string } | undefined;
    const replaceAttachments: Array<{
      attachmentId: string;
      fileName: string;
      mimeType?: string;
      buffer: Buffer;
    }> = [];

    if (contentType.includes("multipart/form-data")) {
      const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
      skipFailedAttachments =
        formBody.skipFailedAttachments === "true" || formBody.skipFailedAttachments === "1";
      const replaceIdsRaw =
        typeof formBody.replaceAttachmentIds === "string" ? formBody.replaceAttachmentIds : "";
      const replaceIds = replaceIdsRaw
        ? replaceIdsRaw
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const files = collectUploadedFiles(formBody);
      for (let i = 0; i < files.length; i++) {
        const f = files[i];
        const attId = replaceIds[i];
        if (!f || !attId) continue;
        replaceAttachments.push({
          attachmentId: attId,
          fileName: f.name,
          mimeType: f.type || "application/octet-stream",
          buffer: Buffer.from(await f.arrayBuffer()),
        });
      }
      if (typeof formBody.llmOverride === "string" && formBody.llmOverride.trim()) {
        try {
          llmOverride = JSON.parse(formBody.llmOverride) as typeof llmOverride;
        } catch {}
      }
    } else {
      try {
        const raw = await c.req.json();
        const parsed = retryArchiveJobBodySchema.safeParse(raw);
        if (parsed.success && parsed.data) {
          skipFailedAttachments = Boolean(parsed.data.skipFailedAttachments);
          llmOverride = parsed.data.llmOverride;
        }
      } catch {}
    }

    const res = retryArchiveJob(projectId, taskId, {
      replaceAttachments,
      skipFailedAttachments,
      llmOverride,
    });
    return c.json(res, res.status as 200 | 202 | 404 | 409);
  })
  .post("/:projectId/archive-jobs/:taskId/resume", async (c) => {
    const { projectId, taskId } = c.req.param();
    let llmOverride: { apiKey?: string; baseURL?: string; model?: string } | undefined;
    try {
      const raw = await c.req.json();
      const parsed = resumeArchiveJobBodySchema.safeParse(raw);
      if (parsed.success && parsed.data) {
        llmOverride = parsed.data.llmOverride;
      }
    } catch {}
    const res = resumeArchiveJob(projectId, taskId, { llmOverride });
    return c.json(res, res.status as 200 | 202 | 404 | 409);
  })
  .post("/:projectId/archive-jobs/:taskId/cancel", (c) => {
    const { projectId, taskId } = c.req.param();
    const res = cancelArchiveJob(projectId, taskId);
    return c.json(res, res.status as 200 | 404 | 409);
  })
  .post(
    "/:projectId/archive-jobs/:taskId/confirm",
    zValidator("json", ConfirmArchiveJobInputSchema),
    (c) => {
      const { projectId, taskId } = c.req.param();
      const body = c.req.valid("json");
      const res = confirmArchiveJob(projectId, taskId, body);
      return c.json(res, res.status as 200 | 202 | 400 | 404 | 409 | 422);
    },
  )
  .get("/:projectId/archive-jobs/:taskId", (c) => {
    const { projectId, taskId } = c.req.param();
    const job = getArchiveJob(projectId, taskId);
    if (!job) {
      return c.json({ error: "任务不存在" }, 404);
    }
    const afterSeq = Number(c.req.query("afterSeq") ?? "0") || 0;
    const events = listArchiveJobEvents(taskId, afterSeq);
    return c.json({ job, events });
  });

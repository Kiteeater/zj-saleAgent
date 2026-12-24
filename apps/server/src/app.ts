import crypto from "node:crypto";
import {
  type ActionRoadmapPayload,
  type AgentTraceEvent,
  SourceMaterialTypeSchema,
} from "@cangting/shared";
import { zValidator } from "@hono/zod-validator";
import { and, asc, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { computeVaultDiff } from "./agent/diff-engine.js";
import {
  askVaultAdvisor,
  resolveLlmSettings,
  runKnowledgeVaultAgent,
} from "./agent/harness-runner.js";
import { db } from "./db/index.js";
import { agentRuns, knowledgeCards, projects, sourceMaterials } from "./db/schema.js";
import { persistVaultCards, seedSceneC } from "./db/seed.js";

const createMaterialBodySchema = z.object({
  type: SourceMaterialTypeSchema,
  title: z.string().min(1, "标题不能为空").max(120),
  sourceAuthor: z.string().min(1, "来源不能为空").max(80),
  recordedAt: z.string().min(1).max(60).optional(),
  content: z.string().min(1, "内容不能为空").max(30000),
});

const updateMaterialBodySchema = z.object({
  title: z.string().min(1).max(120).optional(),
  sourceAuthor: z.string().min(1).max(80).optional(),
  recordedAt: z.string().min(1).max(60).optional(),
  content: z.string().min(1).max(30000),
});

const llmOverrideSchema = z
  .object({
    apiKey: z.string().optional(),
    baseURL: z.string().optional(),
    model: z.string().optional(),
  })
  .optional();

const runAgentBodySchema = z.object({
  triggerReason: z.string().min(1).max(200).optional(),
  llmOverride: llmOverrideSchema,
});

const askBodySchema = z.object({
  question: z.string().min(1, "问题不能为空").max(2000),
  llmOverride: llmOverrideSchema,
});

const toggleActionBodySchema = z.object({
  completed: z.boolean(),
});

const apiRoutes = new Hono()
  .use("*", cors())
  .get("/health", (c) => {
    const cfg = resolveLlmSettings();
    return c.json({
      ok: true,
      llmConfigured: Boolean(cfg.apiKey),
      model: cfg.model,
      baseURL: cfg.baseURL,
      harness: "@deepseek-ai/dsh-agent-loop@0.3.0-rc.5 (sandbox-free)",
    });
  })
  .get("/projects", (c) => {
    const list = db.select().from(projects).orderBy(asc(projects.code)).all();
    return c.json({ projects: list });
  })
  .get("/projects/:projectId", (c) => {
    const projectId = c.req.param("projectId");
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    const materials = db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, projectId))
      .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
      .all();

    const cards = db
      .select()
      .from(knowledgeCards)
      .where(eq(knowledgeCards.projectId, projectId))
      .all();

    const runs = db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.projectId, projectId))
      .orderBy(desc(agentRuns.createdAt))
      .limit(10)
      .all();

    return c.json({
      project,
      materials,
      cards,
      latestRun: runs[0] ?? null,
      runHistory: runs.map((r) => ({
        id: r.id,
        status: r.status,
        triggerReason: r.triggerReason,
        modelName: r.modelName,
        policyViolationsIntercepted: r.policyViolationsIntercepted,
        durationMs: r.durationMs,
        diffSummary: r.diffSummary,
        createdAt: r.createdAt,
      })),
    });
  })
  .post(
    "/projects/:projectId/materials",
    zValidator("json", createMaterialBodySchema),
    (c) => {
      const projectId = c.req.param("projectId");
      const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
      if (!project) {
        return c.json({ error: "项目不存在" }, 404);
      }

      const body = c.req.valid("json");
      const existingCount = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, projectId))
        .all().length;

      const now = Date.now();
      const materialId = `mat-user-${crypto.randomUUID().slice(0, 8)}`;
      const recordedAt =
        body.recordedAt ??
        new Date(now).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        });

      const created = {
        id: materialId,
        projectId,
        type: body.type,
        title: body.title,
        sourceAuthor: body.sourceAuthor,
        recordedAt,
        content: body.content,
        isUserAdded: true,
        sortOrder: existingCount + 1,
        updatedAt: now,
      };

      db.insert(sourceMaterials).values(created).run();
      return c.json({ material: created }, 201);
    },
  )
  .put(
    "/projects/:projectId/materials/:materialId",
    zValidator("json", updateMaterialBodySchema),
    (c) => {
      const { projectId, materialId } = c.req.param();
      const existing = db
        .select()
        .from(sourceMaterials)
        .where(and(eq(sourceMaterials.id, materialId), eq(sourceMaterials.projectId, projectId)))
        .get();
      if (!existing) {
        return c.json({ error: "材料不存在" }, 404);
      }

      const body = c.req.valid("json");
      const now = Date.now();
      db.update(sourceMaterials)
        .set({
          title: body.title ?? existing.title,
          sourceAuthor: body.sourceAuthor ?? existing.sourceAuthor,
          recordedAt: body.recordedAt ?? existing.recordedAt,
          content: body.content,
          updatedAt: now,
        })
        .where(eq(sourceMaterials.id, materialId))
        .run();

      const updated = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.id, materialId))
        .get();
      return c.json({ material: updated });
    },
  )
  .delete("/projects/:projectId/materials/:materialId", (c) => {
    const { projectId, materialId } = c.req.param();
    const existing = db
      .select()
      .from(sourceMaterials)
      .where(and(eq(sourceMaterials.id, materialId), eq(sourceMaterials.projectId, projectId)))
      .get();
    if (!existing) {
      return c.json({ error: "材料不存在" }, 404);
    }
    db.delete(sourceMaterials).where(eq(sourceMaterials.id, materialId)).run();
    return c.json({ ok: true, deletedId: materialId });
  })
  .post("/projects/:projectId/reset", (c) => {
    const projectId = c.req.param("projectId");
    if (projectId === "scene-c-yanhu") {
      seedSceneC(true);
      return c.json({ ok: true, message: "已重置场景 C 至初始状态" });
    }
    return c.json({ error: "仅支持重置预置演示项目" }, 400);
  })
  .patch(
    "/projects/:projectId/actions/:actionId",
    zValidator("json", toggleActionBodySchema),
    (c) => {
      const { projectId, actionId } = c.req.param();
      const { completed } = c.req.valid("json");
      const card = db
        .select()
        .from(knowledgeCards)
        .where(
          and(
            eq(knowledgeCards.projectId, projectId),
            eq(knowledgeCards.cardType, "action_roadmap"),
          ),
        )
        .get();
      if (!card) {
        return c.json({ error: "推进路线卡不存在" }, 404);
      }

      const payload = card.payload as unknown as ActionRoadmapPayload;
      const updatedActions = payload.actions.map((a) =>
        a.id === actionId ? { ...a, completed } : a,
      );
      const nextPayload = { ...payload, actions: updatedActions };
      db.update(knowledgeCards)
        .set({
          payload: nextPayload as unknown as Record<string, unknown>,
          updatedAt: Date.now(),
        })
        .where(eq(knowledgeCards.id, card.id))
        .run();

      return c.json({ ok: true, actions: updatedActions });
    },
  )
  .post(
    "/projects/:projectId/agent/run",
    zValidator("json", runAgentBodySchema),
    (c) => {
      const projectId = c.req.param("projectId");
      const body = c.req.valid("json");

      const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
      if (!project) {
        return c.json({ error: "项目不存在" }, 404);
      }

      const materials = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, projectId))
        .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
        .all();

      const previousRun = db
        .select()
        .from(agentRuns)
        .where(and(eq(agentRuns.projectId, projectId), eq(agentRuns.status, "completed")))
        .orderBy(desc(agentRuns.createdAt))
        .limit(1)
        .get();

      return streamSSE(c, async (stream) => {
        const abortController = new AbortController();
        stream.onAbort(() => {
          abortController.abort();
        });

        const sendEvent = async (event: AgentTraceEvent) => {
          await stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event),
          });
        };

        const runId = `run-${crypto.randomUUID().slice(0, 10)}`;
        const triggerReason = body.triggerReason ?? "用户手动触发重新整理知识卡片仓库";

        try {
          const result = await runKnowledgeVaultAgent({
            project,
            materials,
            triggerReason,
            llmOverride: body.llmOverride,
            signal: abortController.signal,
            onTrace: (ev) => {
              void sendEvent(ev);
            },
          });

          const { diffSummary, changeMap } = computeVaultDiff(
            previousRun?.vaultSnapshot,
            result.vault,
          );

          const now = Date.now();
          db.insert(agentRuns)
            .values({
              id: runId,
              projectId,
              status: "completed",
              triggerReason,
              modelName: result.modelName,
              traceEvents: result.traceEvents,
              diffSummary,
              vaultSnapshot: result.vault,
              policyViolationsIntercepted: result.policyViolationsIntercepted,
              durationMs: result.durationMs,
              createdAt: now,
            })
            .run();

          persistVaultCards({
            projectId,
            runId,
            vault: result.vault,
            changeMap,
          });

          db.update(projects)
            .set({
              currentStage: result.vault.truthReconciliation.projectStage,
              updatedAt: now,
            })
            .where(eq(projects.id, projectId))
            .run();

          await sendEvent({
            type: "complete",
            runId,
            durationMs: result.durationMs,
            diffSummary,
            timestamp: Date.now(),
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          db.insert(agentRuns)
            .values({
              id: runId,
              projectId,
              status: "failed",
              triggerReason,
              modelName: resolveLlmSettings(body.llmOverride).model,
              traceEvents: [
                {
                  type: "error",
                  message,
                  timestamp: Date.now(),
                },
              ],
              diffSummary: [],
              vaultSnapshot: null,
              policyViolationsIntercepted: 0,
              durationMs: 0,
              createdAt: Date.now(),
            })
            .run();

          await sendEvent({
            type: "error",
            message,
            timestamp: Date.now(),
          });
        }
      });
    },
  )
  .post("/projects/:projectId/ask", zValidator("json", askBodySchema), async (c) => {
    const projectId = c.req.param("projectId");
    const body = c.req.valid("json");

    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    const materials = db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, projectId))
      .orderBy(asc(sourceMaterials.sortOrder))
      .all();

    const latestRun = db
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.projectId, projectId), eq(agentRuns.status, "completed")))
      .orderBy(desc(agentRuns.createdAt))
      .limit(1)
      .get();

    try {
      const result = await askVaultAdvisor({
        project,
        materials,
        currentVault: latestRun?.vaultSnapshot ?? null,
        question: body.question,
        llmOverride: body.llmOverride,
      });
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

export const app = new Hono().route("/api", apiRoutes);
export type AppType = typeof app;

import crypto from "node:crypto";
import {
  type ActionRoadmapPayload,
  type AgentTraceEvent,
  type ChatStreamEvent,
  type ParsedFileResult,
  PersonRoleTypeSchema,
  SourceMaterialTypeSchema,
  type TechBoundaryPayload,
  type TruthReconciliationPayload,
} from "@cangting/shared";
import { zValidator } from "@hono/zod-validator";
import { and, asc, desc, eq } from "drizzle-orm";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { verifyDraftsAgainstPolicy } from "./agent/cangting-skill.js";
import { computeVaultDiff } from "./agent/diff-engine.js";
import {
  askVaultAdvisor,
  resolveLlmSettings,
  runKnowledgeVaultAgent,
} from "./agent/harness-runner.js";
import { runVaultChatTurn } from "./agent/vault-chat-runner.js";
import { db } from "./db/index.js";
import {
  type MaterialRow,
  agentRuns,
  chatMessages,
  knowledgeCards,
  projects,
  sourceMaterials,
} from "./db/schema.js";
import { CANGTING_BACKGROUND, createEmptyKnowledgeVault } from "./db/seed-data.js";
import { initializeProjectRecord, persistVaultCards, seedSceneC } from "./db/seed.js";
import { parseRawTextImport, parseUploadedFileBuffer } from "./vault/file-parser.js";
import {
  type StructuredVaultPatch,
  applyVaultPatch,
  buildDeterministicFactsWithAnchors,
  flagPeopleUnreadFromMaterials,
  getLatestCompletedVault,
  getPeopleGraph,
  getPersonDetail,
  getVaultNote,
  getVaultTree,
  markAllPeopleRead,
  markPersonRead,
  searchVault,
  syncObsidianVaultFromRun,
} from "./vault/vault-manager.js";

// Idempotent initialization so direct app.request() calls always see tables & Scene C seed
seedSceneC(false);

const createProjectBodySchema = z.object({
  name: z.string().trim().min(1, "项目名称不能为空").max(80),
  code: z.string().trim().max(30).optional(),
  ownerOrg: z.string().trim().min(1, "业主单位不能为空").max(80),
  channelOrg: z.string().trim().max(80).optional(),
  currentStage: z.string().trim().max(40).optional(),
  estimatedAmount: z.string().trim().max(60).optional(),
  sceneTag: z.string().trim().max(60).optional(),
});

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

const patchVaultNoteBodySchema = z.object({
  projectId: z.string().min(1).default("scene-c-yanhu"),
  path: z.string().min(1),
  operation: z.enum(["replace_text", "append_section", "overwrite_full"]).optional(),
  oldText: z.string().optional(),
  newText: z.string().optional(),
  heading: z.string().optional(),
  structuredPatch: z.record(z.unknown()).optional(),
  reason: z.string().min(1).max(300).default("用户手动编辑 Vault 笔记"),
});

const checkRedlinesBodySchema = z.object({
  projectId: z.string().min(1).default("scene-c-yanhu"),
  audienceType: z.enum(["owner", "channel_partner", "internal_rd", "internal_eng", "internal_biz"]),
  recipient: z.string().min(1),
  title: z.string().default("沟通草稿"),
  content: z.string(),
});

const markAllReadBodySchema = z
  .object({
    projectId: z.string().optional(),
  })
  .optional();

function collectUploadedFiles(body: Record<string, unknown>): File[] {
  const files: File[] = [];
  for (const val of Object.values(body)) {
    if (val instanceof File) {
      files.push(val);
    } else if (Array.isArray(val)) {
      for (const item of val) {
        if (item instanceof File) {
          files.push(item);
        }
      }
    }
  }
  return files;
}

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
    const allCards = db.select().from(knowledgeCards).all();
    const allMaterials = db
      .select({ projectId: sourceMaterials.projectId })
      .from(sourceMaterials)
      .all();

    const materialCountByProject = new Map<string, number>();
    for (const m of allMaterials) {
      materialCountByProject.set(m.projectId, (materialCountByProject.get(m.projectId) ?? 0) + 1);
    }

    const cardsByProject = new Map<string, typeof allCards>();
    for (const card of allCards) {
      const bucket = cardsByProject.get(card.projectId);
      if (bucket) bucket.push(card);
      else cardsByProject.set(card.projectId, [card]);
    }

    const enriched = list.map((p) => {
      const pCards = cardsByProject.get(p.id) ?? [];
      const truthCard = pCards.find((card) => card.cardType === "truth_reconciliation");
      const techCard = pCards.find((card) => card.cardType === "tech_boundary");
      const roadmapCard = pCards.find((card) => card.cardType === "action_roadmap");

      const truth = truthCard?.payload as unknown as TruthReconciliationPayload | undefined;
      const tech = techCard?.payload as unknown as TechBoundaryPayload | undefined;
      const roadmap = roadmapCard?.payload as unknown as ActionRoadmapPayload | undefined;

      const pendingActionCount = Array.isArray(roadmap?.actions)
        ? roadmap.actions.filter((a) => !a.completed).length
        : 0;
      const missingCount = Array.isArray(tech?.missingParameters)
        ? tech.missingParameters.length
        : 0;
      const highConflictCount = Array.isArray(truth?.conflicts)
        ? truth.conflicts.filter((conflict) => conflict.severity === "high").length
        : 0;

      return {
        ...p,
        stats: {
          pendingActionCount,
          blockerCount: missingCount + highConflictCount,
          materialCount: materialCountByProject.get(p.id) ?? 0,
          summary: typeof truth?.summary === "string" ? truth.summary : "",
        },
      };
    });

    return c.json({ projects: enriched });
  })
  .post("/projects", zValidator("json", createProjectBodySchema), (c) => {
    const body = c.req.valid("json");
    const existing = db.select().from(projects).all();
    let maxNum = 26114;
    for (const p of existing) {
      const m = p.code.match(/^CT-(\d+)$/i);
      if (m?.[1]) {
        const parsed = Number.parseInt(m[1], 10);
        if (Number.isFinite(parsed) && parsed > maxNum) maxNum = parsed;
      }
    }
    const code = (body.code && body.code.length > 0 ? body.code : `CT-${maxNum + 1}`).toUpperCase();
    const id = `proj-${crypto.randomUUID().slice(0, 8)}`;
    const channelOrg = body.channelOrg && body.channelOrg.length > 0 ? body.channelOrg : null;
    const currentStage =
      body.currentStage && body.currentStage.length > 0 ? body.currentStage : "需求摸底";
    const estimatedAmount =
      body.estimatedAmount && body.estimatedAmount.length > 0 ? body.estimatedAmount : "待评估";
    const sceneTag = body.sceneTag && body.sceneTag.length > 0 ? body.sceneTag : "自定义销售项目";

    const newProject = {
      id,
      code,
      name: body.name,
      sceneTag,
      ownerOrg: body.ownerOrg,
      channelOrg,
      salesRep: "林可",
      companyBackground: CANGTING_BACKGROUND,
      currentStage,
      estimatedAmount,
    };

    const emptyVault = createEmptyKnowledgeVault(newProject);
    initializeProjectRecord({
      project: newProject,
      materials: [],
      vault: emptyVault,
      runId: `run-init-${id}`,
      triggerReason: "新建项目初始化",
      welcomeMessage: `已创建项目 **${body.name}（${code}）**。当前尚无拜访材料，你可以直接拖入 \`.docx\` / \`.xlsx\` / \`.csv\` / \`.txt\` / \`.md\` 文件，或粘贴微信沟通与录音转写，让 Agent 自动提炼背景、能力边界、干系人与行动清单。`,
      skipGlobalPeopleUpsert: true,
      resetExisting: false,
    });

    const created = db.select().from(projects).where(eq(projects.id, id)).get();
    return c.json({ project: created }, 201);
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
  .post("/projects/:projectId/materials", zValidator("json", createMaterialBodySchema), (c) => {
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
  })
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
    if (
      projectId === "scene-c-yanhu" ||
      projectId === "cross-ct-26110" ||
      projectId === "scene-a-wanyu"
    ) {
      seedSceneC(true);
      return c.json({ ok: true, message: "已重置预置演示项目至初始状态" });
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
  .post("/projects/:projectId/agent/run", zValidator("json", runAgentBodySchema), (c) => {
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

        syncObsidianVaultFromRun({
          project,
          materials,
          vault: result.vault,
          previousVault: previousRun?.vaultSnapshot ?? null,
          source: "agent_ingest",
          resetVault: false,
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
  })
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
  })
  // ========================================================================
  // Step A: Obsidian People Graph, Vault Explorer, File Import & Chat SSE
  // ========================================================================
  .get("/people/graph", (c) => {
    const projectId = c.req.query("projectId") || undefined;
    const rawRole = c.req.query("roleType");
    const roleParsed = rawRole ? PersonRoleTypeSchema.safeParse(rawRole) : null;
    const roleType = roleParsed?.success ? roleParsed.data : undefined;
    const onlyUnread = c.req.query("onlyUnread") === "true" || c.req.query("onlyUnread") === "1";
    const onlyAlert = c.req.query("onlyAlert") === "true" || c.req.query("onlyAlert") === "1";
    const q = c.req.query("q") || undefined;

    const graph = getPeopleGraph({ projectId, roleType, onlyUnread, onlyAlert, q });
    return c.json(graph);
  })
  .post("/people/mark-all-read", async (c) => {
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
  .get("/people/:personId", (c) => {
    const personId = c.req.param("personId");
    const detail = getPersonDetail(personId);
    if (!detail) {
      return c.json({ error: "人物不存在" }, 404);
    }
    return c.json(detail);
  })
  .post("/people/:personId/mark-read", (c) => {
    const personId = c.req.param("personId");
    const updated = markPersonRead(personId);
    if (!updated) {
      return c.json({ error: "人物不存在" }, 404);
    }
    return c.json({ ok: true, person: updated });
  })
  .get("/vault/tree", (c) => {
    const projectId = c.req.query("projectId") || undefined;
    const notes = getVaultTree(projectId);
    return c.json({ notes });
  })
  .get("/vault/note", (c) => {
    const notePath = c.req.query("path");
    if (!notePath) {
      return c.json({ error: "缺少 path 查询参数" }, 400);
    }
    try {
      const note = getVaultNote(notePath);
      if (!note) {
        return c.json({ error: "笔记不存在" }, 404);
      }
      return c.json({ note });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  })
  .patch("/vault/note", zValidator("json", patchVaultNoteBodySchema), (c) => {
    const body = c.req.valid("json");
    const result = applyVaultPatch({
      projectId: body.projectId,
      notePath: body.path,
      operation: body.operation,
      oldText: body.oldText,
      newText: body.newText,
      heading: body.heading,
      structuredPatch: body.structuredPatch as StructuredVaultPatch | undefined,
      source: "user_edit",
      reason: body.reason,
    });
    if (result.policyBlocked) {
      return c.json(result, 422);
    }
    if (!result.ok) {
      return c.json(result, 400);
    }
    return c.json(result);
  })
  .post("/vault/check-redlines", zValidator("json", checkRedlinesBodySchema), (c) => {
    const body = c.req.valid("json");
    const vault = getLatestCompletedVault(body.projectId);
    const audit = verifyDraftsAgainstPolicy({
      drafts: [
        {
          id: "live-check",
          audienceType: body.audienceType,
          recipient: body.recipient,
          channel: "wechat",
          title: body.title,
          purpose: "实时红线检测",
          content: body.content,
          policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
        },
      ],
      stakeholderProtocol: vault?.stakeholderProtocol,
      truthReconciliation: vault?.truthReconciliation,
    });
    const first = audit.draftResults[0];
    return c.json({
      passed: audit.passed,
      checkedRules: first?.checkedRules ?? [],
      violations: audit.allViolations,
    });
  })
  .get("/vault/search", (c) => {
    const q = c.req.query("q") ?? "";
    const projectId = c.req.query("projectId") || undefined;
    const rawCat = c.req.query("category");
    const category =
      rawCat === "notes" || rawCat === "materials" || rawCat === "people" ? rawCat : "all";
    const hits = searchVault({ query: q, projectId, category });
    return c.json({ query: q, hits });
  })
  .get("/projects/:projectId/vault-overview", (c) => {
    const projectId = c.req.param("projectId");
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }
    const notes = getVaultTree(projectId);
    const people = getPeopleGraph({ projectId }).people;
    const materials = db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, projectId))
      .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
      .all();
    const runs = db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.projectId, projectId))
      .orderBy(desc(agentRuns.createdAt))
      .limit(20)
      .all();
    const latestVault = getLatestCompletedVault(projectId);
    const deterministicFacts = latestVault
      ? buildDeterministicFactsWithAnchors(latestVault, materials)
      : [];

    return c.json({
      project,
      notes,
      people,
      snapshots: runs.map((r) => ({
        id: r.id,
        status: r.status,
        triggerReason: r.triggerReason,
        modelName: r.modelName,
        diffSummary: r.diffSummary,
        policyViolationsIntercepted: r.policyViolationsIntercepted,
        durationMs: r.durationMs,
        createdAt: r.createdAt,
      })),
      deterministicFacts,
      materials,
    });
  })
  .post("/projects/:projectId/files/parse", async (c) => {
    const projectId = c.req.param("projectId");
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    try {
      const contentType = c.req.header("content-type") ?? "";
      const parsed: ParsedFileResult[] = [];

      if (contentType.includes("multipart/form-data")) {
        const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
        const files = collectUploadedFiles(formBody);
        if (files.length === 0) {
          return c.json({ error: "未检测到上传文件" }, 400);
        }
        for (const f of files) {
          const buf = Buffer.from(await f.arrayBuffer());
          parsed.push(await parseUploadedFileBuffer({ fileName: f.name, buffer: buf }));
        }
      } else {
        const json = (await c.req.json()) as {
          fileName?: string;
          base64?: string;
          rawText?: string;
        };
        if (json.base64 && json.fileName) {
          const buf = Buffer.from(json.base64, "base64");
          parsed.push(await parseUploadedFileBuffer({ fileName: json.fileName, buffer: buf }));
        } else if (json.rawText) {
          parsed.push(parseRawTextImport({ rawText: json.rawText, fileName: json.fileName }));
        } else {
          return c.json({ error: "请提供上传文件、base64 或 rawText" }, 400);
        }
      }

      return c.json({ parsed });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  })
  .post("/projects/:projectId/materials/import", async (c) => {
    const projectId = c.req.param("projectId");
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    try {
      const contentType = c.req.header("content-type") ?? "";
      const parsed: ParsedFileResult[] = [];

      if (contentType.includes("multipart/form-data")) {
        const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
        const files = collectUploadedFiles(formBody);
        const rawText = typeof formBody.rawText === "string" ? formBody.rawText : "";
        for (const f of files) {
          const buf = Buffer.from(await f.arrayBuffer());
          parsed.push(await parseUploadedFileBuffer({ fileName: f.name, buffer: buf }));
        }
        if (rawText.trim()) {
          parsed.push(parseRawTextImport({ rawText }));
        }
      } else {
        const json = (await c.req.json()) as {
          fileName?: string;
          base64?: string;
          rawText?: string;
          title?: string;
          sourceAuthor?: string;
        };
        if (json.base64 && json.fileName) {
          const buf = Buffer.from(json.base64, "base64");
          parsed.push(await parseUploadedFileBuffer({ fileName: json.fileName, buffer: buf }));
        } else if (json.rawText) {
          parsed.push(
            parseRawTextImport({
              rawText: json.rawText,
              fileName: json.fileName,
              title: json.title,
              sourceAuthor: json.sourceAuthor,
            }),
          );
        }
      }

      if (parsed.length === 0) {
        return c.json({ error: "未提供可导入的文件或文本" }, 400);
      }

      const existingCount = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, projectId))
        .all().length;
      const now = Date.now();
      const created: MaterialRow[] = parsed.map((p, idx) => ({
        id: `mat-imp-${crypto.randomUUID().slice(0, 8)}`,
        projectId,
        type: p.inferredType,
        title: p.inferredTitle,
        sourceAuthor: p.inferredAuthor,
        recordedAt: p.inferredRecordedAt,
        content: p.content,
        isUserAdded: true,
        sortOrder: existingCount + idx + 1,
        updatedAt: now,
      }));

      for (const row of created) {
        db.insert(sourceMaterials).values(row).run();
      }
      const affectedPeople = flagPeopleUnreadFromMaterials(projectId, created);

      return c.json({ materials: created, parsed, affectedPeople }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  })
  .get("/projects/:projectId/chat/messages", (c) => {
    const projectId = c.req.param("projectId");
    const messages = db
      .select()
      .from(chatMessages)
      .where(eq(chatMessages.projectId, projectId))
      .orderBy(asc(chatMessages.createdAt))
      .all();
    return c.json({ messages });
  })
  .post("/projects/:projectId/chat/stream", async (c) => {
    const projectId = c.req.param("projectId");
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    const contentType = c.req.header("content-type") ?? "";
    let message = "";
    let mode: "auto" | "chat" | "ingest" = "auto";
    let llmOverride: { apiKey?: string; baseURL?: string; model?: string } | undefined;
    const uploads: Array<{ fileName: string; buffer: Buffer }> = [];

    if (contentType.includes("multipart/form-data")) {
      const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
      message = typeof formBody.message === "string" ? formBody.message : "";
      const rawMode = typeof formBody.mode === "string" ? formBody.mode : "auto";
      mode = rawMode === "chat" || rawMode === "ingest" ? rawMode : "auto";
      if (typeof formBody.llmOverride === "string" && formBody.llmOverride.trim()) {
        try {
          llmOverride = JSON.parse(formBody.llmOverride) as typeof llmOverride;
        } catch {
          // ignore malformed override json
        }
      }
      for (const f of collectUploadedFiles(formBody)) {
        uploads.push({
          fileName: f.name,
          buffer: Buffer.from(await f.arrayBuffer()),
        });
      }
    } else {
      const json = (await c.req.json()) as {
        message?: string;
        mode?: "auto" | "chat" | "ingest";
        llmOverride?: { apiKey?: string; baseURL?: string; model?: string };
      };
      message = json.message ?? "";
      mode = json.mode ?? "auto";
      llmOverride = json.llmOverride;
    }

    if (!message.trim() && uploads.length === 0) {
      return c.json({ error: "消息内容和上传文件不能同时为空" }, 400);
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

export const app = new Hono().route("/api", apiRoutes);
export type AppType = typeof app;

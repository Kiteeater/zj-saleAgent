import crypto from "node:crypto";
import type { TruthReconciliationPayload } from "@cangting/shared";
import {
  type ActionRoadmapPayload,
  ActionSideSchema,
  type AgentTraceEvent,
  AttentionCommandSchema,
  BusinessCommandSchema,
  type ChatStreamEvent,
  ConfirmArchiveJobInputSchema,
  type ConversationAudience,
  type ConversationPageContext,
  ConversationPageContextSchema,
  type ConversationScope,
  ConversationScopeSchema,
  type ConversationTurnMode,
  CreateConversationInputSchema,
  CreateConversationTurnInputSchema,
  DraftReviewInputSchema,
  FollowCommandSchema,
  type ParsedFileResult,
  PersonRoleTypeSchema,
  ProjectCreateInputSchema,
  SourceMaterialTypeSchema,
  firstAction,
} from "@cangting/shared";
import { zValidator } from "@hono/zod-validator";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { askVaultAdvisor } from "./agent/agents/advisor.js";
import { runKnowledgeVaultAgent } from "./agent/agents/vault-builder.js";
import { runVaultChatTurn } from "./agent/agents/vault-chat.js";
import {
  createConversation,
  getConversationMessages,
  listConversations,
  mapStoredChatMessageRow,
  runScopedConversationTurn,
} from "./agent/conversation-service.js";
import { resolveLlmSettings } from "./agent/runtime/settings.js";

import {
  getHarnessFeatureFlag,
  resolveOperatorContext,
  resolveSingleProjectTurnScope,
} from "./agent/harness-flags.js";
import { allowed, handleAttention } from "./attention.js";
import { briefingWindow, dailyBriefing } from "./daily-briefing.js";
import { db, ensureTables, sqlite } from "./db/index.js";
import {
  type MaterialRow,
  agentRuns,
  chatMessages,
  conversations,
  knowledgeCards,
  personProjectMemberships,
  projects,
  rawMaterials,
  sourceMaterials,
  vaultRevisions,
} from "./db/schema.js";
import { seedSceneC } from "./db/seed.js";
import { todayBoard } from "./today.js";
import {
  cancelArchiveJob,
  confirmArchiveJob,
  getArchiveJob,
  listArchiveJobEvents,
  listArchiveJobs,
  resumeArchiveJob,
  retryArchiveJob,
  submitArchiveJob,
  subscribeArchiveJobEvents,
} from "./vault/archive-jobs.js";
import { persistVaultCards } from "./vault/cards.js";
import { prepareContact } from "./vault/contact-prep.js";
import { decisionRoutes } from "./vault/decision-chain.js";
import { syncMaterialSegmentsForProject } from "./vault/derived-index.js";
import { computeVaultDiff } from "./vault/diff-engine.js";
import { reviewDraft } from "./vault/draft-review.js";
import { parseRawTextImport, parseUploadedFileBuffer } from "./vault/file-parser.js";
import { transition } from "./vault/follow-up.js";
import { attentionEnabled } from "./vault/impact-planner.js";
import { isVaultWriteFrozen, recordBlockedWriteAttempt } from "./vault/migration-service.js";
import { lockVaultNoteBlock } from "./vault/note-blocks.js";
import { decideBusiness } from "./vault/publish-service.js";
import {
  VaultIntegrityError,
  getProjectCurrentRevisionId,
  isMaterialReadonly,
  listStructuredFactsForProject,
  persistRawBinaryToDisk,
  persistRawTextToDisk,
  recordRawMaterialSource,
  sha256Hex,
} from "./vault/publish-service.js";
import { listSalesActions, mergeActions } from "./vault/sales-actions.js";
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

ensureTables();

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

const patchActionBodySchema = z
  .object({
    followUp: FollowCommandSchema.optional(),
    expectedVersion: z.number().int().nonnegative().optional(),
    completed: z.boolean().optional(),
    confirmed: z.boolean().optional(),
    title: z.string().trim().min(1).max(500).optional(),
    details: z.string().trim().max(5000).optional(),
    deadline: z.string().trim().min(1).max(100).optional(),
    owner: z.string().trim().min(1).max(100).optional(),
    targetParty: z.string().trim().min(1).max(100).optional(),
    side: ActionSideSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).some((key) => key !== "expectedVersion"));

const patchVaultNoteBodySchema = z.object({
  expectedVersion: z.number().int().positive().optional(),
  projectId: z.string().min(1),
  path: z.string().min(1),
  operation: z.enum(["replace_text", "append_section", "overwrite_full"]).optional(),
  oldText: z.string().optional(),
  newText: z.string().optional(),
  heading: z.string().optional(),
  blockId: z.string().min(1).max(120).optional(),
  lockBlock: z.boolean().optional(),
  operator: z.string().min(1).max(80).optional(),
  structuredPatch: z.record(z.unknown()).optional(),
  reason: z.string().min(1).max(300).default("用户手动编辑 Vault 笔记"),
});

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

const markAllReadBodySchema = z
  .object({
    projectId: z.string().optional(),
  })
  .optional();

function isDemoSeedEnabled(): boolean {
  return process.env.ENABLE_DEMO_SEED === "1" || process.env.ENABLE_DEMO_SEED === "true";
}

function computeProjectPipelineMeta(params: {
  stageText: string;
  materialCount: number;
  totalActions: number;
  completedActions: number;
}): {
  stageIndex: number;
  stageLabel: string;
  readinessPct: number;
} {
  const { stageText, materialCount, totalActions, completedActions } = params;
  if (materialCount === 0) {
    return { stageIndex: 1, stageLabel: "初次摸底", readinessPct: 10 };
  }
  let stageIndex = 2;
  if (/(签约|合同|交付|验收|成交)/.test(stageText)) {
    stageIndex = 5;
  } else if (/(排期|借测|进场|演示)/.test(stageText)) {
    stageIndex = 4;
  } else if (/(报价|估价|商务)/.test(stageText) && !/暂缓/.test(stageText)) {
    stageIndex = 3;
  } else if (totalActions > 0 && completedActions === totalActions) {
    stageIndex = 3;
  } else {
    stageIndex = 2;
  }
  const labels = ["", "初次摸底", "核实纠偏", "分项报价", "工程排期", "签约交付"];
  const actionRatio = totalActions > 0 ? completedActions / totalActions : 0;
  const stageBase = (stageIndex - 1) * 20;
  const withinStage = Math.round(actionRatio * 20);
  const readinessPct = Math.min(98, Math.max(12, stageBase + withinStage));
  return {
    stageIndex,
    stageLabel: labels[stageIndex] ?? "核实纠偏",
    readinessPct,
  };
}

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

function assertArchiveIntent(projectId: string, body: Record<string, unknown>) {
  if (!attentionEnabled(projectId)) return;
  if (
    (body.mode !== undefined && body.mode !== "ingest") ||
    (body.projectId !== undefined && body.projectId !== projectId) ||
    body.compare ||
    body.entity ||
    body.projectIds ||
    body.scope
  )
    throw new Error("请先选择一个归档项目");
}
const apiRoutes = new Hono()
  .use("*", cors())
  .use("/projects/:projectId/*", async (c, next) => {
    const thread = c.req.query("conversation") ?? "default";
    if (!["default", "second"].includes(thread)) {
      const op = resolveOperatorContext(c.req.header("x-operator-id"));
      const id = c.req.param("projectId");
      const conv = db.select().from(conversations).where(eq(conversations.id, thread)).get();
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
  })
  .get("/health", (c) => {
    const cfg = resolveLlmSettings();
    return c.json({
      ok: true,
      llmConfigured: Boolean(cfg.apiKey),
      model: cfg.model,
      baseURL: cfg.baseURL,
      demoSeedEnabled: isDemoSeedEnabled(),
      harness: "@deepseek-ai/dsh-agent-loop@0.3.0-rc.5 (sandbox-free)",
    });
  })
  .get("/daily-briefing", zValidator("query", briefingWindow), (c) => {
    c.header("Cache-Control", "no-store");
    const op = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!op.ok) return c.json({ error: "无权访问" }, 403);
    const q = c.req.valid("query");
    return c.json(
      dailyBriefing({ ...q, scope: q.scope.filter((id) => op.context.allowedProjectIds.has(id)) }),
    );
  })
  .get("/projects", (c) => {
    const operator = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!operator.ok) return c.json({ error: "无权访问" }, 403);
    const list = db
      .select()
      .from(projects)
      .orderBy(desc(projects.updatedAt), asc(projects.code))
      .all();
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

    const enriched = list
      .filter((p) => allowed(p.id) && operator.context.allowedProjectIds.has(p.id))
      .map((p) => {
        const pCards = cardsByProject.get(p.id) ?? [];
        const truthCard = pCards.find((card) => card.cardType === "truth_reconciliation");
        const roadmapCard = pCards.find((card) => card.cardType === "action_roadmap");

        const truth = truthCard?.payload as unknown as TruthReconciliationPayload | undefined;
        const roadmap = roadmapCard?.payload as unknown as ActionRoadmapPayload | undefined;

        const actions = Array.isArray(roadmap?.actions) ? roadmap.actions : [];
        const pendingActions = actions.filter((a) => !a.completed);
        const pendingActionCount = pendingActions.length;
        const totalActionCount = actions.length;
        const completedActionCount = totalActionCount - pendingActionCount;
        const highConflictCount = Array.isArray(truth?.conflicts)
          ? truth.conflicts.filter((conflict) => conflict.severity === "high").length
          : 0;
        const materialCount = materialCountByProject.get(p.id) ?? 0;

        const topPending = firstAction(actions);
        const stageText = truth?.projectStage || p.currentStage;
        const pipeline = computeProjectPipelineMeta({
          stageText,
          materialCount,
          totalActions: totalActionCount,
          completedActions: completedActionCount,
        });

        const urgentCount = pendingActions.filter((a) => a.urgency === "urgent").length;

        return {
          ...p,
          attentionEnabled: attentionEnabled(p.id),
          materialCount,
          noteCount: getVaultTree(p.id).filter((n) => n.category === "projects").length,
          peopleCount: getPeopleGraph({ projectId: p.id, excludeSales: true }).people.length,
          currentRevisionId: getProjectCurrentRevisionId(p.id),
          stats: {
            pendingActionCount,
            totalActionCount,
            completedActionCount,
            highConflictCount,
            blockerCount: highConflictCount,
            urgentCount,
            materialCount,
            nextDeadline: topPending?.deadline ?? null,
            nextActionTitle: topPending?.title ?? null,
            stageIndex: pipeline.stageIndex,
            stageLabel: pipeline.stageLabel,
            readinessPct: pipeline.readinessPct,
            summary: typeof truth?.summary === "string" ? truth.summary : "",
          },
        };
      })
      .sort((a, b) => {
        const aUrg =
          (a.stats.urgentCount ?? 0) * 10 +
          (a.stats.highConflictCount ?? 0) * 3 +
          (a.stats.pendingActionCount ?? 0);
        const bUrg =
          (b.stats.urgentCount ?? 0) * 10 +
          (b.stats.highConflictCount ?? 0) * 3 +
          (b.stats.pendingActionCount ?? 0);
        if (bUrg !== aUrg) return bUrg - aUrg;
        return b.updatedAt - a.updatedAt;
      });

    return c.json({ projects: enriched });
  })
  .post("/projects", zValidator("json", ProjectCreateInputSchema), (c) => {
    const body = c.req.valid("json");
    const now = Date.now();
    const id = `proj-${crypto.randomUUID().slice(0, 8)}`;
    const maxCode = db
      .select({ code: projects.code })
      .from(projects)
      .all()
      .reduce((n, p) => Math.max(n, Number(/^CT-(\d{1,10})$/i.exec(p.code)?.[1] ?? 0)), 26114);
    const created = {
      id,
      code: body.code || `CT-${maxCode + 1}`,
      name: body.name,
      sceneTag: body.sceneTag,
      ownerOrg: body.ownerOrg,
      channelOrg: body.channelOrg ?? null,
      salesRep: body.salesRep,
      companyBackground: body.companyBackground,
      currentStage: body.currentStage,
      estimatedAmount: body.estimatedAmount,
      updatedAt: now,
    };
    db.insert(projects).values(created).run();
    return c.json(
      {
        project: {
          ...created,
          materialCount: 0,
          noteCount: 0,
          peopleCount: 0,
          currentRevisionId: null,
        },
      },
      201,
    );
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
    try {
      syncMaterialSegmentsForProject(projectId, getProjectCurrentRevisionId(projectId));
    } catch {}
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
      if (isMaterialReadonly(materialId)) {
        return c.json({ error: "原始材料为只读凭证，禁止修改，请通过新增材料纠正" }, 403);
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
    if (isMaterialReadonly(materialId)) {
      return c.json({ error: "原始材料为只读凭证，禁止删除" }, 403);
    }
    db.delete(sourceMaterials).where(eq(sourceMaterials.id, materialId)).run();
    return c.json({ ok: true, deletedId: materialId });
  })
  .post("/projects/:projectId/reset", (c) => {
    const projectId = c.req.param("projectId");
    if (!["scene-c-yanhu", "cross-ct-26110", "scene-a-wanyu"].includes(projectId)) {
      return c.json({ error: "仅支持重置预置演示项目" }, 400);
    }
    const existingDemo = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!isDemoSeedEnabled() && !existingDemo) {
      return c.json({ error: "未启用演示模式，禁止通过 reset 注入预置数据" }, 403);
    }
    seedSceneC(true);
    return c.json({ ok: true, message: "已重置场景 C 至初始状态" });
  })
  .get("/today", (c) => {
    const op = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!op.ok) return c.json({ error: "无权访问" }, 403);
    c.header("Cache-Control", "no-store");
    return c.json(todayBoard(op.context.allowedProjectIds));
  })
  .get("/actions", (c) => {
    const op = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!op.ok) return c.json({ error: "无权访问" }, 403);
    const items = listSalesActions().filter(
      (i) => allowed(i.projectId) && op.context.allowedProjectIds.has(i.projectId),
    );
    const refs = new Map(
      [...new Set(items.map((i) => i.projectId))]
        .filter(attentionEnabled)
        .flatMap((id) =>
          listArchiveJobs(id).flatMap((j) =>
            j.attention?.actionId ? [[`${id}:${j.attention.actionId}`, j.attention] as const] : [],
          ),
        ),
    );
    return c.json({
      items: items.map((i) => ({ ...i, attention: refs.get(`${i.projectId}:${i.action.id}`) })),
    });
  })
  .post(
    "/projects/:projectId/archive-jobs/:taskId/attention",
    zValidator("json", AttentionCommandSchema),
    (c) => {
      const { projectId, taskId } = c.req.param();
      const attention = handleAttention(projectId, taskId, c.req.valid("json"), () =>
        getArchiveJob(projectId, taskId),
      );
      return attention
        ? c.json({ attention })
        : c.json({ error: "事项已变化或即将到期，请重新核对" }, 409);
    },
  )
  .patch(
    "/projects/:projectId/actions/:actionId",
    zValidator("json", patchActionBodySchema),
    (c) => {
      const { projectId, actionId } = c.req.param();
      const { expectedVersion, followUp, ...patch } = c.req.valid("json");
      const operator = resolveOperatorContext(c.req.header("x-operator-id"));
      if (!operator.ok || !operator.context.allowedProjectIds.has(projectId))
        return c.json({ error: "无权访问" }, 403);
      return sqlite
        .transaction(() => {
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
          const current = payload.actions.find((a) => a.id === actionId);
          if (!current) return c.json({ error: "待办不存在" }, 404);
          const enabled = attentionEnabled(projectId) || !!followUp || !!current.history?.length;
          const prior = followUp && current.history?.find((h) => h.command.key === followUp.key);
          if (prior)
            return JSON.stringify(prior.command) === JSON.stringify(followUp) &&
              prior.actor === operator.context.operatorId
              ? c.json({ ok: true, actions: payload.actions })
              : c.json({ error: "重复操作不一致" }, 409);
          if (followUp && (expectedVersion === undefined || Object.keys(patch).length))
            return c.json({ error: "请单独核对跟进版本" }, 400);
          if (
            !followUp &&
            patch.completed !== undefined &&
            (current.follow || current.reviewReason) &&
            patch.completed !== current.completed
          )
            return c.json({ error: "请在跟进里确认解决或撤销" }, 409);
          if (
            !followUp &&
            patch.targetParty &&
            patch.targetParty !== current.targetParty &&
            current.binding
          )
            return c.json({ error: "请先撤销草稿关联" }, 409);
          if (
            !followUp &&
            current.manual &&
            Object.entries(patch).every(([k, v]) => current[k as keyof typeof current] === v)
          )
            return c.json({ ok: true, actions: payload.actions });
          if (enabled && (expectedVersion ?? 0) !== (current.actionVersion ?? 0))
            return c.json({ error: "行动版本已变化，请刷新后重新比较" }, 409);
          const changed = followUp
            ? transition(projectId, current, followUp, operator.context.operatorId)
            : patch;
          if (!changed) return c.json({ error: "状态、版本或原话不匹配，请重新核对" }, 409);
          const updatedActions = payload.actions.map((a) =>
            a.id === actionId
              ? {
                  ...a,
                  ...changed,
                  manual: true,
                  ...(enabled ? { actionVersion: (a.actionVersion ?? 0) + 1 } : {}),
                }
              : a,
          );
          const nextPayload = { ...payload, actions: updatedActions };
          let runId = card.runId;
          if (enabled) {
            const previous = db
              .select()
              .from(agentRuns)
              .where(and(eq(agentRuns.projectId, projectId), eq(agentRuns.status, "completed")))
              .orderBy(desc(agentRuns.createdAt))
              .get();
            if (!previous?.vaultSnapshot) return c.json({ error: "缺少行动基线" }, 409);
            runId = crypto.randomUUID();
            db.insert(agentRuns)
              .values({
                ...previous,
                id: runId,
                modelName: "local-user",
                triggerReason: `人工修订行动 ${actionId}`,
                traceEvents: [],
                diffSummary: [],
                vaultSnapshot: { ...previous.vaultSnapshot, actionRoadmap: nextPayload },
                createdAt: Math.max(Date.now(), previous.createdAt + 1),
              })
              .run();
          }
          db.update(knowledgeCards)
            .set({
              runId,
              payload: nextPayload as unknown as Record<string, unknown>,
              updatedAt: Date.now(),
            })
            .where(eq(knowledgeCards.id, card.id))
            .run();

          return c.json({ ok: true as const, actions: updatedActions });
        })
        .immediate();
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

        result.vault.actionRoadmap = mergeActions(
          projectId,
          result.vault.actionRoadmap.actions,
          materials,
        );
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

    try {
      const result = await askVaultAdvisor({
        project,
        materials,
        currentVault: getLatestCompletedVault(projectId),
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
    const excludeSales =
      c.req.query("excludeSales") === "true" || c.req.query("excludeSales") === "1";
    const q = c.req.query("q") || undefined;

    const graph = getPeopleGraph({ projectId, roleType, onlyUnread, onlyAlert, excludeSales, q });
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
  .get("/people/:personId/contact-prep", (c) => {
    const projectId = c.req.query("projectId");
    if (!projectId) return c.json({ error: "请选择项目" }, 400);
    const prep = prepareContact(c.req.param("personId"), projectId);
    c.header("Cache-Control", "no-store");
    return prep ? c.json(prep) : c.json({ error: "未找到该项目的人物成员记录" }, 404);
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
    const notePath = c.req.query("path") || c.req.query("noteId");
    if (!notePath) {
      return c.json({ error: "缺少 path 或 noteId 查询参数" }, 400);
    }
    try {
      const note = getVaultNote(notePath);
      if (!note) {
        return c.json({ error: "笔记不存在" }, 404);
      }
      return c.json({ note });
    } catch (err) {
      if (err instanceof VaultIntegrityError) {
        return c.json(
          {
            error: err.message,
            frozen: true,
            revisionId: err.revisionId,
          },
          503,
        );
      }
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  })
  .patch("/vault/note", zValidator("json", patchVaultNoteBodySchema), (c) => {
    const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!opRes.ok) {
      return c.json({ error: opRes.error }, opRes.status);
    }
    const body = c.req.valid("json");
    if (!opRes.context.allowedProjectIds.has(body.projectId)) {
      return c.json({ error: "无权编辑该项目笔记" }, 403);
    }
    const note = getVaultTree(body.projectId).find((n) => n.path === body.path);
    if (!note) return c.json({ error: "该项目中未找到笔记" }, 404);
    if (note.frozen) return c.json({ error: "该版本已冻结" }, 503);
    if (body.expectedVersion !== undefined && body.expectedVersion !== note.version)
      return c.json({ error: "笔记版本已更新，请重新载入后再保存" }, 409);

    if (body.lockBlock && body.blockId) {
      const heading = body.heading?.trim() || body.blockId;
      const content = body.newText ?? "";
      const locked = lockVaultNoteBlock({
        projectId: body.projectId,
        notePath: body.path,
        blockId: body.blockId,
        heading,
        content,
        operator: body.operator ?? opRes.context.operatorId,
        reason: body.reason,
      });
      return c.json({
        ok: true,
        note: getVaultNote(body.path),
        lockedBlock: locked.block,
        noteHash: locked.noteHash,
      });
    }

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
  )
  .get("/vault/search", (c) => {
    const q = c.req.query("q") ?? "";
    const projectId = c.req.query("projectId") || undefined;
    const rawCat = c.req.query("category");
    const category =
      rawCat === "notes" || rawCat === "materials" || rawCat === "people" ? rawCat : "all";
    const hits = searchVault({ query: q, projectId, category });
    return c.json({ query: q, hits });
  })
  .route("/projects", decisionRoutes)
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
    const structuredProjectFacts = listStructuredFactsForProject(projectId);
    const legacyFacts = latestVault
      ? buildDeterministicFactsWithAnchors(latestVault, materials)
      : [];
    const mergedFactMap = new Map(structuredProjectFacts.map((f) => [f.id, f]));
    for (const lf of legacyFacts) {
      if (!mergedFactMap.has(lf.id)) {
        mergedFactMap.set(lf.id, lf);
      }
    }
    const deterministicFacts = [...mergedFactMap.values()];

    return c.json({
      project,
      attentionEnabled: attentionEnabled(projectId),
      currentRevisionId: getProjectCurrentRevisionId(projectId),
      notes,
      people,
      snapshots: [
        ...db
          .select()
          .from(vaultRevisions)
          .where(
            and(eq(vaultRevisions.projectId, projectId), eq(vaultRevisions.source, "user_edit")),
          )
          .orderBy(desc(vaultRevisions.createdAt))
          .limit(20)
          .all()
          .map((r) => ({
            id: r.id,
            status: "completed",
            triggerReason: r.summary,
            modelName: "手动修订",
            diffSummary: [{ cardType: "manual", cardTitle: r.notePath, summary: r.afterExcerpt }],
            policyViolationsIntercepted: 0,
            durationMs: null,
            createdAt: r.createdAt,
          })),
        ...runs.map((r) => ({
          id: r.id,
          status: r.status,
          triggerReason: r.triggerReason,
          modelName: r.modelName,
          diffSummary: r.diffSummary,
          policyViolationsIntercepted: r.policyViolationsIntercepted,
          durationMs: r.durationMs,
          createdAt: r.createdAt,
        })),
      ]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, 20),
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
      const entries: Array<{
        parsed: ParsedFileResult;
        rawBuffer?: Buffer;
        mimeType: string;
        sourceType: "paste" | "upload";
      }> = [];

      if (contentType.includes("multipart/form-data")) {
        const formBody = (await c.req.parseBody({ all: true })) as Record<string, unknown>;
        const files = collectUploadedFiles(formBody);
        const rawText = typeof formBody.rawText === "string" ? formBody.rawText : "";
        for (const f of files) {
          const buf = Buffer.from(await f.arrayBuffer());
          entries.push({
            parsed: await parseUploadedFileBuffer({ fileName: f.name, buffer: buf }),
            rawBuffer: buf,
            mimeType: f.type || "application/octet-stream",
            sourceType: "upload",
          });
        }
        if (rawText.trim()) {
          entries.push({
            parsed: parseRawTextImport({ rawText }),
            mimeType: "text/plain; charset=utf-8",
            sourceType: "paste",
          });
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
          entries.push({
            parsed: await parseUploadedFileBuffer({ fileName: json.fileName, buffer: buf }),
            rawBuffer: buf,
            mimeType: "application/octet-stream",
            sourceType: "upload",
          });
        } else if (json.rawText) {
          entries.push({
            parsed: parseRawTextImport({
              rawText: json.rawText,
              fileName: json.fileName,
              title: json.title,
              sourceAuthor: json.sourceAuthor,
            }),
            mimeType: "text/plain; charset=utf-8",
            sourceType: "paste",
          });
        }
      }

      if (entries.length === 0) {
        return c.json({ error: "未提供可导入的文件或文本" }, 400);
      }

      const existingCount = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, projectId))
        .all().length;
      const now = Date.now();
      const created: MaterialRow[] = [];
      const parsed: ParsedFileResult[] = [];

      for (let idx = 0; idx < entries.length; idx++) {
        const entry = entries[idx];
        if (!entry) continue;
        const p = entry.parsed;
        parsed.push(p);
        const contentHash = sha256Hex(p.content);
        const existingRaw = db
          .select()
          .from(rawMaterials)
          .where(
            and(eq(rawMaterials.projectId, projectId), eq(rawMaterials.contentHash, contentHash)),
          )
          .get();

        if (existingRaw) {
          recordRawMaterialSource({
            materialId: existingRaw.materialId,
            projectId,
            contentHash,
            sourceType: entry.sourceType,
            sourceKind: "evidence",
            fileName: p.fileName,
            sourceAuthor: p.inferredAuthor,
            mimeType: entry.mimeType,
            byteSize: entry.rawBuffer?.byteLength ?? Buffer.byteLength(p.content, "utf8"),
          });
          const existingMat = db
            .select()
            .from(sourceMaterials)
            .where(eq(sourceMaterials.id, existingRaw.materialId))
            .get();
          if (existingMat) created.push(existingMat);
          continue;
        }

        const matId = `mat-imp-${crypto.randomUUID().slice(0, 8)}`;
        const row: MaterialRow = {
          id: matId,
          projectId,
          type: p.inferredType,
          title: p.inferredTitle,
          sourceAuthor: p.inferredAuthor,
          recordedAt: p.inferredRecordedAt,
          content: p.content,
          isUserAdded: true,
          sortOrder: existingCount + idx + 1,
          updatedAt: now,
        };
        const persisted = entry.rawBuffer
          ? persistRawBinaryToDisk({
              project,
              materialId: matId,
              buffer: entry.rawBuffer,
              ext: p.extension || ".bin",
            })
          : persistRawTextToDisk({
              project,
              materialId: matId,
              rawText: p.content,
              fileName: p.fileName,
            });
        db.insert(sourceMaterials).values(row).run();
        db.insert(rawMaterials)
          .values({
            materialId: matId,
            projectId,
            contentHash,
            rawPath: persisted.rawPath,
            sourceType: entry.sourceType,
            fileName: p.fileName,
            mimeType: entry.mimeType,
            byteSize: persisted.byteSize,
            parseVersion: p.coordinateMap?.parseVersion ?? 1,
            coordinateMap: (p.coordinateMap ?? {
              format: "text",
              parseVersion: 1,
              lineCount: 1,
              charLength: p.content.length,
              lineOffsets: [0],
            }) as unknown as Record<string, unknown>,
            linkedTaskId: null,
            readonly: true,
            isHistoricalExtract: false,
            createdAt: now,
          })
          .run();
        recordRawMaterialSource({
          materialId: matId,
          projectId,
          contentHash,
          sourceType: entry.sourceType,
          sourceKind: "evidence",
          fileName: p.fileName,
          sourceAuthor: p.inferredAuthor,
          mimeType: entry.mimeType,
          byteSize: persisted.byteSize,
        });
        created.push(row);
      }

      const affectedPeople = flagPeopleUnreadFromMaterials(projectId, created);
      try {
        syncMaterialSegmentsForProject(projectId, getProjectCurrentRevisionId(projectId));
      } catch {}

      return c.json({ materials: created, parsed, affectedPeople }, 201);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  })
  .get("/projects/:projectId/archive-jobs", (c) => {
    const projectId = c.req.param("projectId");
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }
    const jobs = listArchiveJobs(projectId).filter(
      (j) => j.conversationId === (c.req.query("conversation") ?? "default"),
    );
    return c.json({ jobs });
  })
  .post("/projects/:projectId/archive-jobs", async (c) => {
    const projectId = c.req.param("projectId");
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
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
    "/projects/:projectId/archive-jobs/:taskId/:command{decide|undo}",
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
  .post("/projects/:projectId/archive-jobs/:taskId/retry", async (c) => {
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
  .post("/projects/:projectId/archive-jobs/:taskId/resume", async (c) => {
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
  .post("/projects/:projectId/archive-jobs/:taskId/cancel", (c) => {
    const { projectId, taskId } = c.req.param();
    const res = cancelArchiveJob(projectId, taskId);
    return c.json(res, res.status as 200 | 404 | 409);
  })
  .post(
    "/projects/:projectId/archive-jobs/:taskId/confirm",
    zValidator("json", ConfirmArchiveJobInputSchema),
    (c) => {
      const { projectId, taskId } = c.req.param();
      const body = c.req.valid("json");
      const res = confirmArchiveJob(projectId, taskId, body);
      return c.json(res, res.status as 200 | 202 | 400 | 404 | 409 | 422);
    },
  )
  .get("/projects/:projectId/archive-jobs/:taskId", (c) => {
    const { projectId, taskId } = c.req.param();
    const job = getArchiveJob(projectId, taskId);
    if (!job) {
      return c.json({ error: "任务不存在" }, 404);
    }
    const afterSeq = Number(c.req.query("afterSeq") ?? "0") || 0;
    const events = listArchiveJobEvents(taskId, afterSeq);
    return c.json({ job, events });
  })
  .get("/projects/:projectId/archive-jobs/:taskId/events", (c) => {
    const { projectId, taskId } = c.req.param();
    const job = getArchiveJob(projectId, taskId);
    if (!job) {
      return c.json({ error: "任务不存在" }, 404);
    }
    const afterSeq = Number(c.req.query("afterSeq") ?? "0") || 0;
    const accept = c.req.header("accept") ?? "";
    const wantsStream = c.req.query("stream") === "1" || accept.includes("text/event-stream");
    if (!wantsStream) {
      const events = listArchiveJobEvents(taskId, afterSeq);
      return c.json({ taskId, status: job.status, events });
    }

    const terminalStatuses = new Set(["succeeded", "waiting", "failed", "cancelled"]);
    return streamSSE(c, async (stream) => {
      let lastSentSeq = afterSeq;
      let closed = false;
      stream.onAbort(() => {
        closed = true;
      });

      const writeEvent = async (ev: ReturnType<typeof listArchiveJobEvents>[number]) => {
        if (closed || ev.seq <= lastSentSeq) return;
        lastSentSeq = ev.seq;
        await stream.writeSSE({
          id: String(ev.seq),
          event: ev.eventType,
          data: JSON.stringify(ev),
        });
      };

      const initialEvents = listArchiveJobEvents(taskId, afterSeq);
      for (const ev of initialEvents) {
        await writeEvent(ev);
      }

      const currentJob = getArchiveJob(projectId, taskId);
      if (!currentJob || terminalStatuses.has(currentJob.status) || closed) {
        return;
      }

      await new Promise<void>((resolve) => {
        const unsubscribe = subscribeArchiveJobEvents(taskId, (ev) => {
          void writeEvent(ev).then(() => {
            if (
              ev.eventType === "succeeded" ||
              ev.eventType === "waiting" ||
              ev.eventType === "failed" ||
              ev.eventType === "cancelled"
            ) {
              clearInterval(pollTimer);
              unsubscribe();
              resolve();
            }
          });
        });

        const pollTimer = setInterval(() => {
          if (closed) {
            clearInterval(pollTimer);
            unsubscribe();
            resolve();
            return;
          }
          const latestEvents = listArchiveJobEvents(taskId, lastSentSeq);
          for (const ev of latestEvents) {
            void writeEvent(ev);
          }
          const refreshed = getArchiveJob(projectId, taskId);
          if (!refreshed || terminalStatuses.has(refreshed.status)) {
            clearInterval(pollTimer);
            unsubscribe();
            resolve();
          }
        }, 400);

        stream.onAbort(() => {
          closed = true;
          clearInterval(pollTimer);
          unsubscribe();
          resolve();
        });
      });
    });
  })
  .post("/conversations", async (c) => {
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
  .get("/conversations", (c) => {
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
  .get("/conversations/:conversationId/messages", (c) => {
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
  })
  .post("/conversations/:conversationId/turns", async (c) => {
    const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!opRes.ok) {
      return c.json({ error: opRes.error }, opRes.status);
    }
    if (!getHarnessFeatureFlag("ah01_conversations")) {
      return c.json({ error: "多会话新写入口已关闭，当前仅保留存量会话历史只读访问" }, 503);
    }

    const conversationId = c.req.param("conversationId");
    const conv = db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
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
      const submitted = submitArchiveJob({
        projectId: targetProjectId,
        conversationId,
        message,
        supplementNote,
        uploads,
        idempotencyKey,
        llmOverride,
      });
      if (submitted.userMessage) {
        db.update(chatMessages)
          .set({
            conversationId,
            scopeJson: preflightScope.bound.scope,
          })
          .where(eq(chatMessages.id, submitted.userMessage.id))
          .run();
      }
      db.update(conversations)
        .set({
          defaultProjectId: conv.defaultProjectId ?? targetProjectId,
          lastScopeJson: preflightScope.bound.scope,
          updatedAt: Date.now(),
        })
        .where(eq(conversations.id, conversationId))
        .run();

      return streamSSE(c, async (stream) => {
        let closed = false;
        let lastSeq = 0;
        stream.onAbort(() => {
          closed = true;
        });

        const forwardEvent = async (ev: ReturnType<typeof listArchiveJobEvents>[number]) => {
          if (closed || ev.seq <= lastSeq) return;
          lastSeq = ev.seq;
          const streamEv: ChatStreamEvent = {
            type: "archive_job",
            taskId: ev.taskId,
            seq: ev.seq,
            status: String(ev.payload.status ?? ev.eventType),
            eventType: ev.eventType,
            materialId:
              typeof ev.payload.materialId === "string"
                ? ev.payload.materialId
                : submitted.materialId,
            revisionId: typeof ev.payload.revisionId === "string" ? ev.payload.revisionId : null,
            message: typeof ev.payload.message === "string" ? ev.payload.message : undefined,
            deduplicated: ev.seq === 1 ? submitted.deduplicated : undefined,
            timestamp: ev.createdAt,
          };
          await stream.writeSSE({
            id: String(ev.seq),
            event: "archive_job",
            data: JSON.stringify(streamEv),
          });
        };

        for (const ev of listArchiveJobEvents(submitted.taskId, 0)) {
          await forwardEvent(ev);
        }

        const terminalStatuses = new Set(["succeeded", "waiting", "failed", "cancelled"]);
        const latest = getArchiveJob(targetProjectId, submitted.taskId);
        if (!latest || terminalStatuses.has(latest.status) || closed) {
          for (const ev of listArchiveJobEvents(submitted.taskId, lastSeq)) await forwardEvent(ev);
          return;
        }

        await new Promise<void>((resolve) => {
          const unsubscribe = subscribeArchiveJobEvents(submitted.taskId, (ev) => {
            void forwardEvent(ev).then(() => {
              if (
                ev.eventType === "succeeded" ||
                ev.eventType === "waiting" ||
                ev.eventType === "failed" ||
                ev.eventType === "cancelled"
              ) {
                unsubscribe();
                resolve();
              }
            });
          });
          stream.onAbort(() => {
            closed = true;
            unsubscribe();
            resolve();
          });
        });
      });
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
  })
  .get("/projects/:projectId/chat/compare", (c) => {
    const ids = [c.req.param("projectId"), c.req.query("compare") ?? ""];
    if (
      ids[0] === ids[1] ||
      !ids.every(
        (id) =>
          allowed(id) &&
          attentionEnabled(id) &&
          db.select().from(projects).where(eq(projects.id, id)).get(),
      )
    )
      return c.json({ error: "请重选两个可查看的项目" }, 403);
    return c.json({
      columns: ids.map((id) => ({
        id,
        changes: listArchiveJobs(id)
          .filter((j) => j.conversationId === (c.req.query("conversation") ?? "default"))
          .flatMap((j) => (j.answer ? [j.answer.fallbackText] : []))
          .slice(0, 3),
      })),
    });
  })
  .get("/projects/:projectId/chat/messages", (c) => {
    const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!opRes.ok) {
      return c.json({ error: opRes.error }, opRes.status);
    }
    const projectId = c.req.param("projectId");
    if (!opRes.context.allowedProjectIds.has(projectId)) {
      return c.json({ error: "无权访问该项目对话记录" }, 403);
    }
    const rows = db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.projectId, projectId),
          inArray(
            chatMessages.conversationId,
            c.req.query("conversation") === "second"
              ? ["second"]
              : ["default", `conv-proj-${opRes.context.operatorId}-${projectId}`],
          ),
        ),
      )
      .orderBy(asc(chatMessages.createdAt))
      .all();
    const messages = rows.map(mapStoredChatMessageRow);
    return c.json({ messages });
  })
  .post("/projects/:projectId/chat/stream", async (c) => {
    const opRes = resolveOperatorContext(c.req.header("x-operator-id"));
    if (!opRes.ok) {
      return c.json({ error: opRes.error }, opRes.status);
    }
    const projectId = c.req.param("projectId");
    if (!opRes.context.allowedProjectIds.has(projectId)) {
      return c.json({ error: "无权访问该项目对话接口" }, 403);
    }
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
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
      const person = getPeopleGraph({ projectId }).people.find((p) => `person-${p.id}` === entity);
      const material = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, projectId))
        .all()
        .find((m) => `material-${m.id}` === entity);
      if (!pilot || (!person && !material)) return c.json({ error: "请重选人物或材料" }, 403);
      const membership =
        person &&
        db
          .select()
          .from(personProjectMemberships)
          .where(
            and(
              eq(personProjectMemberships.projectId, projectId),
              eq(personProjectMemberships.personId, person.id),
            ),
          )
          .get();
      if (person && !membership) return c.json({ error: "请重选项目成员" }, 403);
      reference =
        person && membership
          ? JSON.stringify({
              name: person.name,
              memberId: membership.id,
              role: membership.roleType,
              quotes: membership.evidenceJson.filter((e) => e.matched).map((e) => e.quote),
            })
          : JSON.stringify({ title: material?.title, content: material?.content });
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
      return streamSSE(c, async (stream) => {
        let closed = false;
        let lastSeq = 0;
        stream.onAbort(() => {
          closed = true;
        });

        const forwardEvent = async (ev: ReturnType<typeof listArchiveJobEvents>[number]) => {
          if (closed || ev.seq <= lastSeq) return;
          lastSeq = ev.seq;
          const streamEv: ChatStreamEvent = {
            type: "archive_job",
            taskId: ev.taskId,
            seq: ev.seq,
            status: String(ev.payload.status ?? ev.eventType),
            eventType: ev.eventType,
            materialId:
              typeof ev.payload.materialId === "string"
                ? ev.payload.materialId
                : submitted.materialId,
            revisionId: typeof ev.payload.revisionId === "string" ? ev.payload.revisionId : null,
            message: typeof ev.payload.message === "string" ? ev.payload.message : undefined,
            deduplicated: ev.seq === 1 ? submitted.deduplicated : undefined,
            timestamp: ev.createdAt,
          };
          await stream.writeSSE({
            id: String(ev.seq),
            event: "archive_job",
            data: JSON.stringify(streamEv),
          });
        };

        for (const ev of listArchiveJobEvents(submitted.taskId, 0)) {
          await forwardEvent(ev);
        }

        const terminalStatuses = new Set(["succeeded", "waiting", "failed", "cancelled"]);
        const latest = getArchiveJob(projectId, submitted.taskId);
        if (!latest || terminalStatuses.has(latest.status) || closed) {
          for (const ev of listArchiveJobEvents(submitted.taskId, lastSeq)) await forwardEvent(ev);
          return;
        }

        await new Promise<void>((resolve) => {
          const unsubscribe = subscribeArchiveJobEvents(submitted.taskId, (ev) => {
            void forwardEvent(ev).then(() => {
              if (
                ev.eventType === "succeeded" ||
                ev.eventType === "waiting" ||
                ev.eventType === "failed" ||
                ev.eventType === "cancelled"
              ) {
                unsubscribe();
                resolve();
              }
            });
          });
          stream.onAbort(() => {
            closed = true;
            unsubscribe();
            resolve();
          });
        });
      });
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

export const app = new Hono().route("/api", apiRoutes);
export type AppType = typeof app;

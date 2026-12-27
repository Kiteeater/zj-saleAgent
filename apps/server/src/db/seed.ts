import fs from "node:fs";
import path from "node:path";
import type { KnowledgeCardType, KnowledgeVault } from "@cangting/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { syncObsidianVaultFromRun } from "../vault/vault-manager.js";
import { db, ensureTables, getVaultDir } from "./index.js";
import {
  agentRuns,
  chatMessages,
  knowledgeCards,
  peopleProfiles,
  projects,
  sourceMaterials,
  vaultNotes,
} from "./schema.js";
import { SCENE_C_INITIAL_VAULT, SCENE_C_MATERIALS, SCENE_C_PROJECT } from "./seed-data.js";

const CARD_META: Array<{
  cardType: KnowledgeCardType;
  key: keyof KnowledgeVault;
  title: string;
}> = [
  {
    cardType: "truth_reconciliation",
    key: "truthReconciliation",
    title: "项目真相与冲突对账卡",
  },
  {
    cardType: "stakeholder_protocol",
    key: "stakeholderProtocol",
    title: "人物立场与口径红线卡",
  },
  {
    cardType: "tech_boundary",
    key: "techBoundary",
    title: "技术转译与能力边界卡",
  },
  {
    cardType: "action_roadmap",
    key: "actionRoadmap",
    title: "分阶段推进路线卡",
  },
  {
    cardType: "isolated_drafts",
    key: "isolatedDrafts",
    title: "分口径沟通与交付草稿卡",
  },
];

export function persistVaultCards(params: {
  projectId: string;
  runId: string;
  vault: KnowledgeVault;
  changeMap?: Record<
    KnowledgeCardType,
    { changeType: "added" | "updated" | "resolved" | "unchanged"; summary: string }
  >;
}): void {
  const now = Date.now();
  db.delete(knowledgeCards).where(eq(knowledgeCards.projectId, params.projectId)).run();

  for (const meta of CARD_META) {
    const change = params.changeMap?.[meta.cardType];
    db.insert(knowledgeCards)
      .values({
        id: `${params.projectId}:${meta.cardType}`,
        projectId: params.projectId,
        runId: params.runId,
        cardType: meta.cardType,
        title: meta.title,
        payload: params.vault[meta.key] as unknown as Record<string, unknown>,
        changeStatus: change?.changeType ?? "unchanged",
        changeSummary: change?.summary ?? null,
        updatedAt: now,
      })
      .run();
  }
}

function seedWelcomeChatMessage(
  projectId: string,
  updatedNotes: Array<{
    notePath: string;
    action: "created" | "updated" | "patched";
    summary: string;
  }>,
  affectedPeople: Array<{
    personId: string;
    name: string;
    hasUnreadUpdate: boolean;
    hasRedlineAlert: boolean;
    summary: string;
  }>,
  now: number,
): void {
  const existingChat = db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.projectId, projectId))
    .all();
  if (existingChat.length > 0) return;

  db.insert(chatMessages)
    .values({
      id: `msg-seed-welcome-${projectId}`,
      projectId,
      role: "assistant",
      mode: "ingest",
      content:
        "已初始化 **砚湖水库（CT-26114）** Obsidian 知识库：已归档 5 份原始材料、索引 4 位关联人物（[[邱主任]]、[[贺旭]] 存在最新动态与口径红线提醒）、生成规则手册与 4 份项目核心笔记。\n\n你可以直接在这里：\n1. **拖入/导入新文件**（`.docx` / `.xlsx` / `.xls` / `.csv` / `.txt` / `.md`）或粘贴微信/录音片段，由后台自动整理并刷新知识库与人物蓝点；\n2. **直接追问进度或事实**（如“周五前先回谁？”、“16万是谁说的？”）；\n3. **直接纠错改稿**（如“把水深补充为 12 米，并更新给研发的草稿”）。",
      attachments: [],
      traceEvents: [],
      updatedNotes,
      affectedPeople,
      runId: "run-seed-scene-c-v1",
      createdAt: now,
    })
    .run();
}

export function seedSceneC(forceReset = false): void {
  ensureTables();
  const existing = db.select().from(projects).where(eq(projects.id, SCENE_C_PROJECT.id)).get();
  if (existing && !forceReset) {
    // Upgrade/backfill safety for existing SQLite databases created before Step A
    const existingNotes = db
      .select()
      .from(vaultNotes)
      .where(eq(vaultNotes.projectId, existing.id))
      .all();
    const existingPeople = db.select().from(peopleProfiles).all();
    const handbookDiskPath = path.join(getVaultDir(), "_rules", "cangting-s2-handbook.md");
    if (
      existingNotes.length === 0 ||
      existingPeople.length === 0 ||
      !fs.existsSync(handbookDiskPath)
    ) {
      const materials = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, existing.id))
        .orderBy(asc(sourceMaterials.sortOrder))
        .all();
      const latestRun = db
        .select()
        .from(agentRuns)
        .where(and(eq(agentRuns.projectId, existing.id), eq(agentRuns.status, "completed")))
        .orderBy(desc(agentRuns.createdAt))
        .limit(1)
        .get();
      const vault = latestRun?.vaultSnapshot ?? SCENE_C_INITIAL_VAULT;
      const syncRes = syncObsidianVaultFromRun({
        project: existing,
        materials,
        vault,
        source: "seed",
        resetVault: false,
      });
      seedWelcomeChatMessage(existing.id, syncRes.updatedNotes, syncRes.affectedPeople, Date.now());
    }
    return;
  }

  const now = Date.now();
  if (existing) {
    db.delete(projects).where(eq(projects.id, SCENE_C_PROJECT.id)).run();
    db.delete(vaultNotes).where(eq(vaultNotes.projectId, SCENE_C_PROJECT.id)).run();
  }

  db.insert(projects)
    .values({
      ...SCENE_C_PROJECT,
      updatedAt: now,
    })
    .run();

  const insertedMaterials = SCENE_C_MATERIALS.map((mat) => ({
    id: mat.id,
    projectId: SCENE_C_PROJECT.id,
    type: mat.type,
    title: mat.title,
    sourceAuthor: mat.sourceAuthor,
    recordedAt: mat.recordedAt,
    content: mat.content,
    isUserAdded: false,
    sortOrder: mat.sortOrder,
    updatedAt: now,
  }));

  for (const mat of insertedMaterials) {
    db.insert(sourceMaterials).values(mat).run();
  }

  const initialRunId = "run-seed-scene-c-v1";
  db.insert(agentRuns)
    .values({
      id: initialRunId,
      projectId: SCENE_C_PROJECT.id,
      status: "completed",
      triggerReason: "初始预置基准分析（可随时修改材料或同步新消息并重跑 Agent）",
      modelName: "seed-baseline",
      traceEvents: [
        {
          type: "stage",
          stage: "ingest",
          title: "多源信息解析与人物身份还原",
          status: "done",
          detail: "已对齐5份材料，还原4位发言人，识别并剥离1条跨项目串台（望桐桥7号墩）",
          timestamp: now - 3200,
        },
        {
          type: "stage",
          stage: "reconcile",
          title: "真相对账、技术转译与能力边界校验",
          status: "done",
          detail: "检出4项新旧冲突、3处ASR/传话纠错、3项产品边界判断与4项缺失参数",
          timestamp: now - 2100,
        },
        {
          type: "stage",
          stage: "synthesize",
          title: "沉淀知识卡片与分口径草稿",
          status: "done",
          detail: "已按业主/代理/内部研发三套隔离口径生成可执行草稿与5项推进路线",
          timestamp: now - 1100,
        },
        {
          type: "stage",
          stage: "verify",
          title: "口径红线自检 Verifier",
          status: "done",
          detail: "3份分口径草稿全部通过5项核心合规红线检查（0违规）",
          timestamp: now - 300,
        },
      ],
      diffSummary: [],
      vaultSnapshot: SCENE_C_INITIAL_VAULT,
      policyViolationsIntercepted: 0,
      durationMs: 3200,
      createdAt: now,
    })
    .run();

  persistVaultCards({
    projectId: SCENE_C_PROJECT.id,
    runId: initialRunId,
    vault: SCENE_C_INITIAL_VAULT,
  });

  const syncRes = syncObsidianVaultFromRun({
    project: { ...SCENE_C_PROJECT, updatedAt: now },
    materials: insertedMaterials,
    vault: SCENE_C_INITIAL_VAULT,
    source: "seed",
    resetVault: true,
  });
  seedWelcomeChatMessage(SCENE_C_PROJECT.id, syncRes.updatedNotes, syncRes.affectedPeople, now);
}

// Allow direct CLI execution: pnpm db:seed
if (process.argv[1]?.endsWith("seed.ts") || process.argv[1]?.endsWith("seed.js")) {
  const force = process.argv.includes("--reset");
  seedSceneC(force);
  console.log(`Seeded Scene C (${SCENE_C_PROJECT.id}) successfully (force=${force}).`);
}

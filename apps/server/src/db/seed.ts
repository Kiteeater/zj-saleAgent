import type { KnowledgeCardType, KnowledgeVault } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db, ensureTables } from "./index.js";
import { agentRuns, knowledgeCards, projects, sourceMaterials } from "./schema.js";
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

export function seedSceneC(forceReset = false): void {
  ensureTables();
  const existing = db.select().from(projects).where(eq(projects.id, SCENE_C_PROJECT.id)).get();
  if (existing && !forceReset) {
    return;
  }

  const now = Date.now();
  if (existing) {
    db.delete(projects).where(eq(projects.id, SCENE_C_PROJECT.id)).run();
  }

  db.insert(projects)
    .values({
      ...SCENE_C_PROJECT,
      updatedAt: now,
    })
    .run();

  for (const mat of SCENE_C_MATERIALS) {
    db.insert(sourceMaterials)
      .values({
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
      })
      .run();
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
}

// Allow direct CLI execution: pnpm db:seed
if (process.argv[1]?.endsWith("seed.ts") || process.argv[1]?.endsWith("seed.js")) {
  const force = process.argv.includes("--reset");
  seedSceneC(force);
  console.log(`Seeded Scene C (${SCENE_C_PROJECT.id}) successfully (force=${force}).`);
}

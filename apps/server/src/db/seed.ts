import fs from "node:fs";
import path from "node:path";
import type { KnowledgeCardType, KnowledgeVault } from "@cangting/shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { resolveStrictEvidenceQuote } from "../vault/impact-planner.js";
import { syncObsidianVaultFromRun } from "../vault/vault-manager.js";
import { db, ensureTables, getVaultDir } from "./index.js";
import {
  agentRuns,
  chatMessages,
  knowledgeCards,
  peopleProfiles,
  personProjectMemberships,
  projects,
  sourceMaterials,
  vaultNotes,
} from "./schema.js";
import {
  COMPANION_PROJECTS,
  SCENE_C_INITIAL_VAULT,
  SCENE_C_MATERIALS,
  SCENE_C_PROJECT,
} from "./seed-data.js";

const CARD_META: Array<{
  cardType: KnowledgeCardType;
  key: keyof KnowledgeVault;
  title: string;
}> = [
  {
    cardType: "truth_reconciliation",
    key: "truthReconciliation",
    title: "项目现状与冲突",
  },
  {
    cardType: "stakeholder_protocol",
    key: "stakeholderProtocol",
    title: "相关人员与沟通红线",
  },
  {
    cardType: "tech_boundary",
    key: "techBoundary",
    title: "技术评估与能力边界",
  },
  {
    cardType: "action_roadmap",
    key: "actionRoadmap",
    title: "下一步待办",
  },
  {
    cardType: "isolated_drafts",
    key: "isolatedDrafts",
    title: "沟通草稿",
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
        "已初始化 **砚湖水库（CT-26114）** 项目档案：收进了 5 份原始材料、4 位相关人员（[[邱主任]]、[[贺旭]] 有新消息和沟通红线提醒）和 4 份整理好的笔记。\n\n你可以直接在这里：\n- **拖文件或贴聊天记录**（支持 `.docx` / `.xlsx` / `.xls` / `.csv` / `.txt` / `.md`），助手会自动整理并更新笔记和人物提醒；\n- **直接问进度和事实**（比如“周五前先回谁？”、“16 万是谁说的？”）；\n- **直接改错或改草稿**（比如“把水深补成 12 米，再更新给研发的草稿”）。",
      attachments: [],
      traceEvents: [],
      updatedNotes,
      affectedPeople,
      runId: "run-seed-scene-c-v1",
      createdAt: now,
    })
    .run();
}

export function initializeProjectRecord(params: {
  project: Omit<typeof SCENE_C_PROJECT, "channelOrg"> & { channelOrg: string | null };
  materials?: typeof SCENE_C_MATERIALS;
  vault: KnowledgeVault;
  runId: string;
  triggerReason: string;
  welcomeMessage: string;
  skipGlobalPeopleUpsert?: boolean;
  resetExisting?: boolean;
}): void {
  const {
    project,
    materials = [],
    vault,
    runId,
    triggerReason,
    welcomeMessage,
    skipGlobalPeopleUpsert = true,
    resetExisting = false,
  } = params;
  const now = Date.now();
  const existing = db.select().from(projects).where(eq(projects.id, project.id)).get();

  if (existing && !resetExisting) {
    const existingNotes = db
      .select()
      .from(vaultNotes)
      .where(eq(vaultNotes.projectId, existing.id))
      .all();
    const existingPeopleLinked = db
      .select()
      .from(peopleProfiles)
      .all()
      .filter((p) => p.linkedProjects.some((lp) => lp.projectId === existing.id));
    const expectedStakeholders = vault.stakeholderProtocol.stakeholders.length;
    const needsPeopleBackfill =
      !skipGlobalPeopleUpsert &&
      expectedStakeholders > 0 &&
      existingPeopleLinked.length < expectedStakeholders;

    if (existingNotes.length === 0 || needsPeopleBackfill) {
      const matRows = db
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
      syncObsidianVaultFromRun({
        project: existing,
        materials: matRows,
        vault: latestRun?.vaultSnapshot ?? vault,
        source: "seed",
        resetVault: false,
        skipGlobalPeopleUpsert,
      });
    }
    return;
  }

  if (existing) {
    db.delete(projects).where(eq(projects.id, project.id)).run();
  }

  db.insert(projects)
    .values({ ...project, updatedAt: now })
    .run();

  const insertedMaterials = materials.map((mat) => ({
    id: mat.id,
    projectId: project.id,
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

  db.insert(agentRuns)
    .values({
      id: runId,
      projectId: project.id,
      status: "completed",
      triggerReason,
      modelName: "seed-baseline",
      traceEvents: [],
      diffSummary: [],
      vaultSnapshot: vault,
      policyViolationsIntercepted: 0,
      durationMs: 0,
      createdAt: now,
    })
    .run();

  persistVaultCards({
    projectId: project.id,
    runId,
    vault,
  });

  const syncRes = syncObsidianVaultFromRun({
    project: { ...project, updatedAt: now },
    materials: insertedMaterials,
    vault,
    source: "seed",
    resetVault: false,
    skipGlobalPeopleUpsert,
  });

  const existingChat = db
    .select()
    .from(chatMessages)
    .where(eq(chatMessages.projectId, project.id))
    .all();
  if (existingChat.length === 0) {
    db.insert(chatMessages)
      .values({
        id: `msg-seed-welcome-${project.id}`,
        projectId: project.id,
        role: "assistant",
        mode: "ingest",
        content: welcomeMessage,
        attachments: [],
        traceEvents: [],
        updatedNotes: syncRes.updatedNotes,
        affectedPeople: syncRes.affectedPeople,
        runId,
        createdAt: now,
      })
      .run();
  }
}

function seedSceneCMembers() {
  const projectId = SCENE_C_PROJECT.id;
  const materials = db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, projectId))
    .all()
    .filter((m) =>
      SCENE_C_MATERIALS.some((seed) => seed.id === m.id && seed.content === m.content),
    );
  const byId = new Map(materials.map((m) => [m.id, m]));
  const ids = ["person-qiu-zhuren", "person-lv-shifu", "person-he-xu", "person-lin-ke"];
  for (const person of db
    .select()
    .from(peopleProfiles)
    .where(inArray(peopleProfiles.id, ids))
    .all()) {
    const link = person.linkedProjects.find((l) => l.projectId === projectId && !l.isCrossProject);
    if (!link || !person.name || !materials.length) continue;
    const evidenceJson = materials.flatMap((m) =>
      m.content.split("\n").flatMap((quote) => {
        if (!quote.includes(person.name)) return [];
        const result = resolveStrictEvidenceQuote(
          { materialId: m.id, materialTitle: m.title, quote },
          byId,
          projectId,
        );
        return result.ok ? [result.anchor] : [];
      }),
    );
    if (!evidenceJson.length) continue;
    db.insert(personProjectMemberships)
      .values({
        id: `mem-${person.id}-${projectId}`,
        personId: person.id,
        projectId,
        roleType: person.roleType,
        relationLabel: link.relationLabel,
        revisionId: "run-seed-scene-c-v1",
        hasUnreadUpdate: person.hasUnreadUpdate,
        hasRedlineAlert: person.hasRedlineAlert,
        unreadSummary: person.unreadSummary,
        evidenceJson,
        updatedAt: person.updatedAt,
      })
      .onConflictDoNothing()
      .run();
  }
}

function seedCompanionProjects(forceReset: boolean): void {
  for (const item of COMPANION_PROJECTS) {
    initializeProjectRecord({
      project: item.project,
      materials: item.materials,
      vault: item.vault,
      runId: `run-seed-${item.project.id}`,
      triggerReason: "初始预置演示档案",
      welcomeMessage: item.welcomeMessage,
      skipGlobalPeopleUpsert: false,
      resetExisting: forceReset,
    });
  }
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
    seedSceneCMembers();
    seedCompanionProjects(false);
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
      triggerReason: "初始演示整理（随时可改材料或发新消息重跑）",
      modelName: "seed-baseline",
      traceEvents: [
        {
          type: "stage",
          stage: "ingest",
          title: "读取材料、核对说话人",
          status: "done",
          detail: "读完 5 份材料，认出 4 位说话人，挑出 1 件别的项目的事（望桐桥 7 号墩）",
          timestamp: now - 3200,
        },
        {
          type: "stage",
          stage: "reconcile",
          title: "查出冲突、纠正错字与划清边界",
          status: "done",
          detail: "找出 4 处新旧冲突、3 处听错词、3 项能不能做的判断和 4 个待问参数",
          timestamp: now - 2100,
        },
        {
          type: "stage",
          stage: "synthesize",
          title: "整理项目笔记和沟通草稿",
          status: "done",
          detail: "按业主、代理、内部研发分别写好 3 份草稿，排出 5 项待办",
          timestamp: now - 1100,
        },
        {
          type: "stage",
          stage: "verify",
          title: "红线检查",
          status: "done",
          detail: "3 份草稿全部通过 5 条红线检查，没有踩线",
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
  seedSceneCMembers();
  seedCompanionProjects(forceReset);
}

// Allow direct CLI execution: pnpm db:seed
if (process.argv[1]?.endsWith("seed.ts") || process.argv[1]?.endsWith("seed.js")) {
  const force = process.argv.includes("--reset");
  seedSceneC(force);
  console.log(`Seeded Scene C (${SCENE_C_PROJECT.id}) successfully (force=${force}).`);
}

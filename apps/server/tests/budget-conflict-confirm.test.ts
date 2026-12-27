import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { ArchiveExtractionOutput } from "@cangting/shared";

const dir = mkdtempSync(path.join(os.tmpdir(), "cangting-budget-conflict-"));
process.env.DATABASE_URL = path.join(dir, "test.db");
process.env.VAULT_DIR = path.join(dir, "vault");
const prevPilot = process.env.SALES_ATTENTION_PROJECT;
const prevAuto = process.env.ARCHIVE_WORKER_AUTOSTART;
process.env.SALES_ATTENTION_PROJECT = "";
process.env.ARCHIVE_WORKER_AUTOSTART = "0";

const { sqlite, ensureTables, db } = await import("../src/db/index.js");
const { eq } = await import("drizzle-orm");
const {
  projects,
  sourceMaterials,
  structuredFacts,
  archiveJobs,
  archivePlanItems,
  knowledgeCards,
} = await import("../src/db/schema.js");
const { planGroupedArchiveExtraction } = await import("../src/vault/impact-planner.js");
const { getArchiveJob } = await import("../src/vault/archive/queries.js");
const { confirmArchiveJob } = await import("../src/vault/archive/confirm.js");
const { executeValidationAndPublish } = await import("../src/vault/archive/publish.js");
const { getProjectCurrentRevisionId } = await import("../src/vault/publish/queries.js");

before(() => {
  ensureTables();
});

after(() => {
  sqlite.close();
  process.env.SALES_ATTENTION_PROJECT = prevPilot ?? "";
  process.env.ARCHIVE_WORKER_AUTOSTART = prevAuto ?? "";
  rmSync(dir, { recursive: true, force: true });
});

describe("预算变更冲突规划、确认写入与存量等待任务兼容", () => {
  it("消除仅措辞不同的假冲突，正确提供 150 万选项并保留 180 万历史与未批复状态", () => {
    const now = Date.now();
    const projectId = "proj-budget-1";
    const m1Id = "mat-b-1";
    const m2Id = "mat-b-2";
    const m1Text =
      "2026-12-27 09:12 顾之澜：我是云汀泵站的项目负责人，预算由我审批，原估预算 180 万元，还未批复。";
    const m2Text =
      "2026-12-27 16:30 顾之澜：云汀泵站预算调整了。原估 180 万元，现改为上限 150 万元，仍未批复。请勿对外承诺金额。";

    db.insert(projects)
      .values({
        id: projectId,
        code: "CT-26920",
        name: "【测试】云汀泵站预算",
        sceneTag: "泵站勘察",
        ownerOrg: "云汀水务",
        channelOrg: null,
        salesRep: "销售A",
        companyBackground: "非试点测试项目",
        currentStage: "需求调研",
        estimatedAmount: "180 万元（估算）",
        updatedAt: now,
      })
      .run();

    db.insert(sourceMaterials)
      .values([
        {
          id: m1Id,
          projectId,
          type: "chat_log",
          title: "首轮沟通",
          sourceAuthor: "顾之澜",
          recordedAt: "2026-12-27 09:12",
          content: m1Text,
          isUserAdded: true,
          sortOrder: 1,
          updatedAt: now,
        },
        {
          id: m2Id,
          projectId,
          type: "chat_log",
          title: "预算调整",
          sourceAuthor: "顾之澜",
          recordedAt: "2026-12-27 16:30",
          content: m2Text,
          isUserAdded: true,
          sortOrder: 2,
          updatedAt: now + 1000,
        },
      ])
      .run();

    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    assert.ok(project);

    const m1Extraction: ArchiveExtractionOutput = {
      projectSummary: "云汀泵站首轮沟通",
      projectStage: "需求调研",
      facts: [
        {
          category: "confirmed_fact",
          subject: "云汀泵站",
          predicate: "原估预算",
          value: "180 万元（估算）",
          status: "verified",
          title: "原估预算 180 万元",
          statement: "原估预算 180 万元，还未批复。",
          severity: "high",
          relatedPeople: ["顾之澜"],
          evidence: [
            {
              materialId: m1Id,
              materialTitle: "首轮沟通",
              quote: "原估预算 180 万元，还未批复。",
              speaker: "顾之澜",
              timestamp: "2026-12-27 09:12",
            },
          ],
        },
        {
          category: "confirmed_fact",
          subject: "云汀泵站",
          predicate: "审批状态",
          value: "还未批复",
          status: "verified",
          title: "预算还未批复",
          statement: "原估预算 180 万元，还未批复。",
          severity: "high",
          relatedPeople: ["顾之澜"],
          evidence: [
            {
              materialId: m1Id,
              materialTitle: "首轮沟通",
              quote: "还未批复。",
              speaker: "顾之澜",
              timestamp: "2026-12-27 09:12",
            },
          ],
        },
      ],
      people: [
        {
          name: "顾之澜",
          aliases: [],
          org: "云汀水务",
          roleType: "owner_decision",
          relationLabel: "项目负责人",
          stance: "谨慎",
          coreConcerns: ["预算审批"],
          redlines: [],
          mustNotMention: [],
          evidence: [
            {
              materialId: m1Id,
              materialTitle: "首轮沟通",
              quote: "我是云汀泵站的项目负责人，预算由我审批，原估预算 180 万元，还未批复。",
              speaker: "顾之澜",
              timestamp: "2026-12-27 09:12",
            },
          ],
        },
      ],
      drafts: [],
    };

    db.insert(archiveJobs)
      .values({
        id: "task-m1",
        projectId,
        conversationId: "conv-b",
        contentHash: "hash-m1",
        materialId: m1Id,
        materialIdsJson: [m1Id],
        userMessageId: "u-1",
        status: "queued",
        inputText: m1Text,
        checkpointDataJson: { extracted: m1Extraction, modelName: "test-model" },
        createdAt: now,
        updatedAt: now,
      })
      .run();

    const pub1 = executeValidationAndPublish({
      taskId: "task-m1",
      project,
      materialIds: [m1Id],
      modelName: "test-model",
      extraction: m1Extraction,
      baseRevisionId: null,
    });
    assert.equal(pub1.ok, true, JSON.stringify(pub1));

    const activeAfterM1 = db
      .select()
      .from(structuredFacts)
      .where(eq(structuredFacts.projectId, projectId))
      .all();
    const oldEstFact = activeAfterM1.find((f) => f.value.includes("180"));
    assert.ok(oldEstFact);

    const m2Extraction: ArchiveExtractionOutput = {
      projectSummary: "预算调整为上限 150 万元且仍未批复",
      projectStage: "需求调研",
      facts: [
        {
          category: "confirmed_fact",
          subject: "云汀泵站项目",
          predicate: "原估算预算",
          value: "原估 180 万元",
          status: "verified",
          title: "原估算预算 180 万元",
          statement: "原估 180 万元，现改为上限 150 万元，仍未批复。",
          severity: "high",
          relatedPeople: ["顾之澜"],
          evidence: [
            {
              materialId: m2Id,
              materialTitle: "预算调整",
              quote: "云汀泵站预算调整了。原估 180 万元，现改为上限 150 万元，仍未批复。",
              speaker: "顾之澜",
              timestamp: "2026-12-27 16:30",
            },
          ],
        },
        {
          category: "confirmed_fact",
          subject: "云汀泵站项目",
          predicate: "预算上限",
          value: "上限 150 万元",
          status: "pending",
          title: "预算改为上限 150 万元",
          statement: "原估 180 万元，现改为上限 150 万元，仍未批复。",
          severity: "high",
          relatedPeople: ["顾之澜"],
          evidence: [
            {
              materialId: m2Id,
              materialTitle: "预算调整",
              quote: "原估 180 万元，现改为上限 150 万元，仍未批复。",
              speaker: "顾之澜",
              timestamp: "2026-12-27 16:30",
            },
          ],
        },
        {
          category: "confirmed_fact",
          subject: "云汀泵站项目",
          predicate: "审批状态",
          value: "仍未批复",
          status: "verified",
          title: "预算仍未批复",
          statement: "调整后的预算仍未获得批复。",
          severity: "high",
          relatedPeople: ["顾之澜"],
          evidence: [
            {
              materialId: m2Id,
              materialTitle: "预算调整",
              quote: "现改为上限 150 万元，仍未批复。",
              speaker: "顾之澜",
              timestamp: "2026-12-27 16:30",
            },
          ],
        },
      ],
      people: [],
      drafts: [],
    };

    const revAfterM1 = getProjectCurrentRevisionId(projectId);
    const materials = db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, projectId))
      .all();

    const plan = planGroupedArchiveExtraction({
      taskId: "task-m2-check",
      project,
      materials,
      targetMaterialIds: [m2Id],
      extraction: m2Extraction,
      baseRevisionId: revAfterM1,
    });
    assert.equal(plan.groupCounts.pendingCount, 1);
    assert.equal(plan.groupCounts.linkOnlyCount, 1);
    const pendingItem = plan.planItems.find((i) => i.status === "pending_confirmation");
    assert.ok(pendingItem);
    assert.equal(pendingItem.beforeValue, "180 万元（估算）");
    assert.equal(pendingItem.afterValue, "上限 150 万元");
    assert.ok(plan.pendingConfirmation);
    assert.equal(plan.pendingConfirmation.candidates.length, 1);
    assert.ok(plan.pendingConfirmation.candidates[0]?.label.includes("上限 150 万元"));
    assert.equal(plan.pendingConfirmation.candidates[0]?.id, `override:${oldEstFact.id}`);

    const legacyTaskId = "task-legacy-8a5";
    db.insert(archiveJobs)
      .values({
        id: legacyTaskId,
        projectId,
        conversationId: "conv-b",
        contentHash: "hash-m2",
        materialId: m2Id,
        materialIdsJson: [m2Id],
        userMessageId: "u-2",
        status: "waiting",
        stageDetail: `独立项已自动发布（${revAfterM1}），其余 2 项待确认`,
        waitingReason: "budget_change",
        baseRevisionId: revAfterM1,
        publishedRevisionId: revAfterM1,
        inputText: m2Text,
        checkpointDataJson: { extracted: m2Extraction, modelName: "test-model" },
        pendingConfirmationJson: {
          kind: "source_conflict",
          prompt: "原值「180 万元（估算）」与新证据「原估 180 万元」存在变更或冲突",
          quotes: [],
          impactSummary: ["旧缓存假冲突"],
          candidates: [
            {
              id: `override:${oldEstFact.id}`,
              label: "采纳新值「原估 180 万元」并保留旧值历史",
              description: "旧错误选项",
              actionKind: "override_conflict",
              targetId: oldEstFact.id,
            },
          ],
          allowSplit: false,
        },
        createdAt: now + 2000,
        updatedAt: now + 2000,
      })
      .run();

    db.insert(archivePlanItems)
      .values([
        {
          id: "legacy-pending-180",
          taskId: legacyTaskId,
          projectId,
          groupId: "grp-conflict-180",
          itemKind: "fact",
          status: "pending_confirmation",
          waitReason: "budget_change",
          proposalHash: "legacy-h1",
          title: "预算变更待确认：原估算预算 180 万元",
          summary: "旧假冲突",
          beforeValue: "180 万元（估算）",
          afterValue: "原估 180 万元",
          payloadJson: {},
          evidenceJson: [],
          createdAt: now + 2000,
          updatedAt: now + 2000,
        },
        {
          id: "legacy-pending-150",
          taskId: legacyTaskId,
          projectId,
          groupId: "grp-conflict-150",
          itemKind: "fact",
          status: "pending_confirmation",
          waitReason: "budget_change",
          proposalHash: "legacy-h2",
          title: "预算变更待确认：预算改为上限 150 万元",
          summary: "旧缺候选",
          beforeValue: null,
          afterValue: "上限 150 万元",
          payloadJson: {},
          evidenceJson: [],
          createdAt: now + 2001,
          updatedAt: now + 2001,
        },
      ])
      .run();

    const projected = getArchiveJob(projectId, legacyTaskId);
    assert.ok(projected);
    assert.equal(projected.status, "waiting");
    assert.equal(projected.groupCounts?.pendingCount, 1);
    assert.ok(projected.stageDetail.includes("其余 1 项待确认"));
    assert.ok(projected.pendingConfirmation);
    assert.equal(projected.pendingConfirmation.candidates.length, 1);
    assert.ok(projected.pendingConfirmation.candidates[0]?.label.includes("上限 150 万元"));

    const confirmRes = confirmArchiveJob(projectId, legacyTaskId, {
      expectedBaseRevisionId: revAfterM1,
      action: "select_candidate",
      selectedCandidateId: projected.pendingConfirmation.candidates[0]?.id,
      operator: "tester",
    });
    assert.equal(confirmRes.ok, true);
    assert.equal(confirmRes.job?.status, "succeeded");

    const allFactsAfterConfirm = db
      .select()
      .from(structuredFacts)
      .where(eq(structuredFacts.projectId, projectId))
      .all();
    const newLimitFact = allFactsAfterConfirm.find(
      (f) => f.value === "上限 150 万元" && !f.supersededByFactId,
    );
    assert.ok(newLimitFact);
    assert.equal(newLimitFact.status, "verified");
    assert.equal(newLimitFact.supersedesFactId, oldEstFact.id);

    const supersededOldEst = allFactsAfterConfirm.find((f) => f.id === oldEstFact.id);
    assert.ok(supersededOldEst);
    assert.equal(supersededOldEst.supersededByFactId, newLimitFact.id);

    const stillUnapproved = allFactsAfterConfirm.find(
      (f) => f.value === "仍未批复" && !f.supersededByFactId,
    );
    assert.ok(stillUnapproved);

    const truthCard = db
      .select()
      .from(knowledgeCards)
      .where(eq(knowledgeCards.id, `${projectId}:truth_reconciliation`))
      .get();
    assert.ok(truthCard);
    const budgetStatus = String(truthCard.payload.budgetStatus ?? "");
    assert.ok(budgetStatus.includes("上限 150 万元"));
    assert.ok(budgetStatus.includes("未批复"));
  });

  it("拒绝预算变更后保持原估 180 万元有效，不写入 150 万元", () => {
    const now = Date.now();
    const projectId = "proj-budget-reject";
    const m1Id = "mat-r-1";
    const m2Id = "mat-r-2";
    const m1Text = "2026-12-27 09:12 林清河：原估预算 180 万元，还未批复。";
    const m2Text = "2026-12-27 16:30 林清河：现改为上限 150 万元，仍未批复。";

    db.insert(projects)
      .values({
        id: projectId,
        code: "CT-26921",
        name: "【测试】云汀泵站拒绝",
        sceneTag: "泵站勘察",
        ownerOrg: "云汀水务",
        channelOrg: null,
        salesRep: "销售A",
        companyBackground: "非试点拒绝测试",
        currentStage: "需求调研",
        estimatedAmount: "180 万元（估算）",
        updatedAt: now,
      })
      .run();

    db.insert(sourceMaterials)
      .values([
        {
          id: m1Id,
          projectId,
          type: "chat_log",
          title: "首轮",
          sourceAuthor: "林清河",
          recordedAt: "2026-12-27 09:12",
          content: m1Text,
          isUserAdded: true,
          sortOrder: 1,
          updatedAt: now,
        },
        {
          id: m2Id,
          projectId,
          type: "chat_log",
          title: "调整",
          sourceAuthor: "林清河",
          recordedAt: "2026-12-27 16:30",
          content: m2Text,
          isUserAdded: true,
          sortOrder: 2,
          updatedAt: now + 1000,
        },
      ])
      .run();

    const project = db.select().from(projects).where(eq(projects.id, projectId)).get();
    assert.ok(project);

    const m1Extraction: ArchiveExtractionOutput = {
      projectSummary: "首轮",
      projectStage: "需求调研",
      facts: [
        {
          category: "confirmed_fact",
          subject: "云汀泵站",
          predicate: "原估预算",
          value: "180 万元（估算）",
          status: "verified",
          title: "原估预算",
          statement: "原估预算 180 万元，还未批复。",
          severity: "high",
          relatedPeople: ["林清河"],
          evidence: [
            { materialId: m1Id, materialTitle: "首轮", quote: "原估预算 180 万元，还未批复。" },
          ],
        },
      ],
      people: [
        {
          name: "林清河",
          aliases: [],
          org: "云汀水务",
          roleType: "owner_decision",
          relationLabel: "项目负责人",
          stance: "谨慎",
          coreConcerns: ["预算"],
          redlines: [],
          mustNotMention: [],
          evidence: [
            { materialId: m1Id, materialTitle: "首轮", quote: "原估预算 180 万元，还未批复。" },
          ],
        },
      ],
      drafts: [],
    };
    db.insert(archiveJobs)
      .values({
        id: "task-r-1",
        projectId,
        conversationId: "conv-r",
        contentHash: "hr1",
        materialId: m1Id,
        materialIdsJson: [m1Id],
        userMessageId: "ur-1",
        status: "queued",
        inputText: m1Text,
        checkpointDataJson: { extracted: m1Extraction, modelName: "test-model" },
        createdAt: now,
        updatedAt: now,
      })
      .run();
    assert.equal(
      executeValidationAndPublish({
        taskId: "task-r-1",
        project,
        materialIds: [m1Id],
        modelName: "test-model",
        extraction: m1Extraction,
        baseRevisionId: null,
      }).ok,
      true,
    );

    const m2Extraction: ArchiveExtractionOutput = {
      projectSummary: "调整",
      projectStage: "需求调研",
      facts: [
        {
          category: "confirmed_fact",
          subject: "云汀泵站",
          predicate: "预算上限",
          value: "上限 150 万元",
          status: "pending",
          title: "预算上限",
          statement: "现改为上限 150 万元，仍未批复。",
          severity: "high",
          relatedPeople: ["林清河"],
          evidence: [
            { materialId: m2Id, materialTitle: "调整", quote: "现改为上限 150 万元，仍未批复。" },
          ],
        },
      ],
      people: [],
      drafts: [],
    };
    const rev1 = getProjectCurrentRevisionId(projectId);
    db.insert(archiveJobs)
      .values({
        id: "task-r-2",
        projectId,
        conversationId: "conv-r",
        contentHash: "hr2",
        materialId: m2Id,
        materialIdsJson: [m2Id],
        userMessageId: "ur-2",
        status: "queued",
        inputText: m2Text,
        baseRevisionId: rev1,
        checkpointDataJson: { extracted: m2Extraction, modelName: "test-model" },
        createdAt: now + 1000,
        updatedAt: now + 1000,
      })
      .run();
    const waitRes = executeValidationAndPublish({
      taskId: "task-r-2",
      project,
      materialIds: [m2Id],
      modelName: "test-model",
      extraction: m2Extraction,
      baseRevisionId: rev1,
    });
    assert.equal(waitRes.ok, false);
    assert.equal(waitRes.status, 202);

    const rejectRes = confirmArchiveJob(projectId, "task-r-2", {
      expectedBaseRevisionId: rev1,
      action: "reject",
      operator: "tester",
    });
    assert.equal(rejectRes.ok, true);
    assert.equal(rejectRes.job?.status, "cancelled");

    const factsAfterReject = db
      .select()
      .from(structuredFacts)
      .where(eq(structuredFacts.projectId, projectId))
      .all();
    assert.ok(
      factsAfterReject.some((f) => f.value === "180 万元（估算）" && !f.supersededByFactId),
    );
    assert.ok(!factsAfterReject.some((f) => f.value.includes("150")));
  });
});

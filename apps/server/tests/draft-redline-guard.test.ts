import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

test("对外草稿审核、复制与保存一致拦截未批复预算和禁令承诺，不误伤询问与否定", async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cangting-redline-guard-"));
  process.env.DATABASE_URL = path.join(dir, "test.db");
  process.env.VAULT_DIR = path.join(dir, "vault");
  const prevPilot = process.env.SALES_ATTENTION_PROJECT;
  process.env.SALES_ATTENTION_PROJECT = "";
  t.after(() => {
    process.env.SALES_ATTENTION_PROJECT = prevPilot ?? "";
    rmSync(dir, { recursive: true, force: true });
  });

  const { sqlite, ensureTables, db } = await import("../src/db/index.js");
  t.after(() => sqlite.close());
  ensureTables();

  const {
    projects,
    sourceMaterials,
    agentRuns,
    peopleProfiles,
    personProjectMemberships,
    structuredFacts,
    archiveJobs,
    archivePlanItems,
  } = await import("../src/db/schema.js");
  const { prepareContact } = await import("../src/vault/contact-prep.js");
  const { app } = await import("../src/app.js");

  const projectId = "proj-guard-1";
  const personId = "person-gu-1";
  const now = Date.now();

  db.insert(projects)
    .values({
      id: projectId,
      code: "CT-26911",
      name: "【测试】云汀泵站红线",
      sceneTag: "泵站勘察",
      ownerOrg: "云汀水利管理处",
      channelOrg: null,
      salesRep: "销售A",
      companyBackground: "非试点项目测试",
      currentStage: "需求调研",
      estimatedAmount: "180 万元（估算）",
      updatedAt: now,
    })
    .run();

  db.insert(peopleProfiles)
    .values({
      id: personId,
      slug: "gu-zhilan",
      name: "顾之澜",
      aliases: [],
      org: "云汀水利管理处",
      roleType: "owner_ops",
      stance: "谨慎",
      coreConcerns: ["预算审批"],
      redlines: ["请勿对外承诺金额"],
      mustNotMention: [],
      linkedProjects: [
        {
          projectId,
          projectCode: "CT-26911",
          projectName: "【测试】云汀泵站红线",
          relationLabel: "项目负责人",
          isCrossProject: false,
        },
      ],
      notePath: "02-人物档案/顾之澜.md",
      updatedAt: now,
    })
    .run();

  db.insert(personProjectMemberships)
    .values({
      id: "mem-gu-1",
      projectId,
      personId,
      roleType: "owner_ops",
      relationLabel: "项目负责人",
      revisionId: "rev-1",
      evidenceJson: [],
      updatedAt: now,
    })
    .run();

  db.insert(agentRuns)
    .values({
      id: "run-guard-1",
      projectId,
      status: "completed",
      triggerReason: "init",
      modelName: "test",
      traceEvents: [],
      diffSummary: [],
      vaultSnapshot: {
        schemaVersion: "1.0",
        generatedAt: new Date(now).toISOString(),
        projectOverview: {
          projectName: "【测试】云汀泵站红线",
          stage: "需求调研",
          summary: "云汀泵站测试",
          nextMilestone: "待预算批复",
        },
        truthReconciliation: {
          budgetStatus: "180 万元（估算）",
          scopeStatus: "北侧进水口，暂不清淤",
          conflicts: [],
        },
        stakeholderProtocol: {
          summary: "分口径沟通",
          stakeholders: [],
          communicationRedlines: [
            {
              rule: "不得越权承诺预算与交付",
              reason: "以已核实口径为准",
              audience: "owner",
              severity: "critical",
            },
          ],
        },
        techBoundary: {
          summary: "北侧进水口水深 12 米",
          missingParameters: [],
          hardBoundaries: [],
        },
        actionRoadmap: {
          summary: "跟进预算批复",
          actions: [],
        },
        isolatedDrafts: {
          summary: "对外草稿",
          drafts: [
            {
              id: "draft-gu-1",
              audienceType: "owner",
              recipient: "顾之澜",
              memberId: personId,
              channel: "wechat",
              title: "与顾之澜沟通（项目推进）",
              purpose: "推进确认",
              content: "顾之澜，您好！请问项目预算目前审批进展如何？",
              policyCheck: {
                passed: true,
                checkedRules: ["不得越权承诺预算与交付"],
                violationsFound: [],
                autoRevised: false,
              },
            },
          ],
        },
      },
      policyViolationsIntercepted: 0,
      durationMs: 10,
      createdAt: now,
    })
    .run();

  const matContent =
    "2026-12-27 16:30 顾之澜：云汀泵站预算调整了。原估 180 万元，现改为上限 150 万元，仍未批复。请勿对外承诺金额。\n2026-12-27 16:32 顾之澜：确认只勘察北侧进水口。暂不清淤。北侧水深仍为 12 米。";
  db.insert(sourceMaterials)
    .values({
      id: "mat-guard-1",
      projectId,
      type: "chat_log",
      title: "预算调整记录",
      sourceAuthor: "顾之澜",
      recordedAt: "2026-12-27 16:32",
      content: matContent,
      isUserAdded: true,
      sortOrder: 1,
      updatedAt: now,
    })
    .run();

  const quoteUnapproved = "原估 180 万元，现改为上限 150 万元，仍未批复。";
  const quoteBan = "请勿对外承诺金额。";
  const quoteScope = "确认只勘察北侧进水口。暂不清淤。北侧水深仍为 12 米。";
  const makeAnchor = (quote: string) => {
    const startOffset = matContent.indexOf(quote);
    return {
      materialId: "mat-guard-1",
      materialTitle: "预算调整记录",
      quote,
      speaker: "顾之澜",
      timestamp: "2026-12-27 16:30",
      startOffset,
      endOffset: startOffset + quote.length,
      lineStart: 1,
      matched: true,
    };
  };

  db.insert(structuredFacts)
    .values([
      {
        id: "fact-scope-1",
        projectId,
        revisionId: "rev-1",
        category: "confirmed_fact",
        subject: "云汀泵站",
        predicate: "检查范围",
        value: "只勘察北侧进水口，暂不清淤",
        title: "检查范围",
        statement: quoteScope,
        status: "verified",
        severity: "normal",
        relatedPeople: ["顾之澜"],
        evidenceJson: [makeAnchor(quoteScope)],
        createdAt: now,
      },
      {
        id: "fact-budget-est-1",
        projectId,
        revisionId: "rev-1",
        category: "confirmed_fact",
        subject: "云汀泵站",
        predicate: "原估预算",
        value: "180 万元（估算）",
        title: "原估预算",
        statement: "原估预算 180 万元，还未批复。",
        status: "verified",
        severity: "high",
        relatedPeople: ["顾之澜"],
        evidenceJson: [makeAnchor(quoteUnapproved)],
        createdAt: now,
      },
      {
        id: "fact-unapproved-1",
        projectId,
        revisionId: "rev-1",
        category: "confirmed_fact",
        subject: "云汀泵站",
        predicate: "审批状态",
        value: "仍未批复",
        title: "审批状态",
        statement: quoteUnapproved,
        status: "verified",
        severity: "high",
        relatedPeople: ["顾之澜"],
        evidenceJson: [makeAnchor(quoteUnapproved)],
        createdAt: now + 10,
      },
      {
        id: "fact-redline-ban-1",
        projectId,
        revisionId: "rev-1",
        category: "redline_rule",
        subject: "云汀泵站",
        predicate: "对外口径红线",
        value: "请勿对外承诺金额",
        title: "对外口径红线",
        statement: quoteBan,
        status: "verified",
        severity: "critical",
        relatedPeople: ["顾之澜"],
        evidenceJson: [makeAnchor(quoteBan)],
        createdAt: now + 20,
      },
    ])
    .run();

  db.insert(archiveJobs)
    .values({
      id: "task-pending-budget",
      projectId,
      conversationId: "conv-guard",
      contentHash: "hash-guard-1",
      materialId: "mat-guard-1",
      userMessageId: "msg-guard-1",
      status: "waiting",
      waitingReason: "budget_change",
      inputText: "预算改为上限 150 万元",
      baseRevisionId: "rev-1",
      createdAt: now,
      updatedAt: now,
    })
    .run();

  db.insert(archivePlanItems)
    .values({
      id: "item-pending-150",
      taskId: "task-pending-budget",
      projectId,
      groupId: "group-budget-1",
      itemKind: "fact",
      proposalHash: "prop-150",
      title: "预算上限变更",
      summary: "预算改为上限 150 万元",
      beforeValue: "180 万元（估算）",
      afterValue: "上限 150 万元",
      status: "pending_confirmation",
      waitReason: "budget_change",
      payloadJson: {},
      evidenceJson: [],
      createdAt: now,
      updatedAt: now,
    })
    .run();

  const prep = prepareContact(personId, projectId);
  assert.ok(prep?.draft);
  const prepDraft = prep.draft;

  const badContent = "顾之澜，您好，项目预算已批复 150 万元，我方正式承诺按此金额执行。";
  const checkBadRes = await app.request("/api/vault/check-redlines", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      draftId: prepDraft.id,
      recipient: prepDraft.recipient,
      audienceType: prepDraft.audienceType,
      title: prepDraft.title,
      content: badContent,
    }),
  });
  assert.equal(checkBadRes.status, 200);
  const checkBadJson = (await checkBadRes.json()) as {
    passed: boolean;
    violations: string[];
    credential?: string;
  };
  assert.equal(checkBadJson.passed, false);
  assert.equal(checkBadJson.credential, undefined);
  assert.ok(checkBadJson.violations.some((v) => v.includes("尚未批复")));
  assert.ok(checkBadJson.violations.some((v) => v.includes("请勿对外承诺金额")));
  assert.ok(checkBadJson.violations.some((v) => v.includes("尚待裁决")));

  const safeInquiry =
    "顾之澜，您好！请问项目预算是否已批复？原估 180 万元与上限 150 万元目前进展如何？";
  const checkSafeRes = await app.request("/api/vault/check-redlines", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      draftId: prepDraft.id,
      recipient: prepDraft.recipient,
      audienceType: prepDraft.audienceType,
      title: prepDraft.title,
      content: safeInquiry,
    }),
  });
  assert.equal(checkSafeRes.status, 200);
  const checkSafeJson = (await checkSafeRes.json()) as {
    passed: boolean;
    credential?: string;
  };
  assert.equal(checkSafeJson.passed, true);
  assert.ok(checkSafeJson.credential);

  const safeNegation = "顾之澜，您好！项目预算尚未批复，我方暂不对外承诺金额。";
  const checkNegRes = await app.request("/api/vault/check-redlines", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      draftId: prepDraft.id,
      recipient: prepDraft.recipient,
      audienceType: prepDraft.audienceType,
      title: prepDraft.title,
      content: safeNegation,
    }),
  });
  assert.equal(checkNegRes.status, 200);
  const checkNegJson = (await checkNegRes.json()) as { passed: boolean; credential?: string };
  assert.equal(checkNegJson.passed, true);
  assert.ok(checkNegJson.credential);

  const copyBadRes = await app.request(
    `/api/projects/${projectId}/drafts/${encodeURIComponent(prepDraft.id)}/prepare-copy`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        draftId: prepDraft.id,
        recipient: prepDraft.recipient,
        audienceType: prepDraft.audienceType,
        title: prepDraft.title,
        content: badContent,
        credential: checkSafeJson.credential,
      }),
    },
  );
  assert.equal(copyBadRes.status, 422);

  const saveBadRes = await app.request(`/api/people/${personId}/contact-prep`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      draftId: prepDraft.id,
      recipient: prepDraft.recipient,
      audienceType: prepDraft.audienceType,
      title: prepDraft.title,
      content: badContent,
      credential: checkSafeJson.credential,
    }),
  });
  assert.equal(saveBadRes.status, 409);

  const copySafeRes = await app.request(
    `/api/projects/${projectId}/drafts/${encodeURIComponent(prepDraft.id)}/prepare-copy`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        draftId: prepDraft.id,
        recipient: prepDraft.recipient,
        audienceType: prepDraft.audienceType,
        title: prepDraft.title,
        content: safeNegation,
        credential: checkNegJson.credential,
      }),
    },
  );
  assert.equal(copySafeRes.status, 200);

  const saveSafeRes = await app.request(`/api/people/${personId}/contact-prep`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      draftId: prepDraft.id,
      recipient: prepDraft.recipient,
      audienceType: prepDraft.audienceType,
      title: prepDraft.title,
      content: safeNegation,
      credential: checkNegJson.credential,
    }),
  });
  assert.equal(saveSafeRes.status, 200);
});

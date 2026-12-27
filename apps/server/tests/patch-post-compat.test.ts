import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

test("待办与笔记路由兼容 POST 与 PATCH 且复用权限与版本控制", async (t) => {
  const dir = mkdtempSync(path.resolve(".patch-post-test-"));
  process.env.DATABASE_URL = path.join(dir, "test.db");
  process.env.VAULT_DIR = path.join(dir, "vault");
  const prevAllowed = process.env.HARNESS_ALLOWED_PROJECTS;
  t.after(() => {
    process.env.HARNESS_ALLOWED_PROJECTS = prevAllowed ?? "";
    rmSync(dir, { recursive: true, force: true });
  });

  const { sqlite, ensureTables, db } = await import("../src/db/index.js");
  t.after(() => sqlite.close());
  ensureTables();

  const { projects, knowledgeCards, agentRuns } = await import("../src/db/schema.js");
  const { upsertVaultNote } = await import("../src/vault/notes/write.js");
  const { app } = await import("../src/app.js");

  const projectId = "proj-compat-1";
  const now = Date.now();
  db.insert(projects)
    .values({
      id: projectId,
      code: "CT-9901",
      name: "兼容测试泵站",
      sceneTag: "测试",
      ownerOrg: "测试业主",
      channelOrg: null,
      salesRep: "夏明舟",
      companyBackground: "测试",
      currentStage: "测试中",
      estimatedAmount: "",
      updatedAt: now,
    })
    .run();

  const initialActions = [
    {
      id: "act-1",
      title: "发北侧勘察清单",
      details: "发给顾之澜",
      owner: "夏明舟",
      targetParty: "顾之澜",
      side: "内部" as const,
      deadline: "2026-12-28 前",
      urgency: "high" as const,
      category: "internal_align" as const,
      completed: false,
      confirmed: false,
      evidence: [],
      actionVersion: 0,
      manual: false,
    },
  ];

  db.insert(agentRuns)
    .values({
      id: "run-init",
      projectId,
      status: "completed",
      triggerReason: "初始化",
      modelName: "test",
      traceEvents: [],
      diffSummary: [],
      vaultSnapshot: {
        truthReconciliation: {
          summary: "测试",
          projectStage: "测试中",
          budgetStatus: "待补充",
          timelineOverview: "",
          conflicts: [],
          crossProjectNoise: [],
        },
        stakeholderProtocol: { stakeholders: [], communicationRedlines: [] },
        techBoundary: { asrCorrections: [], capabilityItems: [], missingParameters: [] },
        actionRoadmap: { actions: initialActions },
        isolatedDrafts: { drafts: [] },
      },
      policyViolationsIntercepted: 0,
      durationMs: 0,
      createdAt: now,
    })
    .run();

  db.insert(knowledgeCards)
    .values({
      id: `${projectId}:action_roadmap`,
      projectId,
      runId: "run-init",
      cardType: "action_roadmap",
      title: "分阶段推进路线卡",
      payload: { actions: initialActions },
      changeStatus: "updated",
      changeSummary: "初始化待办",
      updatedAt: now,
    })
    .run();

  upsertVaultNote({
    relPath: `projects/CT-9901-${projectId}/01-项目背景与能力边界.md`,
    category: "projects",
    projectId,
    personId: null,
    title: "01-项目背景与能力边界",
    content: "# 兼容测试泵站\n\n## 项目概述\n- 初始说明\n",
    tags: ["测试"],
    source: "seed",
    summary: "初始化测试笔记",
  });

  const postDone = await app.request(`/api/projects/${projectId}/actions/act-1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedVersion: 0, completed: true, confirmed: true }),
  });
  assert.equal(postDone.status, 200);
  const postDoneJson = (await postDone.json()) as {
    ok: boolean;
    actions: Array<{ id: string; completed: boolean; confirmed: boolean; actionVersion?: number }>;
  };
  assert.equal(postDoneJson.actions[0]?.completed, true);
  assert.equal(postDoneJson.actions[0]?.confirmed, true);

  const listAfterPost = await app.request("/api/actions");
  assert.equal(listAfterPost.status, 200);
  const listed = (await listAfterPost.json()) as {
    items: Array<{ projectId: string; action: { id: string; completed: boolean } }>;
  };
  const found = listed.items.find((i) => i.projectId === projectId && i.action.id === "act-1");
  assert.equal(found?.action.completed, true);

  const patchUndo = await app.request(`/api/projects/${projectId}/actions/act-1`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedVersion: 0, completed: false }),
  });
  assert.equal(patchUndo.status, 200);

  const postFollow = await app.request(`/api/projects/${projectId}/actions/act-1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedVersion: 0,
      followUp: {
        kind: "已联系",
        key: "follow-key-1",
        person: "顾之澜",
        channel: "微信",
        note: "已微信确认清单范围",
      },
    }),
  });
  assert.equal(postFollow.status, 200);
  const postFollowJson = (await postFollow.json()) as {
    actions: Array<{ id: string; actionVersion?: number; follow?: { person: string } }>;
  };
  const v1 = postFollowJson.actions[0]?.actionVersion ?? 0;
  assert.equal(v1, 1);
  assert.equal(postFollowJson.actions[0]?.follow?.person, "顾之澜");

  const staleFollow = await app.request(`/api/projects/${projectId}/actions/act-1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      expectedVersion: 0,
      followUp: {
        kind: "复核",
        key: "follow-key-2",
        note: "用旧版本提交应被拦截",
      },
    }),
  });
  assert.equal(staleFollow.status, 409);

  const treeRes = await app.request(`/api/vault/tree?projectId=${projectId}`);
  assert.equal(treeRes.status, 200);
  const treeJson = (await treeRes.json()) as {
    notes: Array<{ path: string; version: number; category: string }>;
  };
  const noteMeta = treeJson.notes.find((n) => n.category === "projects");
  assert.ok(noteMeta);

  const postNote = await app.request("/api/vault/note", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      path: noteMeta.path,
      expectedVersion: noteMeta.version,
      operation: "append_section",
      heading: "POST 保存验证",
      newText: "- 已通过 POST 写入笔记",
      reason: "验证 POST 兼容",
    }),
  });
  assert.equal(postNote.status, 200);
  const postNoteJson = (await postNote.json()) as {
    ok: boolean;
    note?: { version: number; content: string };
  };
  assert.equal(postNoteJson.ok, true);
  assert.ok(postNoteJson.note?.content.includes("已通过 POST 写入笔记"));
  const nextVersion = postNoteJson.note?.version ?? 0;
  assert.ok(nextVersion > noteMeta.version);

  const staleNotePost = await app.request("/api/vault/note", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      path: noteMeta.path,
      expectedVersion: noteMeta.version,
      operation: "append_section",
      heading: "过期版本测试",
      newText: "- 不应写入",
      reason: "验证过期版本拦截",
    }),
  });
  assert.equal(staleNotePost.status, 409);

  const patchNote = await app.request("/api/vault/note", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      path: noteMeta.path,
      expectedVersion: nextVersion,
      operation: "append_section",
      heading: "PATCH 保留验证",
      newText: "- PATCH 依然可用",
      reason: "验证保留 PATCH",
    }),
  });
  assert.equal(patchNote.status, 200);

  process.env.HARNESS_ALLOWED_PROJECTS = "other-project";
  const deniedAction = await app.request(`/api/projects/${projectId}/actions/act-1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expectedVersion: v1, completed: true }),
  });
  assert.equal(deniedAction.status, 403);
  const deniedNote = await app.request("/api/vault/note", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      path: noteMeta.path,
      expectedVersion: nextVersion,
      operation: "append_section",
      heading: "越权测试",
      newText: "- 应拦截",
      reason: "验证越权拦截",
    }),
  });
  assert.equal(deniedNote.status, 403);
});

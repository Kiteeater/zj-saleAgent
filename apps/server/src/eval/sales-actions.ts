import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type ActionRoadmapPayload,
  ArchiveExtractionOutputSchema,
  actionDate,
} from "@cangting/shared";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "sales-actions-"));
process.env.DATABASE_URL = path.join(root, "db.sqlite");
process.env.VAULT_DIR = path.join(root, "vault");
process.env.ARCHIVE_WORKER_AUTOSTART = "0";
process.env.ENABLE_DEMO_SEED = "";
process.env.LLM_API_KEY = "";
process.env.DEEPSEEK_API_KEY = "";
const { ensureTables, sqlite } = await import("../db/index.js");
const { app } = await import("../app.js");
const { processArchiveJob } = await import("../vault/archive-jobs.js");
const { setArchiveExtractorForTest } = await import("../agent/agents/archive-extractor.js");
const { mergeActions, actionFromFact } = await import("../vault/sales-actions.js");
type Action = ActionRoadmapPayload["actions"][number];
async function request(url: string, body?: object, method = body ? "POST" : "GET") {
  const res = await app.request(`http://localhost/api/${url}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  assert.ok(res.ok, text);
  return JSON.parse(text);
}
try {
  ensureTables();
  assert.equal(actionDate("2028年2月29日前"), "2028-02-29");
  for (const date of ["2027-02-29", "周五中午", "下个月", "3月2日", "2027年3月上旬"])
    assert.equal(actionDate(date), null);
  let calls = 0;
  setArchiveExtractorForTest(async ({ material }) => {
    calls++;
    const deadline = material.content.includes("周五") ? "周五" : "2027年3月2日";
    const fact = {
      category: "confirmed_action",
      title: "提交清单",
      statement: material.content,
      subject: "陈工",
      predicate: "提交清单",
      value: deadline,
      commitment: { owner: "陈工", side: "客户", targetParty: "林工", deadline },
      evidence: [
        { materialId: material.id, materialTitle: material.title, quote: material.content },
      ],
    };
    const output = ArchiveExtractionOutputSchema.parse({ confidence: "high", facts: [fact] });
    const extracted = output.facts[0];
    assert.ok(extracted);
    const uncertain = actionFromFact(
      {
        ...extracted,
        commitment: { ...fact.commitment, side: "客户", owner: "王工", deadline: "2030-01-01" },
      },
      "unknown",
    );
    assert.equal(uncertain.owner, "待确认");
    assert.equal(uncertain.deadline, "待确认");
    assert.equal(uncertain.side, "待确认");
    return { modelName: "test", modelCalls: 1, traceEvents: [], output };
  });
  const ids: string[] = [];
  for (const [name, code, deadline] of [
    ["松溪泵站", "SX-01", "周五"],
    ["新港水闸", "XG-02", "2027年3月2日"],
  ]) {
    const { project } = await request("projects", { name, code });
    ids.push(project.id);
    const url = `projects/${project.id}/archive-jobs`;
    const input = { message: `${name} ${code}，陈工答应${deadline}给林工提交清单。` };
    const job = await request(url, input);
    const result = await processArchiveJob(job.taskId);
    assert.equal(result?.status, "succeeded", result?.errorMessage ?? result?.stageDetail);
    assert.ok(result.publishedRevisionId);
    assert.equal((await request(url, input)).deduplicated, true);
    const detail = await request(`projects/${project.id}`);
    const action = detail.latestRun.vaultSnapshot.actionRoadmap.actions[0];
    assert.equal(action.deadline, deadline);
    assert.equal(action.evidence[0].quote, input.message);
    assert.equal(action.targetParty, "林工");
  }
  assert.equal(calls, 2);
  const rows = (await request("actions")).items as { projectId: string; action: Action }[];
  assert.equal(rows.length, 2);
  const first = rows.find((r) => r.projectId === ids[0]);
  assert.ok(first);
  const { projectId, action } = first;
  const url = `projects/${projectId}/actions/${action.id}`;
  await request(url, { title: "复核清单", confirmed: true }, "PATCH");
  await request(url, { completed: true }, "PATCH");
  const extra = await request(`projects/${projectId}/archive-jobs`, {
    message: "松溪泵站 SX-01，林工再次确认陈工答应周五提交清单。",
  });
  const linked = await processArchiveJob(extra.taskId);
  assert.equal(linked?.status, "succeeded", linked?.errorMessage ?? linked?.stageDetail);
  const detail = await request(`projects/${projectId}`);
  const overview = await request(`projects/${projectId}/vault-overview`);
  assert.equal(
    overview.deterministicFacts.filter(
      (f: { category: string }) => f.category === "confirmed_action",
    ).length,
    1,
  );
  const card = detail.cards.find((c: { cardType: string }) => c.cardType === "action_roadmap");
  assert.equal(card.payload.actions.length, 1);
  assert.equal(card.payload.actions[0].evidence.length, 2);
  assert.equal(card.payload.actions[0].completed, true);
  assert.equal(card.payload.actions[0].title, "复核清单");
  assert.equal(
    (await request(`projects/${ids[1]}`)).cards.find(
      (c: { cardType: string }) => c.cardType === "action_roadmap",
    ).payload.actions[0].completed,
    false,
  );
  await request(url, { completed: false }, "PATCH");
  const recalculated = mergeActions(projectId, [action, action], detail.materials);
  assert.equal(recalculated.actions.length, 1);
  const rewritten = mergeActions(
    projectId,
    [{ ...action, id: "new-id", title: "发清单" }],
    detail.materials,
  );
  assert.equal(rewritten.actions.length, 1);
  assert.equal(rewritten.actions[0]?.title, "复核清单");
  const { getLatestCompletedVault } = await import("../vault/vault-manager.js");
  assert.equal(getLatestCompletedVault(projectId)?.actionRoadmap.actions[0]?.title, "复核清单");
  assert.equal(detail.latestRun.vaultSnapshot.actionRoadmap.actions[0].title, "提交清单");
  assert.equal(recalculated.actions[0]?.title, "复核清单");
  assert.equal(recalculated.actions[0]?.confirmed, true);
  assert.equal(recalculated.actions[0]?.completed, false);
  console.log("销售待办：日期、证据、跨项目归档、重导、人工修订、重开与旧材料重算通过");
} finally {
  setArchiveExtractorForTest(null);
  sqlite.close();
  fs.rmSync(root, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ArchiveJobItemSchema } from "@cangting/shared";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "sa-eval-"));
Object.assign(process.env, {
  DATABASE_URL: path.join(root, "test.db"),
  VAULT_DIR: path.join(root, "vault"),
  ARCHIVE_WORKER_AUTOSTART: "0",
  ENABLE_DEMO_SEED: "",
  LLM_API_KEY: "",
  DEEPSEEK_API_KEY: "",
});
const { ensureTables, sqlite } = await import("../db/index.js");
ensureTables();
const { app } = await import("../app.js");
const { setArchiveExtractorForTest } = await import("../agent/archive-extractor.js");
const { processArchiveJob } = await import("../vault/archive-jobs.js");
async function api(url: string, body?: unknown, status = 200) {
  const r = await app.request(
    `/api/projects${url}`,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : {},
  );
  const result = await r.json();
  assert.equal(r.status, status, JSON.stringify(result).slice(0, 300));
  return result;
}
async function create(code: string) {
  const id = (await api("", { name: `${code}泵站`, code, ownerOrg: "测试单位" }, 201)).project.id;
  process.env.SALES_ATTENTION_PROJECT = id;
  return `/${id}/archive-jobs`;
}
async function read(base: string, id: string) {
  return ArchiveJobItemSchema.parse((await api(`${base}/${id}`)).job);
}
async function paste(base: string, message: string) {
  const { taskId } = await api(base, { message }, 202);
  setArchiveExtractorForTest(async ({ material }) => ({
    modelName: "fixture",
    modelCalls: 1,
    traceEvents: [],
    output: {
      confidence: "high",
      reason: "",
      people: [],
      drafts: [],
      facts: [
        {
          subject: "客户",
          predicate: message,
          value: message,
          title: message,
          statement: message,
          category: "confirmed_action",
          severity: "normal",
          status: "verified",
          relatedPeople: [],
          evidence: [{ materialId: material.id, materialTitle: material.title, quote: message }],
        },
      ],
    },
  }));
  const job = await processArchiveJob(taskId);
  assert.equal(job?.status, "succeeded", job?.errorMessage ?? job?.stageDetail);
  return read(base, taskId);
}
try {
  const base = await create("SA1");
  const m1 = "预算先按 180 万估。";
  const m2 = "预算上限改为 150 万。我们希望做清理，请周三前回复。";
  await paste(base, m1);
  const budget = await paste(base, m2);
  const events = budget.businessEvents ?? [];
  assert.equal(events.length, 3);
  assert.equal(events[0].deltaCny, -300000);
  assert.equal(events[0].evidenceIds.length, 2);
  assert.equal(events[0].occurredAt, null);
  assert.equal(events[0].state, "proposed");
  assert.match(JSON.stringify(events), /周三前回复/);
  assert.equal(
    (await paste(base, "研发还没确认能不能做。")).businessEvents?.[0].after.value,
    "未确认",
  );
  await paste(base, m2);
  await paste(base, `客户补充：${m2}`);
  assert.equal((await read(base, budget.id)).businessEvents?.[0].after.evidence.length, 2);
  assert.equal(sqlite.prepare("select count(*) from structured_facts").pluck().get(), 5);
  const other = await create("SA2");
  const late = await paste(other, m2);
  assert.equal(late.businessEvents?.[0].before, undefined);
  await paste(other, m1);
  assert.equal((await read(other, late.id)).businessEvents?.[0].deltaCny, -300000);
  await api(`${other}/${budget.id}`, undefined, 404);
  console.log("SA-01 passed");
} finally {
  sqlite.close();
  fs.rmSync(root, { recursive: true, force: true });
}

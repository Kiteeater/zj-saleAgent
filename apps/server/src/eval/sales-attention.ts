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
      people: message.includes("旧绳")
        ? [
            {
              name: "吕师傅",
              aliases: [],
              org: "泵站",
              roleType: "owner_ops",
              relationLabel: "现场",
              stance: "",
              coreConcerns: [],
              redlines: [],
              mustNotMention: [],
              evidence: [
                { materialId: material.id, materialTitle: material.title, quote: message },
              ],
            },
          ]
        : [],
      drafts: [],
      facts: [
        {
          subject: "客户",
          predicate: message,
          value: message,
          title: message,
          statement: message,
          category: message.endsWith("水深范围") ? "missing_param" : "confirmed_action",
          severity: "normal",
          status: "verified",
          relatedPeople: message.includes("旧绳") ? ["吕师傅"] : [],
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
  if (process.argv[2] !== "SA-01") {
    process.env.SALES_ATTENTION_PROJECT = base.split("/")[1];
    const projectId = base.split("/")[1];
    const { getLatestCompletedVault, getVaultTree, getVaultNote } = await import(
      "../vault/vault-manager.js"
    );
    const latest = () => getLatestCompletedVault(projectId);
    const note = (key: string) => {
      const n = getVaultTree(projectId).find((n) => n.moduleKey === key);
      assert(n);
      const detail = getVaultNote(n.path);
      assert(detail);
      return detail;
    };
    await paste(base, "王工承诺周五交付清理方案。");
    const original = latest()?.actionRoadmap.actions[0];
    await paste(base, "清理先暂缓，查坝独立推进。");
    const scope = latest()?.actionRoadmap.actions;
    assert.equal(scope?.length, 2);
    assert.equal(scope?.[0].id, original?.id);
    assert.match(scope?.[0].details ?? "", /暂缓/);
    assert.match(scope?.[1].title ?? "", /查坝/);
    const event = (await read(base, budget.id)).businessEvents?.[0];
    assert(event);
    const decide = `${base}/${budget.id}/decide`;
    const cmd = {
      eventId: event.id,
      base: event.base,
      key: "a",
      action: "accept",
      reason: "采纳上限",
    };
    const accepted = await api(decide, cmd);
    assert.equal((await api(decide, cmd)).result.revision, accepted.result.revision);
    assert.equal(latest()?.truthReconciliation.budgetStatus, "上限 150 万");
    await api(decide, { ...cmd, key: "b" }, 409);
    await paste(base, "进水口水深范围");
    await paste(base, "出水口水深范围");
    const progress = note("progress").contentHash;
    await paste(base, "吕师傅：进水口水深 11–12 米，露出旧绳，有缠绕风险。");
    assert.equal(note("progress").contentHash, progress);
    assert.match(note("people").content, /吕师傅/);
    assert.match(note("facts").content, /缠绕风险/);
    assert.deepEqual(
      latest()?.techBoundary.missingParameters.map((m) => m.paramName),
      ["出水口水深范围"],
    );
    assert(latest()?.actionRoadmap.actions.some((a) => a.title.includes("缠绕")));
    const patch = async (structuredPatch: unknown) => {
      const n = note("background");
      const r = await app.request("/api/vault/note", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          path: n.path,
          expectedVersion: n.version,
          structuredPatch,
        }),
      });
      assert.equal(r.status, 200, (await r.text()).slice(0, 200));
    };
    const item = latest()?.techBoundary.missingParameters[0];
    await patch({ resolveMissingParam: { ...item, confirmedValue: "13米" } });
    assert.match(note("background").content, /13米/);
    await patch({ upsertMissingParam: item });
    assert.doesNotMatch(note("background").content, /13米/);
    assert.equal(latest()?.techBoundary.missingParameters[0].id, item?.id);
    const undo = { ...cmd, base: accepted.job.businessEvents[0].base, action: "undo", key: "u" };
    await api(`${base}/${budget.id}/undo`, undo);
    assert.equal(latest()?.truthReconciliation.budgetStatus, "原估 180 万");
    const n = note("progress");
    const r = await app.request("/api/vault/note", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        path: n.path,
        expectedVersion: n.version,
        operation: "append_section",
        newText: "人工修订，不得覆盖",
      }),
    });
    assert.equal(r.status, 200);
    await api(
      decide,
      { ...cmd, key: "c", base: (await read(base, budget.id)).businessEvents?.[0].base },
      409,
    );
    assert.match(note("progress").content, /人工修订/);
    console.log("SA-02 passed");
  }
} finally {
  sqlite.close();
  fs.rmSync(root, { recursive: true, force: true });
}

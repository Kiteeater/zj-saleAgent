import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ArchiveJobItemSchema } from "@cangting/shared";
import type { ContactPrep } from "../vault/contact-prep.js";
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
const { setArchiveExtractorForTest } = await import("../agent/agents/archive-extractor.js");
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
async function paste(base: string, message: string, link?: string) {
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
  if (link && job?.status === "waiting") {
    await api(`${base}/${taskId}/confirm`, {
      expectedBaseRevisionId: job.baseRevisionId ?? null,
      action: "select_candidate",
      selectedCandidateId: `link:${link}`,
      reason: "已核对为同一人",
    });
    return read(base, taskId);
  }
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
  if (process.argv[2] === "SA-01") {
    setArchiveExtractorForTest(null);
    const jobs = await create("SSE1");
    const source = "客户：预算先按 190 万估。";
    const { taskId, materialId } = await api(jobs, { message: source }, 202);
    const previousFetch = globalThis.fetch;
    let call = 0;
    process.env.LLM_API_KEY = "offline-test";
    process.env.LLM_BASE_URL = "https://example.invalid";
    try {
      globalThis.fetch = async (url) => {
        assert.equal(url, "https://example.invalid/v1/chat/completions");
        call++;
        assert(call <= 3);
        const args =
          call === 1
            ? "{}"
            : JSON.stringify({
                extraction: {
                  confidence: "high",
                  facts: [
                    {
                      subject: "客户",
                      predicate: "估算",
                      title: "原估",
                      statement: source,
                      value: "190 万",
                      relatedPeople: ["客户"],
                      evidence: [{ materialId, materialTitle: "模拟材料", quote: source }],
                    },
                  ],
                },
              });
        const deltas =
          call === 3
            ? [{ content: "已整理" }]
            : [
                {
                  tool_calls: [
                    {
                      index: 0,
                      id: `c${call}`,
                      function: {
                        name: call === 1 ? "read_archive_input" : "commit_archive_extraction",
                        arguments: args.slice(0, 1),
                      },
                    },
                  ],
                },
                { tool_calls: [{ index: 0, function: { arguments: args.slice(1) } }] },
              ];
        return new Response(
          `${deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`).join("")}data: [DONE]\n\n`,
        );
      };
      const job = await processArchiveJob(taskId);
      assert.equal(job?.status, "succeeded", job?.errorMessage ?? job?.stageDetail);
      assert.equal(job?.businessEvents?.[0].after.cny, 1900000);
      assert.equal(call, 3);
    } finally {
      globalThis.fetch = previousFetch;
      process.env.LLM_API_KEY = "";
      process.env.LLM_BASE_URL = "";
    }
  }
  console.log("SA-01 passed");
  if (["SA-08", "SA-09"].includes(process.argv[2])) {
    const jobs = await create("SA8");
    const id = jobs.split("/")[1];
    process.env.SALES_ATTENTION_SCOPE = id;
    const url = `/${id}/decision-chain`;
    const chain = async () =>
      (await api(url)) as import("../vault/decision-chain.js").DecisionChain;
    assert.deepEqual((await chain()).progress.nodes, []);
    await api(`/${base.split("/")[1]}/decision-chain`, undefined, 403);
    await paste(jobs, "客户计划下周提交方案。");
    assert.equal((await chain()).progress.nodes[0]?.status, "计划");
    await paste(jobs, "客户：请确认查坝范围。");
    assert.equal((await chain()).progress.nodes[0]?.status, "待确认");
    await paste(jobs, "吕师傅：确认查坝独立推进，留意旧绳。");
    const before = await chain();
    const person = before.people[0];
    assert.equal(before.progress.nodes[0].memberId, person.id);
    assert.equal(before.progress.nodes[0].status, "已确认");
    assert.equal(before.progress.nodes[0].at, null);
    const role = {
      version: before.version,
      person: person.id,
      kind: "决策",
      value: "成立",
      reason: "现场复核",
      other: null,
    };
    await api(url, role);
    await api(url, role, 409);
    const overview = await api(`/${id}/vault-overview`);
    assert.equal(overview.decisionProgress.contact.id, person.id);
    assert.deepEqual(overview.decisionProgress, (await chain()).progress);
    if (process.argv[2] === "SA-09") {
      await paste(jobs, "吕师傅：进水口水深 11–12 米，露出旧绳，有缠绕风险。");
      await paste(jobs, "维修框架清单缺页，请核对。");
      const path = `/api/people/${person.id}/contact-prep`;
      const get = async () =>
        (await (await app.request(`${path}?projectId=${id}`)).json()) as ContactPrep;
      const post = async (url: string, body: unknown) =>
        app.request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
      const review = "/api/vault/check-redlines";
      const member = sqlite.prepare(
        "update person_project_memberships set role_type=?,relation_label=? where person_id=? and project_id=?",
      );
      for (const [role, label, title] of [
        ["owner_decision", "业主", "范围确认微信"],
        ["channel_partner", "渠道", "清单追询"],
        ["internal", "研发", "研发评估单"],
        ["owner_ops", "现场", "点位核对单"],
      ]) {
        member.run(role, label, person.id, id);
        const prep = await get();
        const d = prep.draft;
        assert(d, JSON.stringify(prep).slice(0, 240));
        assert.equal(d.title, title);
        assert.equal(prep.recommendedDraftId, d.id);
        if (role === "internal" || role === "owner_ops") assert.match(d.content, /11–12 米/);
        if (role === "internal") assert.match(d.content, /旧绳缠绕/);
        const body = {
          projectId: id,
          draftId: d.id,
          recipient: d.recipient,
          title: d.title,
          audienceType: d.audienceType,
          content: d.content,
        };
        const result = await (await post(review, body)).json();
        assert(result.credential, JSON.stringify(result));
        for (const bad of ["16 万", "望桐桥", "保证清干净", "整套涉密照片"])
          assert.equal(
            (await (await post(review, { ...body, content: d.content + bad })).json()).passed,
            false,
          );
        assert(!(await (await post(review, { ...body, recipient: "不同成员" })).json()).passed);
        assert(
          !(
            await (
              await post(review, {
                ...body,
                audienceType: role === "internal" ? "owner" : "internal_rd",
              })
            ).json()
          ).passed,
        );
        assert.equal((await post(review, { ...body, projectId: base.split("/")[1] })).status, 403);
        const copy = `/api/projects/${id}/drafts/${encodeURIComponent(d.id)}/prepare-copy`;
        assert.equal((await post(copy, { ...body, credential: result.credential })).status, 200);
        assert.equal((await post(copy, { ...body, credential: "0.expired" })).status, 422);
        if (role === "internal") {
          const edited = { ...body, content: `${d.content}谢谢！` };
          const credential = (await (await post(review, edited)).json()).credential;
          for (let i = 0; i < 2; i++)
            assert.equal((await post(path, { ...edited, credential })).status, 200);
          assert.equal((await get()).versions.length, 1);
          assert.equal((await get()).draft?.content, edited.content);
          assert.equal((await post(copy, { ...body, credential: result.credential })).status, 422);
        }
      }
    }
    if (process.argv[2] === "SA-09") {
      const action = (await chain()).progress.action;
      assert(action);
      const change = await app.request(`/api/projects/${id}/actions/${action.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedVersion: action.actionVersion ?? 0,
          targetParty: person.name,
        }),
      });
      assert.equal(change.status, 200);
      const second = other.split("/")[1];
      process.env.SALES_ATTENTION_PROJECT = `${id},${second}`;
      process.env.SALES_ATTENTION_SCOPE = `${id},${second}`;
      await paste(other, "吕师傅：出水口水深 6–7 米，露出旧绳，有缠绕风险。", person.id);
      const route = `/api/people/${person.id}/contact-prep?projectId=${second}`;
      const otherPrep = await (await app.request(route)).json();
      assert.match(otherPrep.draft.content, /6–7/);
      assert.doesNotMatch(otherPrep.draft.content, /11–12/);
      const d = otherPrep.draft;
      const body = {
        projectId: second,
        recipient: d.recipient,
        draftId: d.id,
        content: d.content,
        title: d.title,
        audienceType: d.audienceType,
      };
      const post = async (url: string, input: unknown) =>
        app.request(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
      const credential = (await (await post("/api/vault/check-redlines", body)).json()).credential;
      assert(credential);
      process.env.SALES_ATTENTION_SCOPE = id;
      assert.equal((await app.request(route)).status, 403);
      assert.equal(
        (
          await post(`/api/projects/${second}/drafts/${encodeURIComponent(d.id)}/prepare-copy`, {
            ...body,
            credential,
          })
        ).status,
        403,
      );
      const scoped = await (await app.request(`/api/people/${person.id}`)).json();
      assert.deepEqual(
        scoped.person.linkedProjects.map((l: { projectId: string }) => l.projectId),
        [id],
      );
      assert.equal(scoped.note, null);
      process.env.SALES_ATTENTION_SCOPE = `${id},${second}`;
    }
    if (process.argv.includes("--browser")) {
      const { serve } = await import("@hono/node-server");
      const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
      try {
        await new Promise<void>((resolve) => server.once("listening", resolve));
        const address = server.address();
        assert(address && typeof address !== "string");
        const driver = await import(
          new URL("../../../web/eval/draft-review.mjs", import.meta.url).href
        );
        await driver.run(address.port, id, process.argv[2]);
      } finally {
        server.close();
      }
    }

    const prepPath = `/api/people/${person.id}/contact-prep?projectId=${id}`;
    const prior = await (await app.request(prepPath)).json();
    if (process.argv[2] === "SA-09") {
      assert.equal(prior.actions.length, 1);
      assert.equal(prior.actions[0].completed, false);
    }
    await paste(jobs, "客户确认查坝暂停。");
    if (process.argv[2] === "SA-09") {
      assert.equal(
        (await (await app.request(prepPath)).json()).recommendedDraftId,
        prior.recommendedDraftId,
      );
      await paste(jobs, "东区水深 12–13 米。");
      const updated = await (await app.request(prepPath)).json();
      assert.notEqual(updated.recommendedDraftId, prior.recommendedDraftId);
      assert.deepEqual(updated.versions, prior.versions);
      const d = prior.draft;
      const stale = await app.request("/api/vault/check-redlines", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: id,
          draftId: d.id,
          recipient: d.recipient,
          title: d.title,
          audienceType: d.audienceType,
          content: d.content,
          recheck: true,
        }),
      });
      assert.equal((await stale.json()).passed, false);
    }
    assert.equal((await chain()).progress.nodes.filter((n) => n.status === "冲突待核").length, 2);
    const source = sqlite
      .prepare("select * from people_profiles where id=?")
      .get(person.id) as Record<string, unknown>;
    const link = sqlite
      .prepare("select * from person_project_memberships where person_id=? and project_id=?")
      .get(person.id, id) as Record<string, unknown>;
    function duplicate(table: string, row: Record<string, unknown>) {
      sqlite
        .prepare(
          `insert into ${table} values (${Object.keys(row)
            .map(() => "?")
            .join(",")})`,
        )
        .run(...Object.values(row));
    }
    duplicate("people_profiles", { ...source, id: "other", slug: "other", note_path: "other.md" });
    duplicate("person_project_memberships", { ...link, id: "other-link", person_id: "other" });
    assert.equal(
      (await chain()).progress.nodes.find((n) => n.anchor.quote.includes("旧绳"))?.memberId,
      undefined,
    );
    console.log(process.argv[2], "passed");
  }
  if (process.argv[2] === "SA-07") {
    const { priority, localDay, actionTime, comparePriority } = await import("@cangting/shared");
    const { readRoadmap } = await import("../vault/sales-actions.js");
    const jobs = await create("SA7");
    const id = jobs.split("/")[1];
    process.env.SALES_ATTENTION_SCOPE = id;
    const board = async () => {
      const r = await app.request("/api/today");
      assert.equal(r.status, 200);
      return (await r.json()) as ReturnType<typeof import("../today.js").todayBoard>;
    };
    assert.equal((await board()).top.length, 0);
    for (const name of ["核对资料", "确认尺寸", "发送清单", "回复报价"])
      await paste(jobs, `王工承诺周五${name}。`);
    const actions = readRoadmap(id).actions;
    assert.equal(actions.length, 4);
    const now = Date.parse("2026-12-25T10:00:00+08:00");
    const raw = {
      ...actions[0],
      owner: "王工",
      confirmed: true,
      deadline: "周五",
      side: "内部" as const,
    };
    const rank = (patch: Partial<(typeof actions)[number]>) =>
      priority({ ...raw, ...patch }, [], now);
    assert.equal(rank({}).score, 0);
    assert.equal(rank({ side: "我方" }).score, 30);
    assert.equal(rank({ deadline: "2026-12-25" }).score, 25);
    assert.equal(rank({ evidence: [{ ...raw.evidence[0], quote: "影响客户立项" }] }).score, 20);
    assert.equal(rank({ evidence: [{ ...raw.evidence[0], quote: "否则无法报价" }] }).score, 15);
    assert.equal(rank({ owner: "林可" }).score, 10);
    assert.equal(
      rank({
        side: "我方",
        deadline: "2026-12-25",
        owner: "林可",
        evidence: [{ ...raw.evidence[0], quote: "否则无法报价" }],
      }).score,
      80,
    );
    assert.equal(rank({ deadline: "2026-12-25 09:59" }).overdue, true);
    assert(!rank({ deadline: "2026-12-25" }).overdue);
    assert.equal(actionTime("周五"), null);
    assert.equal(localDay(Date.parse("2026-12-31T16:00:00Z")), "2027-01-01");
    for (const a of actions) {
      const r = await app.request(`/api/projects/${id}/actions/${a.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: 0, deadline: "2020-01-01", targetParty: "贺工" }),
      });
      assert.equal(r.status, 200);
    }
    const data = await board();
    assert.equal(data.overdue, 4);
    assert.equal(data.top.length, 3);
    assert.equal(data.items.length, 4);
    assert.deepEqual(
      data.top,
      data.items.slice(0, 3).map((i) => [id, i.action.id]),
    );
    assert.deepEqual([...data.items].reverse().sort(comparePriority), data.items);
    assert.equal(
      (await app.request("/api/today", { headers: { "x-operator-id": "unauthorized" } })).status,
      403,
    );
    if (process.argv.includes("--browser")) {
      const { serve } = await import("@hono/node-server");
      const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
      try {
        await new Promise<void>((resolve) => server.once("listening", resolve));
        const address = server.address();
        assert(address && typeof address !== "string");
        const driver = await import(
          new URL("../../../web/eval/draft-review.mjs", import.meta.url).href
        );
        await driver.run(address.port, id, "SA-07");
      } finally {
        server.close();
      }
    }

    console.log("SA-07 passed");
  }
  if (process.argv[2] === "SA-06") {
    const jobs = await create("SA6");
    const id = jobs.split("/")[1];
    const { readRoadmap } = await import("../vault/sales-actions.js");
    const { followState, resting, actionTime } = await import("@cangting/shared");
    const now = Date.now;
    let tick = Date.parse("2026-12-23T11:00:00+08:00");
    Date.now = () => tick++;
    const at = Date.parse("2026-12-25T10:00:00+08:00");
    assert.equal(actionTime("2026年12月25日 上午10点"), at);
    await paste(jobs, "王工承诺周五交付清理方案。");
    await paste(jobs, "王工承诺另交报价。");
    const list = () => readRoadmap(id).actions;
    const first = list().find((a) => a.title.includes("清理"));
    assert(first);
    const item = () => list().find((a) => a.id === first.id) ?? first;
    const patch = async (body: object, status = 200, project = id) => {
      const res = await app.request(`/api/projects/${project}/actions/${first.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, status, await res.text());
    };
    const send = (kind: string, extra: object = {}, status = 200) =>
      patch(
        {
          expectedVersion: item().actionVersion ?? 0,
          followUp: { key: crypto.randomUUID(), kind, note: "核对缺页", ...extra },
        },
        status,
      );
    await patch({
      targetParty: "贺工",
      details: "保留人工修订",
      expectedVersion: first.actionVersion ?? 0,
    });
    const cmd = {
      expectedVersion: item().actionVersion,
      followUp: {
        key: "one",
        kind: "已联系",
        person: "贺工",
        channel: "微信",
        note: "维修框架清单",
        at,
      },
    };
    await patch(cmd);
    await patch(cmd);
    assert.equal(item().history?.length, 1);
    assert(!item().completed && resting(item(), at - 1));
    assert.equal(followState(item(), at), "到期跟进");
    assert.equal(followState(item(), at + 100), "到期跟进");
    await patch({ completed: true, expectedVersion: item().actionVersion }, 409);
    await patch(cmd, 404, other.split("/")[1]);
    process.env.SALES_ATTENTION_SCOPE = other.split("/")[1];
    await patch(cmd, 403);
    process.env.SALES_ATTENTION_SCOPE = id;
    await send("等待中", { at: at + 60000 });
    await send("撤销");
    assert.equal(item().follow?.at, at);
    tick = at - 1200000;
    const quote = "贺工：清单先给一半。";
    const reply = await paste(jobs, quote);
    await send("部分回复", { materialId: budget.materialId, quote }, 409);
    await send("部分回复", { materialId: reply.materialId, quote });
    assert.equal(followState(item(), at), "部分回复");
    await send("解决", {}, 409);
    await paste(jobs, "清理暂缓，查坝独立推进。");
    assert(item().reviewReason);
    await send("继续");
    const full = "贺工：缺页已补齐。";
    const final = await paste(jobs, full);
    await send("完整回复", { materialId: final.materialId, quote: full });
    assert(!item().completed);
    await send("解决");
    await paste(jobs, quote);
    assert(item().completed);
    assert.equal(item().details, "保留人工修订");
    assert(list().some((a) => a.title.includes("报价") && !a.completed && !a.follow));
    const water = await create("WATER");
    const waterId = water.split("/")[1];
    process.env.SALES_ATTENTION_SCOPE = waterId;
    await paste(water, "请收集现场资料。");
    const task = readRoadmap(waterId).actions[0];
    assert(task);
    const contact = await app.request(`/api/projects/${waterId}/actions/${task.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        expectedVersion: 0,
        followUp: {
          key: "water",
          kind: "已联系",
          person: "吕师傅",
          channel: "微信",
          at,
          note: "水深、接缝点位、旧照年份",
        },
      }),
    });
    assert.equal(contact.status, 200);
    await paste(water, "吕师傅：进水口水深 11–12 米，露出旧绳，有缠绕风险。");
    const updates = readRoadmap(waterId).actions;
    assert.equal(updates.find((a) => a.id === task.id)?.follow?.note, "接缝点位、旧照年份");
    assert(updates.some((a) => a.title.includes("研发评估")));
    Date.now = now;
    console.log("SA-06 passed");
  }
  if (process.argv[2] === "SA-05") {
    const id = base.split("/")[1];
    const second = other.split("/")[1];
    process.env.SALES_ATTENTION_PROJECT = [id, second].join(",");
    const chat = `/${id}/chat/`;
    const { setVaultChatResponderForTest } = await import("../agent/agents/vault-chat.js");
    setVaultChatResponderForTest(async ({ message }) => ({
      content: message.includes("参考文件内容")
        ? "只读成功"
        : "[采用上限](javascript:alert(1)) <button>采用上限</button>",
    }));
    const answer = (await read(base, budget.id)).answer;
    assert(answer?.schemaVersion === 1);
    assert.match(answer.fallbackText, /180.*150.*30/);
    assert.deepEqual(
      answer.parts.slice(0, 4).map((p) => p.type),
      ["change", "risk", "confirmation", "evidence"],
    );
    const total = () => sqlite.prepare("select total_changes()").pluck().get();
    const before = total();
    const form = new FormData();
    form.set("message", "如何回复？");
    form.append("files", new File(["参考文件内容"], "参考.txt"));
    const ask = await app.request(`/api/projects${chat}stream`, { method: "POST", body: form });
    assert.match(await ask.text(), /只读成功/);
    assert.equal(total(), before);
    await api(base, { mode: "chat", message: "仅参考" }, 400);
    await api(
      `${chat}stream`,
      { mode: "ingest", projectIds: [id, second], message: "项目混写" },
      400,
    );
    await api(`${base}?target=${second}`, { message: "拒绝跨项目" }, 400);
    await api(`${chat}stream?compare=${second}`, { mode: "ingest", message: "拒绝混写" }, 400);
    await api(`${chat}stream?entity=person-fake`, { mode: "chat", message: "查看" }, 403);
    await api(`${chat}stream`, { message: "@张工 核对" }, 400);
    assert.equal(total(), before);
    const compare = `${chat}compare?compare=${second}`;
    assert.deepEqual(
      (await api(compare)).columns.map((c: { id: string }) => c.id),
      [id, second],
    );
    const turn = await app.request(`/api/projects${chat}stream?conversation=second`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "会话二专用" }),
    });
    assert.match(await turn.text(), /javascript/);
    const otherCount = (await api(other)).jobs.length;
    const extra = await paste(base, "新资料：清理先暂缓。");
    assert.equal(extra.projectId, id);
    const archived = await api(`${base}?conversation=second`, { message: "会话二单独归档" }, 202);
    await processArchiveJob(archived.taskId);
    assert.equal((await api(other)).jobs.length, otherCount);
    assert.equal((await api(`${base}?conversation=second`)).jobs.length, 1);
    const replay = JSON.stringify(await api(`${chat}messages?conversation=second`));
    assert.match(replay, /会话二专用/);
    assert.match(replay, /会话二单独归档/);
    assert(!replay.includes(budget.id));
    assert(!JSON.stringify(await api(`${chat}messages`)).includes("会话二"));
    await api(`${base}?conversation=second`, { message: m2 }, 400);
    process.env.SALES_ATTENTION_SCOPE = second;
    await api(`${chat}messages`, undefined, 403);
    await api(`/${id}`, undefined, 403);
    await api(compare, undefined, 403);
    process.env.SALES_ATTENTION_SCOPE = `${id},${second}`;
    if (process.argv.includes("--browser")) {
      const { serve } = await import("@hono/node-server");
      const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
      try {
        await new Promise<void>((resolve) => server.once("listening", resolve));
        const address = server.address();
        assert(address && typeof address !== "string");
        const driver = await import(
          new URL("../../../web/eval/draft-review.mjs", import.meta.url).href
        );
        await driver.run(address.port, id, budget.id);
      } finally {
        server.close();
      }
    }

    const change = (await read(base, budget.id)).businessEvents?.[0];
    assert(change);
    const input = {
      action: "accept",
      eventId: change.id,
      base: change.base,
      key: "first",
      reason: "采用上限",
    };
    await api(`${base}/${budget.id}/decide`, input);
    await api(`${base}/${budget.id}/decide`, { ...input, key: "stale" }, 409);
    console.log("SA-05 passed");
  }
  if (process.argv[2] === "SA-04") {
    const id = base.split("/")[1];
    process.env.SALES_ATTENTION_PROJECT = id;
    process.env.SALES_ATTENTION_SCOPE = id;
    const list = async () =>
      (await api(base)).jobs.map((j: unknown) =>
        ArchiveJobItemSchema.parse(j),
      ) as (typeof budget)[];
    const brief = async () => {
      const today = Date.parse("2026-12-27");
      const r = await app.request(
        `/api/daily-briefing?${new URLSearchParams({ day: "2026-12-27", today: String(today), yesterday: String(today - 86400000), scope: JSON.stringify([id, other.split("/")[1]]) })}`,
      );
      const data = await r.json();
      assert.equal(data.projectCount, 1);
      return data.items as { attention?: typeof budget.attention }[];
    };
    await api(other, undefined, 403);
    const jobs = await list();
    for (const level of ["decision", "brief", "background", "silent"])
      assert(
        jobs.some((j) => j.attention?.level === level),
        level,
      );
    const b = await read(base, budget.id);
    const a = b.attention;
    assert(a);
    const url = `${base}/${budget.id}/attention`;
    await api(url, { ...a, wakeAt: null });
    assert.equal((await read(base, budget.id)).attention?.unread, false);
    const reports = (await brief()).filter((i) => i.attention?.key === a.key);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].attention?.unread, false);
    const wakeAt = Date.now() + 3600000;
    await api(url, { ...a, wakeAt });
    assert(!(await brief()).some((i) => i.attention?.key === a.key));
    const { routeAttention } = await import("../attention.js");
    assert(routeAttention(await read(base, budget.id), wakeAt + 1)?.unread);
    const e = b.businessEvents?.find((e) => e.state === "proposed");
    assert(e);
    const cmd = { base: e.base, eventId: e.id, action: "accept", key: "one", reason: "核对预算" };
    const result = await api(`${base}/${b.id}/decide`, cmd);
    await api(url, { ...a, wakeAt }, 409);
    await api(`${base}/${b.id}/undo`, {
      ...cmd,
      action: "undo",
      base: result.job.businessEvents[0].base,
      key: "two",
    });
    assert((await read(base, b.id)).attention?.unread);
    const job = await paste(base, "清理先暂缓，查坝独立推进。");
    const todo = job.attention;
    assert.equal(todo?.level, "todo");
    const actions = (await (await app.request("/api/actions")).json()).items;
    assert.equal(
      actions.filter((i: { attention?: typeof todo }) => i.attention?.key === todo?.key).length,
      1,
    );
    await api(`${base}/${job.id}/attention`, { ...todo, wakeAt });
    const updated = await app.request(`/api/projects/${id}/actions/${todo?.actionId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ deadline: "2000-01-01" }),
    });
    assert.equal(updated.status, 200);
    const overdue = (await read(base, job.id)).attention;
    assert(overdue?.urgent && overdue.primary && overdue.unread);
    await api(`${base}/${job.id}/attention`, { ...overdue, wakeAt }, 409);
    assert((await brief()).some((i) => i.attention?.key === todo?.key));
    console.log("SA-04 passed");
  }
  if (process.argv[2] === "SA-02") {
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
    const brief = async () => {
      const day = "2026-12-27";
      const today = Date.parse(day);
      const result = await app.request(
        `/api/daily-briefing?${new URLSearchParams({ day, today: String(today), yesterday: String(today - 86400000), scope: JSON.stringify([projectId]) })}`,
      );
      assert.equal(result.status, 200);
      return (await result.json()).items as { title: string }[];
    };
    const rows = await brief();
    assert(!rows.some((r) => r.title === "进水口水深范围"));
    assert(rows.some((r) => r.title === "出水口水深范围"));
    assert(rows.some((r) => r.title.includes("缠绕")));
    const action = scope?.[0];
    assert(action);
    const update = async (completed: boolean, expectedVersion: number) =>
      app.request(`/api/projects/${projectId}/actions/${action.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetParty: "吕师傅", completed, expectedVersion }),
      });
    assert.equal((await update(true, action.actionVersion ?? 0)).status, 200);
    assert.equal((await update(true, action.actionVersion ?? 0)).status, 200);
    assert.equal((await update(false, action.actionVersion ?? 0)).status, 409);
    const memberId = latest()?.stakeholderProtocol.stakeholders.find(
      (s) => s.name === "吕师傅",
    )?.id;
    assert(memberId);
    const person = await app.request(`/api/people/${memberId}`);
    assert.equal(person.status, 200);
    assert(
      (await person.json()).relatedActions.some(
        (a: { id: string; completed: boolean }) => a.id === action.id && a.completed,
      ),
    );
    assert(!(await brief()).some((r) => r.title === action.title));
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
  if (process.argv[2] === "SA-03") {
    const jobs = await create("SA3");
    const projectId = jobs.split("/")[1];
    await paste(jobs, "吕师傅：进水口水深 11–12 米，露出旧绳，有缠绕风险。");
    await paste(jobs, m1);
    await paste(jobs, "出水口水深范围");
    const { db } = await import("../db/index.js");
    const { agentRuns, personProjectMemberships } = await import("../db/schema.js");
    const { persistVaultCards } = await import("../vault/cards.js");
    const { eq, desc } = await import("drizzle-orm");
    const { getLatestCompletedVault, getVaultTree } = await import("../vault/vault-manager.js");
    const run = db
      .select()
      .from(agentRuns)
      .where(eq(agentRuns.projectId, projectId))
      .orderBy(desc(agentRuns.createdAt))
      .get();
    const vault = run?.vaultSnapshot;
    assert(run && vault);
    const member = db
      .select()
      .from(personProjectMemberships)
      .where(eq(personProjectMemberships.projectId, projectId))
      .get();
    assert(member);
    const draft = (id: string, title: string, content: string) => ({
      id,
      title,
      content,
      memberId: member.personId,
      audienceType: "owner" as const,
      recipient: "吕师傅",
      purpose: title,
      channel: "wechat" as const,
      policyCheck: {
        passed: true,
        checkedRules: ["旧规则"],
        violationsFound: [],
        autoRevised: false,
      },
    });
    const quote = draft("d1", "报价", "原估 180 万。");
    const dam = draft("d2", "查坝", "请核对查坝方案。");
    const manual = { ...draft("d3", "清理", "人工稿：清理安排。"), editVersion: "manual" };
    vault.isolatedDrafts.drafts = [quote, dam, manual];
    db.update(agentRuns).set({ vaultSnapshot: vault }).where(eq(agentRuns.id, run.id)).run();
    persistVaultCards({ projectId, runId: run.id, vault });
    const request = async (url: string, body: unknown, status = 200) => {
      const r = await app.request(`/api${url}`, {
        method: url === "/vault/note" ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const response = await r.json();
      assert.equal(r.status, status, JSON.stringify(response).slice(0, 300));
      return response;
    };
    const input = (d: typeof quote) => ({
      projectId,
      draftId: d.id,
      recipient: d.recipient,
      audienceType: d.audienceType,
      title: d.title,
      content: d.content,
    });
    const check = "/vault/check-redlines";
    const copy = `/projects/${projectId}/drafts/d2/prepare-copy`;
    const pair = [dam, quote].map((d, i) => ({
      id: d.id,
      title: `发清单${i}`,
      owner: "林可",
      targetParty: "吕师傅",
      side: "我方" as const,
      confirmed: true,
      deadline: "待确认",
      category: "owner_delivery" as const,
      urgency: "normal" as const,
      details: "两项独立",
      completed: false,
      evidence: [],
    }));
    vault.actionRoadmap.actions.push(...pair);
    persistVaultCards({ projectId, runId: run.id, vault });
    const bind = async (i: number, draftId: string, expectedVersion: number, status = 200) => {
      const r = await app.request(`/api/projects/${projectId}/actions/${pair[i].id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedVersion,
          followUp: { key: draftId, kind: "关联草稿", note: "核对关联", draftId },
        }),
      });
      assert.equal(r.status, status);
    };
    await bind(0, dam.id, 0);
    await bind(1, dam.id, 0, 409);
    await bind(1, quote.id, 0);
    const { todayBoard } = await import("../today.js");
    const bound = () => todayBoard(new Set([projectId])).items.filter((r) => r.action.binding);
    assert.deepEqual(
      bound()
        .map((r) => r.draft?.id)
        .sort(),
      ["d1", "d2"],
    );
    const before = await request(check, input(quote));
    assert(before.credential);
    const verified = await request(check, input(dam));
    assert(verified.credential);
    const body = { ...input(dam), credential: verified.credential };
    const proposal = await paste(jobs, m2);
    assert.equal((await request(check, { ...input(quote), recheck: true })).passed, false);
    const event = proposal.businessEvents?.[0];
    assert(event);
    await api(`${jobs}/${proposal.id}/decide`, {
      eventId: event.id,
      base: event.base,
      key: "reject",
      action: "reject",
      reason: "保留原估",
    });
    assert.equal((await request(check, input(quote))).passed, false);
    assert.equal((await request(check, { ...input(quote), recheck: true })).passed, true);
    await request(
      copy.replace("d2/", "d1/"),
      { ...input(quote), credential: before.credential, recheck: true },
      422,
    );
    assert.deepEqual(await request(copy, body), { content: dam.content });
    assert(bound().every((r) => !r.action.completed && !r.action.follow));
    await request(copy, { ...body, content: "另一个版本" }, 422);
    await request(copy, { ...body, recipient: "王工" }, 422);
    await request(copy, { ...body, projectId: "other" }, 409);
    await request(copy, { ...body, credential: "1.expired" }, 422);
    assert.equal((await request(check, { ...input(dam), content: "保证清干净" })).passed, false);
    const { vaultNotes } = await import("../db/schema.js");
    const { reviseBlock } = await import("../vault/publish-service.js");
    const progress = db
      .select()
      .from(vaultNotes)
      .where(eq(vaultNotes.projectId, projectId))
      .all()
      .find((n) => n.moduleKey === "progress");
    assert(progress);
    const flat = `${progress.content}\n**沟通草稿（按对象分开）**\n**查坝**（发给：吕师傅｜✅ 红线检查通过）\n目的：查坝\n\n\`\`\`text\n请核对查坝方案。\n\`\`\`\n\n**历史记录**\n`;
    reviseBlock(progress, flat, "模拟新版进展笔记");
    await request(
      "/vault/note",
      {
        projectId,
        path: progress.path,
        operation: "replace_text",
        oldText: dam.content,
        newText: "保证清干净",
      },
      422,
    );
    const change = "请再次核对查坝方案。";
    const reviewed = await request(check, { ...input(dam), content: change });
    const save = (credential: string, status: number) =>
      request(
        "/vault/note",
        {
          projectId,
          path: getVaultTree(projectId).find((n) => n.moduleKey === "progress")?.path,
          structuredPatch: {
            updateDraft: { draftIdOrRecipient: dam.id, newContent: change, credential },
          },
        },
        status,
      );
    await save(verified.credential, 422);
    await save(reviewed.credential, 200);
    assert.equal(
      db.select().from(vaultNotes).where(eq(vaultNotes.path, progress.path)).get()?.content,
      flat.replace(dam.content, change),
    );
    await request(copy, body, 422);
    await paste(jobs, "清理先暂缓，查坝独立推进。");
    const current = getLatestCompletedVault(projectId)?.isolatedDrafts.drafts;
    assert.equal(current?.[2].content, manual.content);
    assert.match(current?.[2].invalidReason ?? "", /清理/);
    assert.equal(current?.[1].content, change);
    assert.equal(current?.[1].invalidReason, undefined);
    const next = { ...input(dam), content: change, recheck: true };
    const allowed = await request(check, next);
    assert(allowed.credential);
    db.delete(personProjectMemberships).where(eq(personProjectMemberships.id, member.id)).run();
    await request(copy, { ...next, credential: allowed.credential }, 422);
    assert(bound().every((r) => !r.draft));
    db.insert(personProjectMemberships).values(member).run();
    if (process.argv.includes("--browser")) {
      const { serve } = await import("@hono/node-server");
      const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
      try {
        await new Promise<void>((resolve) => server.once("listening", resolve));
        const address = server.address();
        assert(address && typeof address !== "string");
        const driver = await import(
          new URL("../../../web/eval/draft-review.mjs", import.meta.url).href
        );
        await driver.run(address.port);
      } finally {
        server.close();
      }
    }
    console.log("SA-03 passed");
  }
} finally {
  sqlite.close();
  fs.rmSync(root, { recursive: true, force: true });
}

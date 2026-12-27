import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { DecisionChain } from "../src/vault/decision-chain.js";

test("项目决策链", async (t) => {
  const dir = mkdtempSync(path.resolve(".decision-test-"));
  process.env.DATABASE_URL = path.join(dir, "test.db");
  process.env.VAULT_DIR = path.join(dir, "vault");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { sqlite, ensureTables } = await import("../src/db/index.js");
  t.after(() => sqlite.close());
  ensureTables();
  const { app } = await import("../src/app.js");
  const read = async (id = "a") =>
    (await (await app.request(`/api/projects/${id}/decision-chain`)).json()) as DecisionChain;
  const write = (version: string, person = "1", value = "不成立") =>
    app.request("/api/projects/a/decision-chain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        version,
        person,
        other: null,
        kind: "预算",
        value,
        reason: "现场复核",
      }),
    });
  for (const id of ["a", "b"])
    sqlite
      .prepare(
        "INSERT INTO projects (id,code,name,scene_tag,owner_org,channel_org,sales_rep,company_background,current_stage,estimated_amount,updated_at) VALUES (?,?,?,'','','','','','','',1)",
      )
      .run(id, id, id);
  for (const [id, name, project] of [
    ["1", "甲工", "a"],
    ["2", "乙工", "a"],
    ["3", "陈工", "a"],
    ["4", "陈工", "a"],
    ["5", "甲工", "b"],
  ]) {
    sqlite
      .prepare(
        "INSERT INTO people_profiles (id,slug,name,aliases,org,role_type,stance,core_concerns,redlines,must_not_mention,linked_projects,note_path,has_unread_update,has_redline_alert,unread_summary,updated_at) VALUES (?,?,?,'[]',?,'internal','','[]','[]','[]','[]','',0,0,NULL,1)",
      )
      .run(id, id, name, id);
    sqlite
      .prepare(
        "INSERT INTO person_project_memberships (id,person_id,project_id,role_type,relation_label,revision_id,evidence_json,updated_at) VALUES (?,?,?,'internal',?,'r','[]',1)",
      )
      .run(id, id, project, id === "2" ? "技术负责人" : "成员");
  }
  function add(id: string, quote: string, project = "a") {
    sqlite
      .prepare(
        "INSERT INTO source_materials (id,project_id,type,title,source_author,recorded_at,content,updated_at) VALUES (?,?,'text',?,'','',?,1)",
      )
      .run(id, project, id, quote);
    const anchor = {
      materialId: id,
      materialTitle: id,
      matched: true,
      startOffset: 0,
      endOffset: quote.length,
      quote,
      lineStart: 1,
    };
    sqlite
      .prepare(
        "INSERT INTO structured_facts (id,project_id,revision_id,category,subject,predicate,value,status,title,statement,severity,related_people,evidence_json,created_at) VALUES (?,'a','r','confirmed_fact','','','','verified','','','normal','[]',?,1)",
      )
      .run(id, JSON.stringify([anchor]));
  }
  await t.test("同名不猜人，缺证不补原话，跨项目引用与修订被拦截", async () => {
    add("foreign", "甲工负责决策", "b");
    add("same", "陈工负责预算");
    add("bad", "甲工负责技术");
    sqlite.exec("UPDATE source_materials SET content='变更' WHERE id='bad'");
    const chain = await read();
    assert.equal(chain.invalid, 2);
    assert.deepEqual(
      chain.items.map((i) => i.kind),
      ["技术"],
    );
    assert.equal(chain.items[0].basis[0].anchor, undefined);
    assert.equal((await write(chain.version, "5")).status, 400);
    assert.deepEqual((await read("b")).items, []);
  });
  await t.test("多角色、审批汇报方向、协作对称、相反方向冲突", async () => {
    add(
      "roles",
      "甲工负责预算和采购。甲工向乙工汇报。乙工审批甲工的申请。乙工与甲工协作。乙工向甲工汇报。",
    );
    const { items } = await read();
    assert.deepEqual(
      items.filter((i) => i.person === "1" && !i.other).map((i) => i.kind),
      ["预算", "采购"],
    );
    assert.equal(items.filter((i) => i.status === "方向冲突").length, 2);
    assert.equal(items.find((i) => i.kind === "审批")?.other, "2");
    assert.equal(items.find((i) => i.kind === "协作")?.person, "1");
  });
  await t.test("手工纠正汇报方向后保留另一方向", async () => {
    const chain = await read();
    const submit = (other: string) =>
      app.request("/api/projects/a/decision-chain", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          version: chain.version,
          person: "1",
          other,
          kind: "汇报",
          value: "不成立",
          reason: "主管核对",
        }),
      });
    assert.equal((await submit("5")).status, 400);
    assert.equal((await submit("1")).status, 400);
    assert.equal((await submit("2")).status, 200);
    const links = (await read()).items.filter((i) => i.kind === "汇报");
    assert.equal(links.find((i) => i.person === "1")?.value, "不成立");
    assert.equal(links.find((i) => i.person === "2")?.status, "规则推断");
  });
  await t.test("人工裁决持久化、拒绝旧版本、归档变化提醒、可恢复推断", async () => {
    add("negative", "甲工不负责预算");
    const budget = (chain: DecisionChain) => chain.items.find((i) => i.kind === "预算");
    const first = await read();
    assert.equal(budget(first)?.status, "证据冲突");
    assert.equal((await write(first.version)).status, 200);
    assert.equal((await write(first.version)).status, 409);
    ensureTables();
    assert.equal(budget(await read())?.status, "人工确认");
    add("new", "甲工主管预算");
    const next = await read();
    assert.equal(budget(next)?.status, "依据已变");
    assert.equal(budget(next)?.value, "不成立");
    assert.equal((await write(next.version, "1", "恢复推断")).status, 200);
    assert.equal(budget(await read())?.history.length, 2);
    assert.equal(budget(await read())?.status, "证据冲突");
    assert.deepEqual((await read("b")).items, []);
  });
  await t.test(
    "说话人第一人称自述识别预算角色，并处理否定、歧义、同名、隔离与人工修订",
    async () => {
      for (const [id, name, project] of [
        ["10", "顾之澜", "a"],
        ["11", "周明", "a"],
        ["12", "顾之澜", "b"],
      ]) {
        sqlite
          .prepare(
            "INSERT INTO people_profiles (id,slug,name,aliases,org,role_type,stance,core_concerns,redlines,must_not_mention,linked_projects,note_path,has_unread_update,has_redline_alert,unread_summary,updated_at) VALUES (?,?,?,'[]',?,'owner_ops','','[]','[]','[]','[]','',0,0,NULL,1)",
          )
          .run(id, `p-${id}`, name, id);
        sqlite
          .prepare(
            "INSERT INTO person_project_memberships (id,person_id,project_id,role_type,relation_label,revision_id,evidence_json,updated_at) VALUES (?,?,?,'owner_ops','现场联系人','r','[]',1)",
          )
          .run(`m-${id}`, id, project);
      }
      function addSpeakerLine(
        id: string,
        content: string,
        quote: string,
        speaker: string,
        project = "a",
      ) {
        sqlite
          .prepare(
            "INSERT INTO source_materials (id,project_id,type,title,source_author,recorded_at,content,updated_at) VALUES (?,?,'chat_log',?,'','',?,1)",
          )
          .run(id, project, id, content);
        const startOffset = content.indexOf(quote);
        assert.ok(startOffset >= 0);
        const anchor = {
          materialId: id,
          materialTitle: id,
          matched: true,
          speaker,
          startOffset,
          endOffset: startOffset + quote.length,
          quote,
          lineStart: 1,
        };
        sqlite
          .prepare(
            "INSERT INTO structured_facts (id,project_id,revision_id,category,subject,predicate,value,status,title,statement,severity,related_people,evidence_json,created_at) VALUES (?,?,'r','confirmed_fact','','','','verified','','','high','[]',?,1)",
          )
          .run(id, project, JSON.stringify([anchor]));
      }

      addSpeakerLine(
        "self-gu-1",
        "2026-12-27 09:12 顾之澜：我是云汀泵站的项目负责人，预算由我审批，原估预算 180 万元，还未批复。",
        "我是云汀泵站的项目负责人，预算由我审批",
        "顾之澜",
        "a",
      );
      addSpeakerLine(
        "self-ambig-1",
        "2026-12-27 09:20 周明：预算可能由我审批，另外预算由我领导审批，我们财务负责预算，转述：预算由我审批。",
        "预算可能由我审批，另外预算由我领导审批，我们财务负责预算，转述：预算由我审批。",
        "周明",
        "a",
      );
      addSpeakerLine(
        "self-same-name",
        "2026-12-27 09:22 陈工：预算由我审批。",
        "预算由我审批。",
        "陈工",
        "a",
      );
      addSpeakerLine(
        "self-cross-proj",
        "2026-12-27 09:25 顾之澜：预算由我审批。",
        "预算由我审批。",
        "顾之澜",
        "b",
      );

      const chainA = await read("a");
      const guBudget = chainA.items.find((i) => i.person === "10" && i.kind === "预算");
      assert.ok(guBudget);
      assert.equal(guBudget.value, "成立");
      assert.equal(guBudget.status, "规则推断");
      assert.equal(guBudget.basis.length, 1);
      assert.equal(guBudget.basis[0].anchor?.materialId, "self-gu-1");
      assert.equal(guBudget.basis[0].anchor?.quote, "我是云汀泵站的项目负责人，预算由我审批");

      assert.equal(
        chainA.items.find((i) => i.person === "11" && i.kind === "预算"),
        undefined,
      );
      assert.equal(
        chainA.items.find((i) => (i.person === "3" || i.person === "4") && i.kind === "预算"),
        undefined,
      );

      const chainB = await read("b");
      const guBudgetB = chainB.items.find((i) => i.person === "12" && i.kind === "预算");
      assert.ok(guBudgetB);
      assert.equal(guBudgetB.basis[0].anchor?.materialId, "self-cross-proj");
      assert.equal(
        chainA.items.some((i) => i.basis.some((b) => b.anchor?.materialId === "self-cross-proj")),
        false,
      );

      assert.equal((await write(chainA.version, "10", "不成立")).status, 200);
      const afterManual = await read("a");
      const guManual = afterManual.items.find((i) => i.person === "10" && i.kind === "预算");
      assert.equal(guManual?.status, "人工确认");
      assert.equal(guManual?.value, "不成立");

      addSpeakerLine(
        "self-gu-neg",
        "2026-12-27 10:00 顾之澜：最新调整，预算不由我审批。",
        "预算不由我审批。",
        "顾之澜",
        "a",
      );
      const afterNeg = await read("a");
      const guAfterNeg = afterNeg.items.find((i) => i.person === "10" && i.kind === "预算");
      assert.equal(guAfterNeg?.status, "依据已变");
      assert.equal(guAfterNeg?.value, "不成立");

      assert.equal((await write(afterNeg.version, "10", "恢复推断")).status, 200);
      const afterRestore = await read("a");
      const guRestored = afterRestore.items.find((i) => i.person === "10" && i.kind === "预算");
      assert.equal(guRestored?.status, "证据冲突");
      assert.equal(guRestored?.value, "未知");
    },
  );
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionRoadmapPayloadSchema } from "@cangting/shared";

test("本地昨日边界、项目隔离、行动去重、证据复核和事实替代", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "briefing-"));
  process.env.DATABASE_URL = join(dir, "test.db");
  process.env.VAULT_DIR = join(dir, "vault");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { app } = await import("../src/app.js");
  const { sqlite } = await import("../src/db/index.js");
  t.after(() => sqlite.close());
  const today = Date.parse("2026-03-09T00:00:00-04:00");
  const yesterday = Date.parse("2026-03-08T00:00:00-05:00");
  const request = (scope: string[], start = yesterday) =>
    app.request(
      `/api/daily-briefing?${new URLSearchParams({
        today: String(today),
        yesterday: String(start),
        day: "2026-03-09",
        scope: JSON.stringify(scope),
      })}`,
    );
  assert.equal((await request([], today)).status, 400);
  assert.deepEqual((await (await request([])).json()).items, []);
  for (const id of ["a", "b"]) {
    sqlite
      .prepare("INSERT INTO projects VALUES (?, ?, ?, '', '', NULL, '', '', '', '', 0)")
      .run(id, id, id);
    const action = {
      title: "跟进",
      deadline: "2026-03-08",
      urgency: "normal",
      evidence: [{ materialId: "mat", quote: "补充数据" }],
    };
    sqlite
      .prepare(
        "INSERT INTO knowledge_cards VALUES (?,?, 'run','action_roadmap','',?,'added',NULL,0)",
      )
      .run(
        id,
        id,
        JSON.stringify({
          actions: [
            action,
            action,
            { ...action, title: "完成", completed: true },
            { ...action, title: "噪声", category: "cross_project" },
          ],
        }),
      );
  }
  sqlite.exec(
    "INSERT INTO source_materials VALUES ('mat','a','chat','来源','','','请补充数据',0,0,0)",
  );
  for (const time of [yesterday - 1, yesterday, today]) {
    sqlite
      .prepare(
        "INSERT INTO vault_revisions (id,note_path,project_id,source,summary,before_excerpt,after_excerpt,created_at) VALUES (?,?,'a','agent_ingest','版本','旧','新',?)",
      )
      .run(String(time), `${time}.md`, time);
  }
  for (const id of ["新", "旧"]) {
    sqlite
      .prepare(
        "INSERT INTO structured_facts VALUES (?, 'a','rev','conflict_ruling','','','','disputed',?,'口径争议','normal','[]','[]','[]','23:30',NULL,NULL,?,0)",
      )
      .run(id, id, id === "旧" ? "新" : null);
  }
  sqlite
    .prepare(
      "INSERT INTO structured_facts VALUES ('miss-ignored', 'a','rev','missing_param','','','','verified','忽略缺参','水深','high','[]','[]','[]','23:30',NULL,NULL,NULL,0)",
    )
    .run();
  const report = await (await request(["a"])).json();
  assert.deepEqual(
    report.items.map((i: { title: string }) => i.title),
    ["跟进", "新", String(yesterday)],
  );
  assert.equal(report.items[0].citation.startOffset, 1);
  assert.match(report.items[0].reason, /逾期/);
  const both = await (await request(["a", "b"])).json();
  assert.equal(both.items.length, 4);
  assert.equal(both.items[1].citation, undefined);

  await t.test("新待办与旧卡共存，中文和斜线日期按本地日排序，同名不同承诺不丢失", async (sub) => {
    const todo = {
      id: "fact-review",
      title: "核对清单",
      owner: "林工",
      targetParty: "周工",
      side: "我方",
      confirmed: false,
      manual: false,
      sourceKey: "review",
      deadline: "2026年3月9日下午3点前",
      urgency: "normal",
      category: "owner_delivery",
      details: "核对现场参数",
      completed: false,
      evidence: [{ materialId: "mat", materialTitle: "来源", quote: "补充数据" }],
    };
    const old = JSON.parse(
      (
        sqlite.prepare("SELECT payload FROM knowledge_cards WHERE id='a'").get() as {
          payload: string;
        }
      ).payload,
    );
    const newer = ActionRoadmapPayloadSchema.parse({
      actions: [
        todo,
        {
          ...todo,
          id: "fact-client",
          sourceKey: "client",
          side: "客户",
          owner: "周工",
          targetParty: "林工",
          deadline: "2026/3/7",
          confirmed: true,
        },
        { ...todo, id: "fact-later", sourceKey: "later", title: "复核日期", deadline: "周五前" },
        {
          ...todo,
          id: "fact-noise",
          sourceKey: "noise",
          title: "其他项目",
          category: "cross_project",
        },
      ],
    });
    const save = () =>
      sqlite
        .prepare("UPDATE knowledge_cards SET payload=? WHERE id='a'")
        .run(JSON.stringify({ actions: [...old.actions, ...newer.actions] }));
    save();
    sqlite.exec(
      "INSERT INTO structured_facts VALUES ('fact-review','a','rev','confirmed_action','','','','verified','原始标题','历史说明','critical','[]','[]','[]',NULL,NULL,NULL,NULL,0)",
    );
    const get = async () =>
      (await (await request(["a"])).json()).items as {
        title: string;
        detail: string;
        reason: string;
        actionId?: string;
        citation?: { startOffset: number };
      }[];
    const rows = await get();
    assert.deepEqual(
      rows.slice(0, 3).map((r) => r.title),
      ["核对清单", "跟进", "核对清单"],
    );
    assert.match(rows[0].reason, /逾期.*已确认/);
    assert.match(rows[0].detail, /客户.*周工 → 林工/);
    assert.match(rows[2].reason, /今日到期.*待确认/);
    assert.equal(rows[2].citation?.startOffset, 1);
    assert.equal(rows.find((r) => r.actionId === "fact-later")?.reason, "跟进 · 周五前 · 待确认");
    assert.ok(!rows.some((r) => ["原始标题", "其他项目"].includes(r.title)));
    assert.equal(rows[1].reason, "逾期 · 2026-03-08");
    assert.equal((await (await request(["b"])).json()).items.length, 1);

    await sub.test("人工修订、完成和重开均以待办为准，不复活旧事实", async () => {
      const item = newer.actions[0];
      Object.assign(item, {
        manual: true,
        confirmed: true,
        title: "核对附件",
        deadline: "2026年3月10日",
      });
      save();
      const edited = await get();
      const changed = edited.find((r) => r.actionId === item.id);
      assert.equal(changed?.title, "核对附件");
      assert.match(changed?.detail ?? "", /人工修订/);
      assert.equal(changed?.reason, "跟进 · 2026年3月10日 · 已确认");
      assert.ok(!edited.some((r) => r.title === "原始标题"));
      item.completed = true;
      save();
      assert.ok(!(await get()).some((r) => ["原始标题", "核对附件"].includes(r.title)));
      item.completed = false;
      save();
      assert.equal((await get()).filter((r) => r.actionId === item.id).length, 1);
    });
  });
});

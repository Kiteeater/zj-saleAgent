import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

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
        "INSERT INTO structured_facts VALUES (?, 'a','rev','missing_param','','','','verified',?,'水深','normal','[]','[]','[]','23:30',NULL,NULL,?,0)",
      )
      .run(id, id, id === "旧" ? "新" : null);
  }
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
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("砚湖演示档案可核验沟通原话并读取决策链，重复初始化保留成员修订", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "seed-members-"));
  process.env.DATABASE_URL = join(dir, "test.db");
  process.env.VAULT_DIR = join(dir, "vault");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { app } = await import("../src/app.js");
  const { sqlite } = await import("../src/db/index.js");
  t.after(() => sqlite.close());
  const { seedSceneC } = await import("../src/db/seed.js");
  seedSceneC();
  const prep = await app.request(
    "/api/people/person-qiu-zhuren/contact-prep?projectId=scene-c-yanhu",
  );
  assert.equal(prep.status, 200);
  assert.match(await prep.text(), /邱主任：/);
  sqlite
    .prepare(
      "UPDATE person_project_memberships SET relation_label = '采购负责人' WHERE person_id = 'person-qiu-zhuren'",
    )
    .run();
  seedSceneC();
  const chain = await app.request("/api/projects/scene-c-yanhu/decision-chain");
  assert.equal(chain.status, 200);
  assert.match(await chain.text(), /采购负责人/);
});

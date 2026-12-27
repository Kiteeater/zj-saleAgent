import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

test("材料只能在所属项目内修改和删除", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "project-materials-"));
  process.env.DATABASE_URL = path.join(dir, "test.db");
  process.env.VAULT_DIR = path.join(dir, "vault");
  process.env.ARCHIVE_WORKER_AUTOSTART = "0";
  const { app } = await import("../src/app.js");
  const { sqlite } = await import("../src/db/index.js");
  t.after(() => {
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const request = async (method: string, route: string, status: number, body?: object) => {
    const response = await app.request(`/api/projects${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, status, `${method} ${route}`);
    return response.json();
  };
  const createProject = async (name: string) => {
    const data = await request("POST", "", 201, { name });
    return data.project.id as string;
  };
  const a = await createProject("项目甲");
  const b = await createProject("项目乙");
  const { material } = await request("POST", `/${a}/materials`, 201, {
    type: "field_note",
    title: "走访记录",
    sourceAuthor: "销售",
    content: "周一回访",
  });
  const own = `/${a}/materials/${material.id}`;
  const other = `/${b}/materials/${material.id}`;
  await request("PUT", other, 404, { content: "不应写入" });
  await request("DELETE", other, 404);
  const detail = await request("GET", `/${a}`, 200);
  assert.equal(detail.materials[0].content, "周一回访");
  const updated = await request("PUT", own, 200, { content: "周二回访" });
  assert.equal(updated.material.content, "周二回访");
  assert.equal(updated.material.title, material.title);
  assert.deepEqual(await request("DELETE", own, 200), { ok: true, deletedId: material.id });
  await request("DELETE", own, 404);
});

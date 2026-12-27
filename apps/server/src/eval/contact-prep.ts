import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import type { ContactPrep } from "../vault/contact-prep.js";

const dir = mkdtempSync(path.resolve(".contact-prep-"));
process.env.DATABASE_URL = path.join(dir, "test.db");
process.env.VAULT_DIR = path.join(dir, "vault");
try {
  const { app } = await import("../app.js");
  const { db, sqlite } = await import("../db/index.js");
  const {
    projects,
    peopleProfiles,
    personProjectMemberships,
    sourceMaterials,
    structuredFacts,
    vaultPublishRevisions,
  } = await import("../db/schema.js");
  const link = (projectId: string) => ({
    projectId,
    projectCode: projectId,
    projectName: projectId,
    relationLabel: "成员",
    isCrossProject: false,
  });
  for (const id of ["a", "b", "empty"]) {
    db.insert(projects)
      .values({
        id,
        code: id,
        name: id,
        sceneTag: "",
        ownerOrg: "",
        salesRep: "",
        companyBackground: "",
        currentStage: "",
        estimatedAmount: "",
        updatedAt: 1,
      })
      .run();
  }
  function source(
    id: string,
    projectId: string,
    content: string,
    recordedAt: string,
    updatedAt: number,
  ) {
    db.insert(sourceMaterials)
      .values({
        id,
        projectId,
        content,
        recordedAt,
        updatedAt,
        title: id,
        sourceAuthor: "",
        type: "wechat_chat",
      })
      .run();
    return {
      materialId: id,
      materialTitle: "旧标题",
      quote: content,
      matched: true,
      startOffset: 0,
      endOffset: content.length,
      lineStart: 1,
    };
  }
  const early = source("early", "a", "小陈：明天反馈", "2026-1-2", 90);
  const late = source("late", "a", "小陈：请先核实范围", "2026-10-2", 1);
  const other = source("other", "a", "陈工：同名记录", "2026-12-2", 4);
  const foreign = source("foreign", "b", "小陈：另一项目", "2026-11-2", 3);
  const later = {
    ...source("later", "a", "15:40 小陈：需要复核", "2026-10-2", 1),
    timestamp: "15:40",
  };
  const morning = {
    ...source("morning", "a", "09:10 小陈：收到", "2026-10-2", 9),
    timestamp: "09:10",
  };
  const invalid = { ...late, startOffset: 1 };
  for (const id of ["one", "two"]) {
    const links = id === "one" ? ["a", "b", "empty"] : ["a"];
    db.insert(peopleProfiles)
      .values({
        id,
        slug: id,
        name: "陈工",
        aliases: id === "one" ? ["小陈"] : [],
        org: id,
        roleType: "owner_ops",
        stance: "",
        coreConcerns: [],
        redlines: [],
        mustNotMention: [],
        linkedProjects: links.map(link),
        notePath: id,
        updatedAt: 1,
      })
      .run();
    for (const projectId of links) {
      db.insert(personProjectMemberships)
        .values({
          id: id + projectId,
          personId: id,
          projectId,
          roleType: "owner_ops",
          relationLabel: "成员",
          revisionId: "r",
          updatedAt: 1,
          evidenceJson:
            id === "two"
              ? [other]
              : projectId === "a"
                ? [early, early, invalid, foreign, morning, later]
                : projectId === "b"
                  ? [foreign]
                  : [],
        })
        .run();
    }
  }
  for (const status of ["committed", "aborted"] as const) {
    db.insert(vaultPublishRevisions)
      .values({
        id: status,
        projectId: "a",
        status,
        stageDir: "",
        releaseDir: "",
        manifestJson: [],
        createdAt: 1,
        candidatePayloadJson: {
          projectId: "a",
          people: [{ id: "one", anchors: [status === "committed" ? late : other] }],
        },
      })
      .run();
  }
  for (const id of ["old", "ambiguous", "broken", "risk", "action"]) {
    db.insert(structuredFacts)
      .values({
        id,
        projectId: "a",
        revisionId: "r",
        category: id === "risk" ? "redline_rule" : "confirmed_action",
        subject: "",
        predicate: "",
        value: "",
        status: id === "risk" ? "inferred" : "verified",
        title: id,
        statement: id,
        severity: "normal",
        relatedPeople: [id === "ambiguous" ? "陈工" : "小陈"],
        evidenceJson: [id === "broken" ? invalid : id === "ambiguous" ? other : early],
        supersededByFactId: id === "old" ? "action" : null,
        createdAt: 1,
      })
      .run();
  }
  const changes = () => sqlite.prepare("SELECT total_changes() AS count").get();
  const before = changes();
  const request = (id: string, project: string) =>
    app.request(`/api/people/${id}/contact-prep?projectId=${project}`);
  async function read(project: string) {
    const res = await request("one", project);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    return (await res.json()) as ContactPrep;
  }
  const a = await read("a");
  assert.deepEqual(
    a.history.map((s) => s.anchor.materialId),
    ["later", "morning", "late", "early"],
  );
  assert.equal(a.history[0].direct, true);
  assert.equal(a.history[0].anchor.materialTitle, "later");
  assert.deepEqual(a.issues.map((i) => i.id).sort(), ["action", "risk"]);
  assert.equal(a.issues.find((i) => i.risk)?.status, "inferred");
  assert.deepEqual(
    (await read("b")).history.map((s) => s.anchor.quote),
    [foreign.quote],
  );
  assert.deepEqual((await read("empty")).history, []);
  assert.equal((await request("two", "b")).status, 404);
  assert.equal((await request("陈工", "a")).status, 404);
  assert.equal((await request("one", "")).status, 400);
  assert.deepEqual(changes(), before);
  sqlite.close();
  console.log("联系准备接口通过：原话、时序、已提交历史、替代、同名、跨项目、空态、只读");
} finally {
  rmSync(dir, { recursive: true, force: true });
}

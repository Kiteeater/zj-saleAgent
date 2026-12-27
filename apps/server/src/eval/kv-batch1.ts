import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ArchiveExtractionOutput } from "@cangting/shared";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cangting-kv-batch1-"));
const dbFile = path.resolve(tmpRoot, "vault.db");
const vaultDir = path.resolve(tmpRoot, "vault");

process.env.DATABASE_URL = dbFile;
process.env.VAULT_DIR = vaultDir;
process.env.ARCHIVE_WORKER_AUTOSTART = "0";
process.env.ENABLE_DEMO_SEED = "";
process.env.LLM_API_KEY = "";
process.env.DEEPSEEK_API_KEY = "";

function assertNoDemoLeak(payload: unknown, label: string): void {
  const serialized = JSON.stringify(payload);
  for (const forbidden of ["砚湖", "CT-26114", "邱主任", "吕师傅", "贺旭", "望桐桥"]) {
    assert.equal(
      serialized.includes(forbidden),
      false,
      `${label} 不应包含演示数据关键词「${forbidden}」`,
    );
  }
}

async function main() {
  const { db, ensureTables } = await import("../db/index.js");
  const {
    archiveJobEvents,
    archiveJobs,
    peopleProfiles,
    projects,
    rawMaterials,
    structuredFacts,
    vaultNotes,
    vaultPublishRevisions,
  } = await import("../db/schema.js");
  const { eq } = await import("drizzle-orm");
  const { app } = await import("../app.js");
  const { setArchiveExtractorForTest } = await import("../agent/agents/archive-extractor.js");
  const { processArchiveJob, listArchiveJobEvents } = await import("../vault/archive-jobs.js");
  const {
    SimulatedPublishCrashError,
    cleanupOrphanRawFiles,
    getProjectCurrentRevisionId,
    publishArchiveCandidate,
    recoverPendingPublications,
    restoreFrozenRevision,
    validateAndBuildPublishCandidate,
  } = await import("../vault/publish-service.js");

  ensureTables();

  const reqJson = async (urlPath: string, init?: RequestInit) => {
    const res = await app.request(`http://localhost${urlPath}`, init);
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, json, text };
  };

  let passed = 0;
  const check = (name: string, fn: () => void | Promise<void>) =>
    Promise.resolve()
      .then(fn)
      .then(() => {
        passed += 1;
        console.log(`[PASS] ${name}`);
      });

  try {
    await check("KV-01 冷启动空库：0 项目、0 人物、禁重置演示", async () => {
      const pRes = await reqJson("/api/projects");
      assert.equal(pRes.status, 200);
      assert.deepEqual((pRes.json as { projects: unknown[] }).projects, []);

      const gRes = await reqJson("/api/people/graph");
      assert.equal(gRes.status, 200);
      const g = gRes.json as { people: unknown[]; stats: { totalPeople: number } };
      assert.equal(g.people.length, 0);
      assert.equal(g.stats.totalPeople, 0);
      assertNoDemoLeak(gRes.json, "冷启动人物图谱");

      const resetRes = await reqJson("/api/projects/scene-c-yanhu/reset", { method: "POST" });
      assert.equal(resetRes.status, 403);
    });

    let proj1Id = "";
    let proj2Id = "";

    await check("KV-01 创建两个独立空白项目且无演示残留", async () => {
      const r1 = await reqJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "青岚泵站", code: "QL-01", ownerOrg: "青岚泵站管理处" }),
      });
      assert.equal(r1.status, 201);
      proj1Id = (r1.json as { project: { id: string } }).project.id;
      assert.ok(proj1Id);

      const r2 = await reqJson("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "松江闸站", code: "SJ-02", ownerOrg: "松江水利站" }),
      });
      assert.equal(r2.status, 201);
      proj2Id = (r2.json as { project: { id: string } }).project.id;
      assert.ok(proj2Id);
      assert.notEqual(proj1Id, proj2Id);

      const ov1 = await reqJson(`/api/projects/${proj1Id}/vault-overview`);
      assert.equal(ov1.status, 200);
      const ov1Data = ov1.json as {
        notes: unknown[];
        people: unknown[];
        materials: unknown[];
        deterministicFacts: unknown[];
      };
      assert.equal(ov1Data.notes.length, 0);
      assert.equal(ov1Data.people.length, 0);
      assert.equal(ov1Data.materials.length, 0);
      assert.equal(ov1Data.deterministicFacts.length, 0);
      assertNoDemoLeak(ov1Data, "空白项目1概览");
    });

    const goldenInput1 = "青岚泵站 QL-01，现场负责人陈工 09:15 说：进水口实测水深 12 米。";
    let task1Id = "";
    let material1Id = "";

    await check("KV-02 后台任务提交、只读原件落盘、幂等键与内容哈希去重、事件续读", async () => {
      const sub1 = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-ql-01",
        },
        body: JSON.stringify({ message: goldenInput1 }),
      });
      assert.equal(sub1.status, 202);
      const d1 = sub1.json as {
        taskId: string;
        materialId: string;
        deduplicated: boolean;
        job: { status: string };
      };
      assert.equal(d1.deduplicated, false);
      assert.equal(d1.job.status, "queued");
      task1Id = d1.taskId;
      material1Id = d1.materialId;

      const rawRow = db
        .select()
        .from(rawMaterials)
        .where(eq(rawMaterials.materialId, material1Id))
        .get();
      assert.ok(rawRow);
      const fullRawPath = path.resolve(vaultDir, rawRow.rawPath);
      assert.equal(fs.existsSync(fullRawPath), true);
      const stat = fs.statSync(fullRawPath);
      assert.equal(stat.mode & 0o222, 0, "只读原件文件应去除写权限位");

      const putRes = await reqJson(`/api/projects/${proj1Id}/materials/${material1Id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "试图篡改" }),
      });
      assert.equal(putRes.status, 403);

      const delRes = await reqJson(`/api/projects/${proj1Id}/materials/${material1Id}`, {
        method: "DELETE",
      });
      assert.equal(delRes.status, 403);

      const subSameKey = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-ql-01",
        },
        body: JSON.stringify({ message: goldenInput1 }),
      });
      assert.equal(subSameKey.status, 202);
      const d2 = subSameKey.json as { taskId: string; materialId: string; deduplicated: boolean };
      assert.equal(d2.deduplicated, true);
      assert.equal(d2.taskId, task1Id);
      assert.equal(d2.materialId, material1Id);

      const subSameHash = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-ql-02-diff-key",
        },
        body: JSON.stringify({ message: goldenInput1 }),
      });
      assert.equal(subSameHash.status, 202);
      const d3 = subSameHash.json as { taskId: string; materialId: string; deduplicated: boolean };
      assert.equal(d3.deduplicated, true);
      assert.equal(d3.taskId, task1Id);

      const ev0 = await reqJson(
        `/api/projects/${proj1Id}/archive-jobs/${task1Id}/events?afterSeq=0`,
      );
      assert.equal(ev0.status, 200);
      const evList0 = (ev0.json as { events: Array<{ seq: number }> }).events;
      assert.ok(evList0.length >= 1);
      const firstEv = evList0[0];
      assert.ok(firstEv);
      const evAfter1 = await reqJson(
        `/api/projects/${proj1Id}/archive-jobs/${task1Id}/events?afterSeq=${firstEv.seq}`,
      );
      assert.equal(evAfter1.status, 200);
      const evList1 = (evAfter1.json as { events: Array<{ seq: number }> }).events;
      assert.equal(evList1.length, evList0.length - 1);

      const orphanPath = path.resolve(path.dirname(fullRawPath), "orphan-temp.raw.txt");
      fs.writeFileSync(orphanPath, "orphan");
      const oldTime = new Date(Date.now() - 120_000);
      fs.utimesSync(orphanPath, oldTime, oldTime);
      const cleaned = cleanupOrphanRawFiles(1_000);
      assert.ok(cleaned.removed.length >= 1);
      assert.equal(fs.existsSync(orphanPath), false);
      assert.equal(fs.existsSync(fullRawPath), true);
    });

    await check("KV-03 路径穿越与内部目录读取拦截", async () => {
      for (const badPath of ["../vault.db", "_staging/rev-1/manifest.json", "_releases/x/a.md"]) {
        const res = await reqJson(`/api/vault/note?path=${encodeURIComponent(badPath)}`);
        assert.ok(res.status === 400 || res.status === 403 || res.status === 404);
      }
    });

    let mockCallCount = 0;
    const makeQinglanOutput = (
      materialId: string,
      materialTitle: string,
    ): ArchiveExtractionOutput => ({
      confidence: "high",
      reason: "明确包含项目名、人员、时间戳与实测水深数值",
      projectSummary: "青岚泵站 QL-01 进水口实测水深 12 米（现场负责人陈工 09:15 实测反馈）。",
      projectStage: "现场实测勘察",
      facts: [
        {
          category: "confirmed_fact",
          subject: "青岚泵站进水口",
          predicate: "实测水深",
          value: "12 米",
          status: "verified",
          title: "进水口实测水深 12 米",
          statement: "现场负责人陈工 09:15 实测反馈：进水口实测水深 12 米。",
          severity: "high",
          relatedPeople: ["陈工"],
          evidence: [
            {
              materialId,
              materialTitle,
              quote: "现场负责人陈工 09:15 说：进水口实测水深 12 米。",
              speaker: "陈工",
              timestamp: "09:15",
            },
          ],
        },
      ],
      people: [
        {
          name: "陈工",
          aliases: ["现场负责人陈工"],
          org: "青岚泵站",
          roleType: "owner_ops",
          relationLabel: "现场负责人",
          stance: "提供进水口实测水深等现场一手工况数据",
          coreConcerns: ["进水口水深 12 米工况确认"],
          redlines: [],
          mustNotMention: [],
          evidence: [
            {
              materialId,
              materialTitle,
              quote: "现场负责人陈工 09:15 说：进水口实测水深 12 米。",
              speaker: "陈工",
              timestamp: "09:15",
            },
          ],
        },
      ],
      drafts: [],
    });

    await check(
      "KV-03 发布门禁：低置信度、非逐字引用、跨项目引用、红线违规全部拒绝且 0 污染",
      async () => {
        const rBad = await reqJson("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "门禁校验项目", code: "GT-01" }),
        });
        const badProjId = (rBad.json as { project: { id: string } }).project.id;

        const submitBad = async (key: string, msg: string) => {
          const res = await reqJson(`/api/projects/${badProjId}/archive-jobs`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Idempotency-Key": key },
            body: JSON.stringify({ message: msg }),
          });
          return res.json as { taskId: string; materialId: string };
        };

        setArchiveExtractorForTest(async () => ({
          modelName: "mock-gate",
          modelCalls: 1,
          traceEvents: [],
          output: {
            confidence: "low",
            reason: "置信度不足，需人工补充",
            facts: [],
            people: [],
            drafts: [],
          },
        }));
        const tLow = await submitBad("gate-low", "门禁测试一：现场情况待核实。");
        const lowRes = await processArchiveJob(tLow.taskId);
        assert.equal(lowRes?.status, "waiting");
        assert.equal(getProjectCurrentRevisionId(badProjId), null);

        setArchiveExtractorForTest(async ({ material }) => ({
          modelName: "mock-gate",
          modelCalls: 1,
          traceEvents: [],
          output: {
            confidence: "high",
            reason: "测试非逐字引用",
            facts: [
              {
                category: "confirmed_fact",
                subject: "水深",
                predicate: "数值",
                value: "99 米",
                status: "verified",
                title: "捏造水深",
                statement: "捏造事实",
                severity: "high",
                relatedPeople: [],
                evidence: [
                  {
                    materialId: material.id,
                    materialTitle: material.title,
                    quote: "这段原话根本不在原文中出现",
                  },
                ],
              },
            ],
            people: [],
            drafts: [],
          },
        }));
        const tFakeQuote = await submitBad("gate-quote", "门禁测试二：实测温度 20 度。");
        const fqRes = await processArchiveJob(tFakeQuote.taskId);
        assert.equal(fqRes?.status, "failed");
        assert.equal(getProjectCurrentRevisionId(badProjId), null);

        setArchiveExtractorForTest(async ({ material }) => ({
          modelName: "mock-gate",
          modelCalls: 1,
          traceEvents: [],
          output: {
            confidence: "high",
            reason: "测试跨项目引用",
            facts: [
              {
                category: "confirmed_fact",
                subject: "水深",
                predicate: "数值",
                value: "12 米",
                status: "verified",
                title: "跨项目引用",
                statement: "试图引用青岚项目材料",
                severity: "high",
                relatedPeople: [],
                evidence: [
                  {
                    materialId: material1Id,
                    materialTitle: material.title,
                    quote: "进水口实测水深 12 米",
                  },
                ],
              },
            ],
            people: [],
            drafts: [],
          },
        }));
        const tCross = await submitBad("gate-cross", "门禁测试三：引用其他项目原件。");
        const crossRes = await processArchiveJob(tCross.taskId);
        assert.equal(crossRes?.status, "failed");
        assert.equal(getProjectCurrentRevisionId(badProjId), null);

        setArchiveExtractorForTest(async ({ material }) => ({
          modelName: "mock-gate",
          modelCalls: 1,
          traceEvents: [],
          output: {
            confidence: "high",
            reason: "测试草稿红线违规",
            facts: [
              {
                category: "confirmed_fact",
                subject: "禁词测试",
                predicate: "内容",
                value: "敏感报价",
                status: "verified",
                title: "禁词测试",
                statement: "周工确认对外不提打包价",
                severity: "high",
                relatedPeople: ["周工"],
                evidence: [
                  {
                    materialId: material.id,
                    materialTitle: material.title,
                    quote: "周工说秘密底价10万不能对外提",
                    speaker: "周工",
                  },
                ],
              },
            ],
            people: [
              {
                name: "周工",
                aliases: [],
                org: "测试单位",
                roleType: "owner_decision",
                relationLabel: "负责人",
                stance: "禁止对外提及秘密底价10万",
                coreConcerns: [],
                redlines: ["对外严禁泄露底价"],
                mustNotMention: ["秘密底价10万"],
                evidence: [
                  {
                    materialId: material.id,
                    materialTitle: material.title,
                    quote: "周工说秘密底价10万不能对外提",
                    speaker: "周工",
                  },
                ],
              },
            ],
            drafts: [
              {
                id: "draft-bad-1",
                audienceType: "owner",
                recipient: "周工",
                channel: "wechat",
                title: "发给业主周工的报价回复",
                purpose: "报价沟通",
                content: "周工您好，按秘密底价10万给您报价。",
                policyCheck: {
                  passed: true,
                  checkedRules: [],
                  violationsFound: [],
                  autoRevised: false,
                },
              },
            ],
          },
        }));
        const tPolicy = await submitBad(
          "gate-policy",
          "门禁测试四：周工说秘密底价10万不能对外提。",
        );
        const polRes = await processArchiveJob(tPolicy.taskId);
        assert.equal(polRes?.status, "failed");
        assert.equal(getProjectCurrentRevisionId(badProjId), null);

        const badOv = await reqJson(`/api/projects/${badProjId}/vault-overview`);
        const badData = badOv.json as { notes: unknown[]; deterministicFacts: unknown[] };
        assert.equal(badData.notes.length, 0);
        assert.equal(badData.deterministicFacts.length, 0);
      },
    );

    let revision1Id = "";
    let chenPersonId = "";

    await check(
      "KV-04 金标输入1：青岚泵站 QL-01 全链路发布、溯源高亮、陈工蓝点与最小三文件",
      async () => {
        mockCallCount = 0;
        setArchiveExtractorForTest(async ({ material }) => {
          mockCallCount += 1;
          return {
            modelName: "mock-kv04",
            modelCalls: 1,
            traceEvents: [],
            output: makeQinglanOutput(material.id, material.title),
          };
        });

        const finished = await processArchiveJob(task1Id);
        assert.ok(finished);
        assert.equal(
          finished.status,
          "succeeded",
          `预期 succeeded，实际 ${finished.status}: ${finished.errorMessage ?? finished.stageDetail}`,
        );
        assert.ok(finished.publishedRevisionId);
        revision1Id = finished.publishedRevisionId;
        assert.equal(mockCallCount, 1);

        const events = listArchiveJobEvents(task1Id, 0);
        assert.equal(events.filter((e) => e.eventType === "succeeded").length, 1);

        const ov1 = await reqJson(`/api/projects/${proj1Id}/vault-overview`);
        assert.equal(ov1.status, 200);
        const ov = ov1.json as {
          currentRevisionId: string;
          notes: Array<{ path: string; moduleKey: string | null; category: string }>;
          people: Array<{ id: string; name: string; hasUnreadUpdate: boolean }>;
          deterministicFacts: Array<{
            title: string;
            statement: string;
            anchors: Array<{
              materialId: string;
              quote: string;
              timestamp?: string;
              startOffset: number | null;
              endOffset: number | null;
            }>;
          }>;
          materials: Array<{ id: string; content: string }>;
        };
        assert.equal(ov.currentRevisionId, revision1Id);
        assertNoDemoLeak(ov, "青岚项目发布后概览");

        const projectNotes = ov.notes.filter((n) => n.category === "projects");
        const moduleKeys = projectNotes.map((n) => n.moduleKey).sort();
        assert.deepEqual(moduleKeys, ["background", "facts"]);
        assert.equal(
          projectNotes.some((n) => n.moduleKey === "progress" || n.moduleKey === "people"),
          false,
          "首次归档只发布 01、04 和人物文件，不伪造 02/03",
        );

        assert.equal(ov.deterministicFacts.length, 1);
        const fact = ov.deterministicFacts[0];
        assert.ok(fact);
        assert.ok(fact.title.includes("12 米"));
        const anchor = fact.anchors[0];
        assert.ok(anchor);
        assert.equal(anchor.materialId, material1Id);
        assert.equal(anchor.timestamp, "09:15");
        assert.ok(anchor.startOffset !== null && anchor.endOffset !== null);
        const mat = ov.materials.find((m) => m.id === material1Id);
        assert.ok(mat);
        assert.equal(mat.content.slice(anchor.startOffset, anchor.endOffset), anchor.quote);

        assert.equal(ov.people.length, 1);
        const chen = ov.people[0];
        assert.ok(chen);
        assert.equal(chen.name, "陈工");
        assert.equal(chen.hasUnreadUpdate, true);
        chenPersonId = chen.id;

        const pDetailRes = await reqJson(`/api/people/${chenPersonId}`);
        assert.equal(pDetailRes.status, 200);
        const pDetail = pDetailRes.json as {
          person: { hasUnreadUpdate: boolean };
          recentMentions: Array<{ quote: string; timestamp?: string }>;
        };
        assert.equal(pDetail.person.hasUnreadUpdate, true);
        assert.ok(pDetail.recentMentions.length >= 1);
        assert.equal(pDetail.recentMentions[0]?.timestamp, "09:15");

        const chatRes = await reqJson(`/api/projects/${proj1Id}/chat/messages`);
        assert.equal(chatRes.status, 200);
        const msgs = (
          chatRes.json as {
            messages: Array<{
              role: string;
              updatedNotes: Array<{ notePath: string }>;
              affectedPeople: Array<{ personId: string }>;
            }>;
          }
        ).messages;
        const assistant = msgs.find((m) => m.role === "assistant");
        assert.ok(assistant);
        assert.ok(assistant.updatedNotes.length >= 2);
        assert.ok(assistant.affectedPeople.some((p) => p.personId === chenPersonId));

        console.log(
          `[INFO] Golden Input 1 IDs => projectId=${proj1Id} taskId=${task1Id} materialId=${material1Id} revisionId=${revision1Id} personId=${chenPersonId}`,
        );
      },
    );

    await check(
      "KV-04 重复发送相同原话：0 新增事实、0 新修订、0 新未读、0 次额外模型调用",
      async () => {
        const factCountBefore = db
          .select()
          .from(structuredFacts)
          .where(eq(structuredFacts.projectId, proj1Id))
          .all().length;
        const revCountBefore = db
          .select()
          .from(vaultPublishRevisions)
          .where(eq(vaultPublishRevisions.projectId, proj1Id))
          .all().length;
        const callsBefore = mockCallCount;

        const dupRes = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "idem-ql-repeat-after-success",
          },
          body: JSON.stringify({ message: goldenInput1 }),
        });
        assert.equal(dupRes.status, 202);
        const dup = dupRes.json as { deduplicated: boolean; taskId: string };
        assert.equal(dup.deduplicated, true);
        assert.equal(dup.taskId, task1Id);

        assert.equal(
          db.select().from(structuredFacts).where(eq(structuredFacts.projectId, proj1Id)).all()
            .length,
          factCountBefore,
        );
        assert.equal(
          db
            .select()
            .from(vaultPublishRevisions)
            .where(eq(vaultPublishRevisions.projectId, proj1Id))
            .all().length,
          revCountBefore,
        );
        assert.equal(mockCallCount, callsBefore);
      },
    );

    await check(
      "KV-03 3个崩溃注入点 (before_rename / after_rename_before_commit / after_commit_before_notify) 恢复与唯一事件",
      async () => {
        const crashPoints = [
          "before_rename",
          "after_rename_before_commit",
          "after_commit_before_notify",
        ] as const;

        for (const cp of crashPoints) {
          const pr = await reqJson("/api/projects", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name: `崩溃测试-${cp}`,
              code: `CR-${cp.slice(0, 3).toUpperCase()}`,
            }),
          });
          const cProjId = (pr.json as { project: { id: string } }).project.id;
          const msg = `崩溃测试-${cp}，值班员李工 10:20 说：水位实测 5.5 米。`;
          const sub = await reqJson(`/api/projects/${cProjId}/archive-jobs`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Idempotency-Key": `crash-${cp}` },
            body: JSON.stringify({ message: msg }),
          });
          const { taskId } = sub.json as { taskId: string; materialId: string };

          let callsForCrash = 0;
          setArchiveExtractorForTest(async ({ material }) => {
            callsForCrash += 1;
            return {
              modelName: "mock-crash",
              modelCalls: 1,
              traceEvents: [],
              output: {
                confidence: "high",
                reason: `崩溃测试 ${cp}`,
                projectSummary: `崩溃测试-${cp} 水位实测 5.5 米`,
                facts: [
                  {
                    category: "confirmed_fact",
                    subject: "水位",
                    predicate: "实测",
                    value: "5.5 米",
                    status: "verified",
                    title: "水位实测 5.5 米",
                    statement: "值班员李工 10:20 说：水位实测 5.5 米。",
                    severity: "medium",
                    relatedPeople: ["李工"],
                    evidence: [
                      {
                        materialId: material.id,
                        materialTitle: material.title,
                        quote: "值班员李工 10:20 说：水位实测 5.5 米。",
                        speaker: "李工",
                        timestamp: "10:20",
                      },
                    ],
                  },
                ],
                people: [
                  {
                    name: "李工",
                    aliases: [],
                    org: `崩溃测试-${cp}`,
                    roleType: "owner_ops",
                    relationLabel: "值班员",
                    stance: "现场水位巡检",
                    coreConcerns: ["水位 5.5 米"],
                    redlines: [],
                    mustNotMention: [],
                    evidence: [
                      {
                        materialId: material.id,
                        materialTitle: material.title,
                        quote: "值班员李工 10:20 说：水位实测 5.5 米。",
                        speaker: "李工",
                        timestamp: "10:20",
                      },
                    ],
                  },
                ],
                drafts: [],
              },
            };
          });

          let crashed = false;
          try {
            await processArchiveJob(taskId, { crashPoint: cp });
          } catch (err) {
            assert.ok(err instanceof SimulatedPublishCrashError);
            assert.equal(err.crashPoint, cp);
            crashed = true;
          }
          assert.equal(crashed, true, `崩溃点 ${cp} 必须抛出 SimulatedPublishCrashError`);
          assert.equal(callsForCrash, 1);

          if (cp === "before_rename" || cp === "after_rename_before_commit") {
            assert.equal(
              getProjectCurrentRevisionId(cProjId),
              null,
              `${cp} 恢复前 DB 指针必须保持旧版本（空）`,
            );
            assert.equal(
              db.select().from(structuredFacts).where(eq(structuredFacts.projectId, cProjId)).all()
                .length,
              0,
            );
          } else {
            const committedRevId = getProjectCurrentRevisionId(cProjId);
            assert.ok(committedRevId, "after_commit_before_notify 恢复前 DB 指针应已切到新版本");
            const revBefore = db
              .select()
              .from(vaultPublishRevisions)
              .where(eq(vaultPublishRevisions.id, committedRevId))
              .get();
            assert.equal(revBefore?.status, "committed");
            assert.equal(revBefore?.notifiedAt, null);
          }

          const rec = recoverPendingPublications();
          assert.ok(
            rec.resumed.length + rec.notified.length >= 1,
            `${cp} 启动恢复应补齐发布或通知`,
          );

          const jobAfter = db.select().from(archiveJobs).where(eq(archiveJobs.id, taskId)).get();
          assert.equal(jobAfter?.status, "succeeded");
          const finalRevId = getProjectCurrentRevisionId(cProjId);
          assert.ok(finalRevId);
          const revAfter = db
            .select()
            .from(vaultPublishRevisions)
            .where(eq(vaultPublishRevisions.id, finalRevId))
            .get();
          assert.equal(revAfter?.status, "notified");
          assert.ok(revAfter?.notifiedAt);
          assert.equal(callsForCrash, 1, `${cp} 恢复不得重复调用模型`);

          const succeededEvents = listArchiveJobEvents(taskId, 0).filter(
            (e) => e.eventType === "succeeded",
          );
          assert.equal(succeededEvents.length, 1, `${cp} 恢复后必须仅有唯一 succeeded 事件`);

          const recAgain = recoverPendingPublications();
          assert.equal(recAgain.resumed.length, 0);
          assert.equal(recAgain.notified.length, 0);
          assert.equal(
            listArchiveJobEvents(taskId, 0).filter((e) => e.eventType === "succeeded").length,
            1,
          );
        }
      },
    );

    await check("KV-03 并发/人工修订冲突返回 409 且保留候选提案", async () => {
      const ovBefore = await reqJson(`/api/projects/${proj1Id}/vault-overview`);
      const bgNote = (
        ovBefore.json as { notes: Array<{ path: string; moduleKey: string | null }> }
      ).notes.find((n) => n.moduleKey === "background");
      assert.ok(bgNote);
      const projectRow = db.select().from(projects).where(eq(projects.id, proj1Id)).get();
      assert.ok(projectRow);

      const validation = validateAndBuildPublishCandidate({
        project: projectRow,
        taskId: task1Id,
        materialId: material1Id,
        modelName: "mock-conflict",
        extraction: makeQinglanOutput(material1Id, "现场输入"),
        baseRevisionId: getProjectCurrentRevisionId(proj1Id),
      });
      assert.equal(validation.ok, true);
      if (!validation.ok) return;

      const patchRes = await reqJson("/api/vault/note", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: proj1Id,
          path: bgNote.path,
          operation: "append_section",
          heading: "人工核对说明",
          newText: "- 人工复核：已二次确认 12 米水深。",
          reason: "模拟并发人工修订",
        }),
      });
      assert.equal(patchRes.status, 200);

      const pubRes = publishArchiveCandidate(validation.candidate);
      assert.equal(pubRes.ok, false);
      assert.equal(pubRes.conflict, true);
      assert.equal(pubRes.status, 409);

      const revRow = db
        .select()
        .from(vaultPublishRevisions)
        .where(eq(vaultPublishRevisions.id, pubRes.revisionId))
        .get();
      assert.equal(revRow?.status, "conflict");
      assert.ok(revRow?.candidatePayloadJson);
    });

    await check("KV-03 损坏已发布文件冻结返回 503（不回退缓存）并从备份校验恢复", async () => {
      const factsNoteRow = db
        .select()
        .from(vaultNotes)
        .where(eq(vaultNotes.projectId, proj1Id))
        .all()
        .find((n) => n.moduleKey === "facts");
      assert.ok(factsNoteRow?.releaseFilePath && factsNoteRow.publishedRevisionId);

      const releaseFileAbs = path.resolve(vaultDir, factsNoteRow.releaseFilePath);
      fs.chmodSync(releaseFileAbs, 0o644);
      fs.writeFileSync(releaseFileAbs, "CORRUPTED CONTENT BY TEST");

      const corruptRes = await reqJson(
        `/api/vault/note?path=${encodeURIComponent(factsNoteRow.path)}`,
      );
      assert.equal(corruptRes.status, 503, "已发布文件损坏必须返回 503 冻结而非回退 SQLite 缓存");

      const restoreRes = restoreFrozenRevision(factsNoteRow.publishedRevisionId);
      assert.equal(restoreRes.ok, true);

      const restoredRead = await reqJson(
        `/api/vault/note?path=${encodeURIComponent(factsNoteRow.path)}`,
      );
      assert.equal(restoredRead.status, 200);
      const restoredContent = (restoredRead.json as { note: { content: string } }).note.content;
      assert.ok(restoredContent.includes("进水口实测水深 12 米"));
      assert.equal(restoredContent.includes("CORRUPTED"), false);
    });

    await check("KV-04 替换项目名/人名/数值的第二组输入：零跨项目污染", async () => {
      const goldenInput2 = "松江闸站 SJ-02，值班长赵工 14:40 说：闸门底部实测水深 8.5 米。";
      const sub2 = await reqJson(`/api/projects/${proj2Id}/archive-jobs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-sj-02",
        },
        body: JSON.stringify({ message: goldenInput2 }),
      });
      assert.equal(sub2.status, 202);
      const { taskId: task2Id, materialId: material2Id } = sub2.json as {
        taskId: string;
        materialId: string;
      };

      setArchiveExtractorForTest(async ({ material }) => ({
        modelName: "mock-kv04-p2",
        modelCalls: 1,
        traceEvents: [],
        output: {
          confidence: "high",
          reason: "明确包含项目名、人员、时间戳与实测水深",
          projectSummary: "松江闸站 SJ-02 闸门底部实测水深 8.5 米。",
          facts: [
            {
              category: "confirmed_fact",
              subject: "松江闸站闸门底部",
              predicate: "实测水深",
              value: "8.5 米",
              status: "verified",
              title: "闸门底部实测水深 8.5 米",
              statement: "值班长赵工 14:40 实测：闸门底部实测水深 8.5 米。",
              severity: "high",
              relatedPeople: ["赵工"],
              evidence: [
                {
                  materialId: material.id,
                  materialTitle: material.title,
                  quote: "值班长赵工 14:40 说：闸门底部实测水深 8.5 米。",
                  speaker: "赵工",
                  timestamp: "14:40",
                },
              ],
            },
          ],
          people: [
            {
              name: "赵工",
              aliases: ["值班长赵工"],
              org: "松江闸站",
              roleType: "owner_ops",
              relationLabel: "值班长",
              stance: "负责闸站水位与水深实测",
              coreConcerns: ["闸门底部水深 8.5 米"],
              redlines: [],
              mustNotMention: [],
              evidence: [
                {
                  materialId: material.id,
                  materialTitle: material.title,
                  quote: "值班长赵工 14:40 说：闸门底部实测水深 8.5 米。",
                  speaker: "赵工",
                  timestamp: "14:40",
                },
              ],
            },
          ],
          drafts: [],
        },
      }));

      const done2 = await processArchiveJob(task2Id);
      assert.equal(done2?.status, "succeeded");

      const ov1 = await reqJson(`/api/projects/${proj1Id}/vault-overview`);
      const ov2 = await reqJson(`/api/projects/${proj2Id}/vault-overview`);
      assert.equal(JSON.stringify(ov1.json).includes("赵工"), false);
      assert.equal(JSON.stringify(ov1.json).includes("8.5 米"), false);
      assert.equal(JSON.stringify(ov2.json).includes("陈工"), false);
      assert.equal(JSON.stringify(ov2.json).includes("12 米"), false);
      assertNoDemoLeak(ov2.json, "松江项目概览");

      const search1 = await reqJson(
        `/api/vault/search?projectId=${encodeURIComponent(proj1Id)}&q=${encodeURIComponent("赵工")}`,
      );
      assert.equal((search1.json as { hits: unknown[] }).hits.length, 0);

      const search2 = await reqJson(
        `/api/vault/search?projectId=${encodeURIComponent(proj2Id)}&q=${encodeURIComponent("陈工")}`,
      );
      assert.equal((search2.json as { hits: unknown[] }).hits.length, 0);

      const tree2 = await reqJson(`/api/vault/tree?projectId=${encodeURIComponent(proj2Id)}`);
      assert.equal(JSON.stringify(tree2.json).includes("陈工"), false);
      assert.equal(JSON.stringify(tree2.json).includes(proj1Id), false);

      console.log(
        `[INFO] Golden Input 2 IDs => projectId=${proj2Id} taskId=${task2Id} materialId=${material2Id} revisionId=${done2?.publishedRevisionId}`,
      );
    });

    const totalJobs = db.select().from(archiveJobs).all().length;
    const totalEvents = db.select().from(archiveJobEvents).all().length;
    const totalPeople = db.select().from(peopleProfiles).all().length;
    const totalProjects = db.select().from(projects).all().length;
    console.log(
      `\nALL ${passed} KV-01..KV-04 CHECKS PASSED (projects=${totalProjects}, people=${totalPeople}, jobs=${totalJobs}, events=${totalEvents})`,
    );
  } finally {
    setArchiveExtractorForTest(null);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("[FAIL] kv-batch1:", err);
  process.exit(1);
});

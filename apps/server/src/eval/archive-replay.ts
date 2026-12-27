import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ArchiveExtractionOutput } from "@cangting/shared";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-replay-"));
Object.assign(process.env, {
  DATABASE_URL: path.join(root, "local.db"),
  VAULT_DIR: path.join(root, "vault"),
  ENABLE_DEMO_SEED: "0",
  ARCHIVE_WORKER_AUTOSTART: "0",
  LLM_API_KEY: "",
  DEEPSEEK_API_KEY: "",
});
const { app } = await import("../app.js");
const { sqlite } = await import("../db/index.js");
const { setArchiveExtractorForTest } = await import("../agent/agents/archive-extractor.js");
const { processArchiveJob } = await import("../vault/archive-jobs.js");
const messages = [
  "青溪泵站 2026年12月26日\n09:12 陈岚（业主项目经理）：预算先按 180 万估。现场水深12米。预算最终由周敏审批。\n09:15 林海（我方销售）：我承诺在2026年12月29日前把查坝方案发给陈岚。",
  "青溪泵站 2026年12月27日\n10:02 陈岚：预算上限改为 150 万。还没审批通过。清理暂缓，查坝继续。请周三前回复。\n10:03 林海：收到。我先内部核实，目前不能承诺周三回复。",
];
function extract(i: number, materialId: string): ArchiveExtractionOutput {
  const evidence = (quote: string, speaker: string, timestamp: string, paragraphIndex?: number) => [
    {
      materialId,
      materialTitle: "记录",
      quote,
      speaker,
      timestamp,
      paragraphIndex,
      occurrenceIndex: i === 0 ? 1 : undefined,
    },
  ];
  const person = (
    name: string,
    roleType: ArchiveExtractionOutput["people"][number]["roleType"],
    relationLabel: string,
    source: ReturnType<typeof evidence>,
  ) => ({
    name,
    roleType,
    relationLabel,
    evidence: source,
    org: "",
    aliases: [],
    stance: "",
    coreConcerns: [],
    redlines: [],
    mustNotMention: [],
  });
  return {
    confidence: "high",
    reason: "",
    drafts: [],
    ...(i === 0
      ? {
          people: [
            person(
              "陈岚",
              "owner_decision",
              "业主项目经理",
              evidence(
                "09:12 陈岚（业主项目经理）：预算先按 180 万估。现场水深12米。预算最终由周敏审批。",
                "陈岚（业主项目经理）",
                "09:12",
              ),
            ),
            person(
              "周敏",
              "owner_decision",
              "预算最终审批人",
              evidence("预算最终由周敏审批。", "陈岚", "09:12"),
            ),
            person(
              "林海",
              "sales",
              "我方销售",
              evidence(
                "09:15 林海（我方销售）：我承诺在2026年12月29日前把查坝方案发给陈岚。",
                "林海",
                "09:15",
              ),
            ),
          ],
          facts: [
            {
              ...{
                subject: "青溪泵站项目预算估算",
                predicate: "预算估算口径",
                value: "先按 180 万估",
                category: "confirmed_fact",
                status: "verified",
                title: "预算先按180万估",
                severity: "high",
                relatedPeople: ["陈岚"],
              },
              statement: "预算先按180万估",
              evidence: evidence("预算先按 180 万估。", "陈岚", "09:12"),
            },
            {
              ...{
                subject: "青溪泵站预算审批人",
                predicate: "最终审批人",
                value: "周敏",
                category: "confirmed_fact",
                status: "verified",
                title: "预算最终由周敏审批",
                severity: "high",
                relatedPeople: ["陈岚", "周敏"],
              },
              statement: "预算最终由周敏审批",
              evidence: evidence("预算最终由周敏审批。", "陈岚", "09:12"),
            },
            {
              ...{
                subject: "青溪泵站现场条件",
                predicate: "现场水深",
                value: "12米",
                category: "confirmed_fact",
                status: "verified",
                title: "现场水深12米",
                severity: "medium",
                relatedPeople: ["陈岚"],
              },
              statement: "现场水深12米",
              evidence: evidence("现场水深12米。", "陈岚", "09:12"),
            },
            {
              ...{
                subject: "林海",
                predicate: "发送查坝方案",
                value: "把查坝方案发给陈岚，时间 2026年12月29日前",
                commitment: {
                  owner: "林海",
                  targetParty: "陈岚",
                  side: "我方",
                  deadline: "2026年12月29日前",
                },
                category: "confirmed_action",
                status: "verified",
                title: "林海12月29日前发查坝方案给陈岚",
                severity: "high",
                relatedPeople: ["林海", "陈岚"],
              },
              statement: "林海12月29日前发查坝方案给陈岚",
              evidence: evidence(
                "我承诺在2026年12月29日前把查坝方案发给陈岚。",
                "林海（我方销售）",
                "09:15",
              ),
            },
          ],
        }
      : {
          people: [
            person(
              "陈岚",
              "owner_decision",
              "业主方联系人",
              evidence(
                "10:02 陈岚：预算上限改为 150 万。还没审批通过。清理暂缓，查坝继续。请周三前回复。",
                "陈岚",
                "10:02",
                1,
              ),
            ),
            person(
              "林海",
              "sales",
              "我方联系人",
              evidence(
                "10:03 林海：收到。我先内部核实，目前不能承诺周三回复。",
                "林海",
                "10:03",
                2,
              ),
            ),
          ],
          facts: [
            {
              ...{
                subject: "陈岚",
                predicate: "预算上限",
                value: "150 万",
                category: "confirmed_fact",
                status: "verified",
                title: "预算上限改为150万",
                severity: "high",
                relatedPeople: ["陈岚"],
              },
              statement: "预算上限改为150万",
              evidence: evidence("10:02 陈岚：预算上限改为 150 万。", "陈岚", "10:02", 1),
            },
            {
              ...{
                subject: "陈岚",
                predicate: "预算上限审批状态",
                value: "还没审批通过",
                category: "confirmed_fact",
                status: "verified",
                title: "150万上限还没审批通过",
                severity: "high",
                relatedPeople: ["陈岚"],
              },
              statement: "150万上限还没审批通过",
              evidence: evidence("还没审批通过。", "陈岚", "10:02", 1),
            },
            {
              ...{
                subject: "陈岚",
                predicate: "工作安排",
                value: "清理暂缓，查坝继续",
                category: "confirmed_fact",
                status: "verified",
                title: "清理暂缓、查坝继续",
                severity: "high",
                relatedPeople: ["陈岚"],
              },
              statement: "清理暂缓、查坝继续",
              evidence: evidence("清理暂缓，查坝继续。", "陈岚", "10:02", 1),
            },
            {
              ...{
                subject: "陈岚",
                predicate: "请求我方周三前回复",
                value: "请周三前回复",
                category: "confirmed_fact",
                status: "verified",
                title: "陈岚请我方周三前回复",
                severity: "high",
                relatedPeople: ["陈岚", "林海"],
              },
              statement: "陈岚请我方周三前回复",
              evidence: evidence("请周三前回复。", "陈岚", "10:02", 1),
            },
            {
              ...{
                subject: "林海",
                predicate: "内部核实",
                value: "还没做，尚无结论",
                commitment: {
                  owner: "林海",
                  targetParty: "陈岚",
                  side: "待确认",
                  deadline: "待确认",
                },
                category: "confirmed_action",
                status: "pending",
                title: "林海先内部核实",
                severity: "high",
                relatedPeople: ["林海"],
              },
              statement: "林海先内部核实",
              evidence: evidence("10:03 林海：收到。我先内部核实", "林海", "10:03", 2),
            },
            {
              ...{
                subject: "林海",
                predicate: "周三回复",
                value: "目前不能承诺周三回复",
                category: "confirmed_action",
                status: "pending",
                title: "林海没承诺周三回复",
                severity: "high",
                relatedPeople: ["林海", "陈岚"],
              },
              statement: "林海没承诺周三回复",
              evidence: evidence("目前不能承诺周三回复。", "林海", "10:03", 2),
            },
          ],
        }),
  };
}
async function request(url: string, data?: object) {
  const r = await app.request(
    `/api/projects${url}`,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
      : {},
  );
  assert(r.ok, String(r.status));
  return r.json();
}
try {
  const { project } = await request("", { code: "LC1", name: "青溪泵站", ownerOrg: "泵站" });
  process.env.SALES_ATTENTION_PROJECT = project.id;
  const base = `/${project.id}`;
  async function ingest(i: number) {
    setArchiveExtractorForTest(async ({ material }) => ({
      modelName: "replay",
      modelCalls: 1,
      traceEvents: [],
      output: extract(i, material.id),
    }));
    const { taskId } = await request(`${base}/archive-jobs`, { message: messages[i] });
    const job = await processArchiveJob(taskId);
    assert(job);
    return job;
  }
  const first = await ingest(0);
  assert.equal(first.status, "succeeded");
  const second = await ingest(1);
  const snapshot = await request(`${base}/vault-overview`);
  const card = (await request(base)).cards.find(
    (x: { cardType: string }) => x.cardType === "truth_reconciliation",
  );
  assert.equal(second.status, "succeeded", second.pendingConfirmation?.prompt);
  assert(second.businessEvents?.some((e) => e.deltaCny === -300000));
  assert.match(card.payload.budgetStatus, /180.*150/);
  const active = sqlite
    .prepare(
      "select value from structured_facts where project_id=? and superseded_by_fact_id is null",
    )
    .pluck()
    .all(project.id);
  for (const value of ["周敏", "还没审批通过", "150 万", "180 万"])
    assert(active.includes(value), String(active));
  assert.equal(second.groupCounts?.failedCount, 0);
  assert(
    snapshot.deterministicFacts.some(
      (f: { anchors: { quote: string; paragraphIndex: number }[] }) =>
        f.anchors.some((a) => a.quote.includes("不能承诺") && a.paragraphIndex === 1),
    ),
  );
  const actions = (await request(base)).cards.find(
    (c: { cardType: string }) => c.cardType === "action_roadmap",
  ).payload.actions;
  const promise = actions.find((a: { title: string }) => a.title.includes("查坝"));
  assert.deepEqual([promise.owner, promise.side, promise.targetParty], ["林海", "我方", "陈岚"]);
  assert(!actions.some((a: { title: string }) => a.title.includes("周三")));
  const chen = sqlite
    .prepare(
      "select m.person_id id,m.role_type role, relation_label label from person_project_memberships m join people_profiles p on m.person_id=p.id where m.project_id=? and p.name=?",
    )
    .get(project.id, "陈岚") as { id: string; role: string; label: string };
  assert.equal(chen.role, "owner_ops");
  assert.equal(chen.label, "业主项目经理");
  const prep = await (
    await app.request(`/api/people/${chen.id}/contact-prep?projectId=${project.id}`)
  ).json();
  assert.equal(prep.draft.title, "点位核对单");
  const roles = (await request(`${base}/decision-chain`)).items.filter(
    (i: { kind: string; value: string }) => i.kind === "决策" && i.value === "成立",
  );
  assert.equal(roles.length, 1);
  assert.notEqual(roles[0].person, chen.id);
  const nodes = snapshot.decisionProgress.nodes;
  for (const topic of ["清理", "查坝"]) {
    const matches = nodes.filter((n: { topic: string }) => n.topic === topic);
    assert.equal(matches.length, 1, topic);
    const node = matches[0];
    assert.deepEqual(
      [node.memberId, node.at, node.paused, node.status],
      [chen.id, "10:02", topic === "清理", "已确认"],
    );
  }
  assert.equal(actions.filter((a: { title: string }) => a.title.includes("查坝")).length, 1);
  console.log("青溪泵站增量归档回放通过");
} finally {
  sqlite.close();
  fs.rmSync(root, { recursive: true, force: true });
}

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import type { ArchiveExtractionOutput, KnowledgeVault } from "@cangting/shared";
import Database from "better-sqlite3";
import * as XLSX from "xlsx";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cangting-kv-batch2-"));
const dbFile = path.resolve(tmpRoot, "vault.db");
const vaultDir = path.resolve(tmpRoot, "vault");

process.env.DATABASE_URL = dbFile;
process.env.VAULT_DIR = vaultDir;
process.env.ARCHIVE_WORKER_AUTOSTART = "0";
process.env.ENABLE_DEMO_SEED = "";
process.env.LLM_API_KEY = "";
process.env.DEEPSEEK_API_KEY = "";

function buildSingleEntryZip(fileName: string, content: Buffer, deflate = true): Buffer {
  const nameBuf = Buffer.from(fileName, "utf8");
  const compressed = deflate ? zlib.deflateRawSync(content) : content;
  const method = deflate ? 8 : 0;

  const localHeader = Buffer.alloc(30 + nameBuf.length);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(method, 8);
  localHeader.writeUInt16LE(0, 10);
  localHeader.writeUInt16LE(0, 12);
  localHeader.writeUInt32LE(0, 14);
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(content.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);
  localHeader.writeUInt16LE(0, 28);
  nameBuf.copy(localHeader, 30);

  const cdOffset = localHeader.length + compressed.length;
  const cdEntry = Buffer.alloc(46 + nameBuf.length);
  cdEntry.writeUInt32LE(0x02014b50, 0);
  cdEntry.writeUInt16LE(20, 4);
  cdEntry.writeUInt16LE(20, 6);
  cdEntry.writeUInt16LE(0, 8);
  cdEntry.writeUInt16LE(method, 10);
  cdEntry.writeUInt16LE(0, 12);
  cdEntry.writeUInt16LE(0, 14);
  cdEntry.writeUInt32LE(0, 16);
  cdEntry.writeUInt32LE(compressed.length, 20);
  cdEntry.writeUInt32LE(content.length, 24);
  cdEntry.writeUInt16LE(nameBuf.length, 28);
  cdEntry.writeUInt16LE(0, 30);
  cdEntry.writeUInt16LE(0, 32);
  cdEntry.writeUInt16LE(0, 34);
  cdEntry.writeUInt16LE(0, 36);
  cdEntry.writeUInt32LE(0, 38);
  cdEntry.writeUInt32LE(0, 42);
  nameBuf.copy(cdEntry, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdEntry.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([localHeader, compressed, cdEntry, eocd]);
}

function buildWorkbookBuffer(bookType: "xlsx" | "xls"): Buffer {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ["测点", "水深", "备注"],
    ["进水口1号", "12 米", "陈工现场实测"],
    ["溢流井2号", "6.4 米", "常规巡检"],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, "实测表");
  return XLSX.write(wb, { type: "buffer", bookType }) as Buffer;
}

function makeFactOutput(params: {
  materialId: string;
  materialTitle: string;
  quote: string;
  subject: string;
  predicate: string;
  value: string;
  title: string;
  statement: string;
  status?: "verified" | "pending" | "disputed";
  resolutionMode?: "auto" | "new_measurement" | "corroborate" | "conflict";
  validFrom?: string;
  person?: {
    name: string;
    aliases?: string[];
    org?: string;
    roleType?: "owner_decision" | "owner_ops" | "channel_partner" | "internal" | "sales";
  };
  speaker?: string;
  timestamp?: string;
}): ArchiveExtractionOutput {
  return {
    confidence: "high",
    reason: "包含明确逐字证据",
    projectSummary: params.statement,
    facts: [
      {
        category: "confirmed_fact",
        subject: params.subject,
        predicate: params.predicate,
        value: params.value,
        status: params.status ?? "verified",
        resolutionMode: params.resolutionMode,
        validFrom: params.validFrom,
        title: params.title,
        statement: params.statement,
        severity: "high",
        relatedPeople: params.person ? [params.person.name] : [],
        evidence: [
          {
            materialId: params.materialId,
            materialTitle: params.materialTitle,
            quote: params.quote,
            speaker: params.speaker,
            timestamp: params.timestamp,
          },
        ],
      },
    ],
    people: params.person
      ? [
          {
            name: params.person.name,
            aliases: params.person.aliases ?? [],
            org: params.person.org ?? "",
            roleType: params.person.roleType ?? "owner_ops",
            relationLabel: "现场负责人",
            stance: "提供实测数据",
            coreConcerns: [params.title],
            redlines: [],
            mustNotMention: [],
            evidence: [
              {
                materialId: params.materialId,
                materialTitle: params.materialTitle,
                quote: params.quote,
                speaker: params.speaker,
                timestamp: params.timestamp,
              },
            ],
          },
        ]
      : [],
    drafts: [],
  };
}

async function main() {
  const { db, ensureTables, sqlite } = await import("../db/index.js");
  const {
    archiveJobAttachments,
    archiveJobDecisions,
    archiveJobs,
    migrationReplayLogs,
    projects,
    rawMaterials,
    rawMaterialSources,
    sourceMaterials,
    structuredFacts,
    vaultNotes,
    vaultPathAliases,
  } = await import("../db/schema.js");
  const { eq } = await import("drizzle-orm");
  const { app } = await import("../app.js");
  const { setArchiveExtractorForTest } = await import("../agent/agents/archive-extractor.js");
  const { createVaultChatTools } = await import("../agent/tools/chat/registry.js");
  const { setVaultChatResponderForTest } = await import("../agent/agents/vault-chat.js");
  const {
    processArchiveJob,
    takeoverExpiredArchiveJobs,
    getArchiveJob,
    scheduleArchiveWorker,
    subscribeArchiveJobEvents,
    waitForArchiveWorkerIdle,
  } = await import("../vault/archive-jobs.js");
  const { evaluateFts5TrigramCapabilities, rebuildDerivedIndexes } = await import(
    "../vault/derived-index.js"
  );
  const { inspectZipDecompressionBudget, parseUploadedFileBuffer } = await import(
    "../vault/file-parser.js"
  );
  const { resolveStrictEvidenceQuote } = await import("../vault/impact-planner.js");
  const {
    cutoverMigratedPair,
    migrateLegacyPair,
    rollbackMigratedPair,
    setVaultWriteFrozen,
    verifyMigrationGate,
  } = await import("../vault/migration-service.js");
  const { getProjectCurrentRevisionId } = await import("../vault/publish-service.js");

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

  const assertNoSecretInDb = (secret: string, label: string) => {
    const tables = [
      "archive_jobs",
      "archive_job_events",
      "archive_job_attachments",
      "archive_job_decisions",
      "migration_replay_logs",
    ];
    for (const table of tables) {
      const rows = sqlite.prepare(`SELECT * FROM ${table}`).all();
      assert.equal(
        JSON.stringify(rows).includes(secret),
        false,
        `${label} 不应在表 ${table} 中泄露密钥`,
      );
    }
  };

  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed += 1;
    console.log(`[PASS] ${name}`);
  };

  try {
    const p1Res = await reqJson("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "青岚泵站", code: "QL-01", ownerOrg: "青岚泵站管理处" }),
    });
    assert.equal(p1Res.status, 201);
    const proj1Id = (p1Res.json as { project: { id: string } }).project.id;

    const p2Res = await reqJson("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "松江闸站", code: "SJ-02", ownerOrg: "松江水利站" }),
    });
    assert.equal(p2Res.status, 201);
    const proj2Id = (p2Res.json as { project: { id: string } }).project.id;

    let reusedTxtMatId = "";
    let xlsxMatId = "";
    let txtBufferGlobal = Buffer.alloc(0);
    let primaryTaskId = "";

    await check("KV-05a 多附件解析、ZIP预算拦截、补充说明隔离、哈希复用与选择性重试", async () => {
      const bombZip = buildSingleEntryZip("word/document.xml", Buffer.alloc(2 * 1024 * 1024, 65));
      assert.throws(
        () => inspectZipDecompressionBudget(bombZip, { maxUncompressedBytes: 512 * 1024 }),
        /预算|压缩比/,
      );

      const xlsBuf = buildWorkbookBuffer("xls");
      const parsedXls = await parseUploadedFileBuffer({ fileName: "legacy.xls", buffer: xlsBuf });
      assert.ok(parsedXls.content.includes("进水口1号"));
      assert.ok((parsedXls.coordinateMap?.cells?.length ?? 0) > 0);

      const csvBuf = Buffer.from("测点,读数\n泵井A,12米\n", "utf8");
      const parsedCsv = await parseUploadedFileBuffer({ fileName: "data.csv", buffer: csvBuf });
      assert.ok(parsedCsv.content.includes("泵井A"));

      const xlsxBuf = buildWorkbookBuffer("xlsx");
      txtBufferGlobal = Buffer.from(
        "2026-05-01 09:15 陈工（陈建国）：青岚泵站 QL-01 进水口实测水深 12 米。\n2026-05-01 09:18 陈工：暂按此参数评估清淤抓斗。\n",
        "utf8",
      );
      const corruptDocx = Buffer.from("NOT-A-VALID-DOCX-FILE", "utf8");

      const fd = new FormData();
      fd.append("supplementNote", "仅作归属提示：陈工下午补发");
      fd.append(
        "files",
        new File([new Uint8Array(xlsxBuf)], "现场实测.xlsx", {
          type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        }),
      );
      fd.append(
        "files",
        new File([new Uint8Array(txtBufferGlobal)], "陈工记录.txt", { type: "text/plain" }),
      );
      fd.append(
        "files",
        new File([new Uint8Array(corruptDocx)], "损坏纪要.docx", {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        }),
      );

      const subRes = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        body: fd,
      });
      assert.equal(subRes.status, 202);
      const taskId = (subRes.json as { taskId: string }).taskId;
      primaryTaskId = taskId;

      const jobAfterParse = await processArchiveJob(taskId);
      assert.equal(jobAfterParse?.status, "waiting");
      assert.equal(jobAfterParse?.waitingReason, "attachment_parse_failed");
      assert.equal(jobAfterParse?.supplementNote, "仅作归属提示：陈工下午补发");

      const mats = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, proj1Id))
        .all();
      assert.equal(
        mats.some((m) => m.content.includes("仅作归属提示")),
        false,
        "补充说明不得混入原件材料表",
      );
      const raws = db.select().from(rawMaterials).where(eq(rawMaterials.projectId, proj1Id)).all();
      assert.equal(raws.length, 2);

      const atts = db
        .select()
        .from(archiveJobAttachments)
        .where(eq(archiveJobAttachments.taskId, taskId))
        .all();
      assert.equal(atts.length, 4);
      const supplementAtts = atts.filter((a) => a.sourceKind === "supplement");
      const evidenceAtts = atts.filter((a) => a.sourceKind === "evidence");
      assert.equal(supplementAtts.length, 1);
      assert.equal(evidenceAtts.length, 3);
      const parsedAtts = evidenceAtts.filter((a) => a.status === "parsed");
      const failedAtts = evidenceAtts.filter((a) => a.status === "failed");
      assert.equal(parsedAtts.length, 2);
      assert.equal(failedAtts.length, 1);

      const txtAtt = parsedAtts.find((a) => a.fileName === "陈工记录.txt");
      const xlsxAtt = parsedAtts.find((a) => a.fileName === "现场实测.xlsx");
      assert.ok(txtAtt?.materialId);
      assert.ok(xlsxAtt?.materialId);
      reusedTxtMatId = txtAtt.materialId;
      xlsxMatId = xlsxAtt.materialId;
      const parsedAtBefore = txtAtt.updatedAt;

      let seenSupplement: string | null | undefined = null;
      let seenMaterialsCount = 0;
      setArchiveExtractorForTest(async (input) => {
        seenSupplement = input.supplementNote;
        seenMaterialsCount = input.materials?.length ?? 0;
        const targetMat = input.materials?.find((m) => m.id === reusedTxtMatId) ?? input.material;
        return {
          modelName: "mock-kv05a",
          modelCalls: 1,
          traceEvents: [],
          output: makeFactOutput({
            materialId: targetMat.id,
            materialTitle: targetMat.title,
            quote: "青岚泵站 QL-01 进水口实测水深 12 米。",
            subject: "进水口",
            predicate: "实测水深",
            value: "12 米",
            title: "进水口实测水深 12 米",
            statement: "陈工实测青岚泵站进水口水深 12 米。",
            validFrom: "2026-05-01",
            person: {
              name: "陈工",
              aliases: ["陈建国", "老陈"],
              org: "青岚泵站管理处",
              roleType: "owner_ops",
            },
            speaker: "陈工",
            timestamp: "09:15",
          }),
        };
      });

      const retryRes = await reqJson(`/api/projects/${proj1Id}/archive-jobs/${taskId}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skipFailedAttachments: true }),
      });
      assert.equal(retryRes.status, 202);

      const doneJob = await processArchiveJob(taskId);
      assert.equal(doneJob?.status, "succeeded");
      assert.equal(seenSupplement, "仅作归属提示：陈工下午补发");
      assert.equal(seenMaterialsCount, 2);

      const txtAttAfter = db
        .select()
        .from(archiveJobAttachments)
        .where(eq(archiveJobAttachments.id, txtAtt.id))
        .get();
      assert.equal(txtAttAfter?.updatedAt, parsedAtBefore, "已解析附件重试时应直接复用");

      const fdDup = new FormData();
      fdDup.append(
        "files",
        new File([new Uint8Array(txtBufferGlobal)], "陈工记录-副本.txt", { type: "text/plain" }),
      );
      const dupRes = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        body: fdDup,
      });
      assert.equal(dupRes.status, 202);
      const dupTaskId = (dupRes.json as { taskId: string }).taskId;
      await processArchiveJob(dupTaskId);
      const dupAtt = db
        .select()
        .from(archiveJobAttachments)
        .where(eq(archiveJobAttachments.taskId, dupTaskId))
        .get();
      assert.equal(dupAtt?.status, "reused");
      const rmsRows = db
        .select()
        .from(rawMaterialSources)
        .where(eq(rawMaterialSources.materialId, reusedTxtMatId))
        .all();
      assert.equal(rmsRows.length, 2);
    });

    await check("KV-05b 鉴权挂起零重试、瞬态429退避与密钥脱敏", async () => {
      const subMissing = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "缺省密钥测试原话：进水口水深 12 米。" }),
      });
      assert.equal(subMissing.status, 202);
      const missingTaskId = (subMissing.json as { taskId: string }).taskId;
      setArchiveExtractorForTest(null);
      const missingJob = await processArchiveJob(missingTaskId);
      assert.equal(missingJob?.status, "waiting");
      assert.equal(missingJob?.waitingReason, "missing_api_key");
      assert.equal(missingJob?.modelCalls, 0);

      const authSecret = "sk-live-secret-token-99999";
      const subAuth = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "鉴权失败测试原话：闸槽宽度 3.2 米。" }),
      });
      const authTaskId = (subAuth.json as { taskId: string }).taskId;
      let authCalls = 0;
      setArchiveExtractorForTest(async () => {
        authCalls += 1;
        const err = Object.assign(new Error(`401 Unauthorized: Bearer ${authSecret}`), {
          statusCode: 401,
        });
        throw err;
      });
      const authJob = await processArchiveJob(authTaskId);
      assert.equal(authJob?.status, "waiting");
      assert.equal(authJob?.waitingReason, "invalid_api_key");
      assert.equal(authCalls, 1);
      assert.equal(authJob?.nextRunAt, null);
      assert.equal(authJob?.errorMessage?.includes(authSecret) ?? false, false);
      assertNoSecretInDb(authSecret, "401鉴权异常");

      const transientSecret = "sk-transient-only-88888";
      setArchiveExtractorForTest(async (input) => ({
        modelName: "mock-resume",
        modelCalls: 1,
        traceEvents: [],
        output: makeFactOutput({
          materialId: input.material.id,
          materialTitle: input.material.title,
          quote: "闸槽宽度 3.2 米。",
          subject: "闸槽",
          predicate: "宽度",
          value: "3.2 米",
          title: "闸槽宽度 3.2 米",
          statement: "现场确认闸槽宽度 3.2 米。",
        }),
      }));
      const resumeRes = await reqJson(
        `/api/projects/${proj1Id}/archive-jobs/${authTaskId}/resume`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ llmOverride: { apiKey: transientSecret, model: "mock" } }),
        },
      );
      assert.equal(resumeRes.status, 202);
      const resumedDone = await processArchiveJob(authTaskId);
      assert.equal(resumedDone?.status, "succeeded");
      assertNoSecretInDb(transientSecret, "resume临时密钥");

      const sub429 = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "瞬态限流测试原话：拦污栅间距 40 毫米。",
          maxAttempts: 3,
        }),
      });
      const rateTaskId = (sub429.json as { taskId: string }).taskId;
      let rateCalls = 0;
      setArchiveExtractorForTest(async (input) => {
        rateCalls += 1;
        if (rateCalls === 1) {
          throw Object.assign(new Error("429 Too Many Requests"), { statusCode: 429 });
        }
        return {
          modelName: "mock-429-recovered",
          modelCalls: 1,
          traceEvents: [],
          output: makeFactOutput({
            materialId: input.material.id,
            materialTitle: input.material.title,
            quote: "拦污栅间距 40 毫米。",
            subject: "拦污栅",
            predicate: "间距",
            value: "40 毫米",
            title: "拦污栅间距 40 毫米",
            statement: "现场确认拦污栅间距 40 毫米。",
          }),
        };
      });
      const firstTry = await processArchiveJob(rateTaskId);
      assert.equal(firstTry?.status, "queued");
      assert.equal(firstTry?.attempts, 1);
      assert.ok((firstTry?.nextRunAt ?? 0) > Date.now());
      let successes = 0;
      let unsubscribe: (() => void) | undefined;
      let timeout: NodeJS.Timeout | undefined;
      try {
        await new Promise<void>((resolve, reject) => {
          unsubscribe = subscribeArchiveJobEvents(rateTaskId, (event) => {
            if (event.eventType === "succeeded") {
              successes++;
              resolve();
            }
          });
          timeout = setTimeout(() => reject(new Error("归档队列未按时重试")), 5000);
          scheduleArchiveWorker();
        });
        await waitForArchiveWorkerIdle();
      } finally {
        clearTimeout(timeout);
        unsubscribe?.();
      }
      const secondTry = getArchiveJob(proj1Id, rateTaskId);
      assert.equal(secondTry?.status, "succeeded");
      assert.equal(secondTry?.attempts, 2);
      assert.equal(successes, 1);
      assert.equal(rateCalls, 2);
    });

    await check("KV-05c 租约过期接管复用检查点与取消语义保护", async () => {
      const subLease = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "租约接管测试：进水口坡度 1:2.5。" }),
      });
      const { taskId: leaseTaskId, materialId: leaseMatId } = subLease.json as {
        taskId: string;
        materialId: string;
      };
      const leaseMat = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.id, leaseMatId))
        .get();
      assert.ok(leaseMat);
      const savedOutput = makeFactOutput({
        materialId: leaseMat.id,
        materialTitle: leaseMat.title,
        quote: "进水口坡度 1:2.5。",
        subject: "进水口坡度",
        predicate: "比值",
        value: "1:2.5",
        title: "进水口坡度 1:2.5",
        statement: "租约恢复发布：进水口坡度 1:2.5。",
      });
      const leaseJobRow = db
        .select()
        .from(archiveJobs)
        .where(eq(archiveJobs.id, leaseTaskId))
        .get();
      assert.ok(leaseJobRow);
      db.update(archiveJobs)
        .set({
          status: "planning",
          leaseExpiresAt: Date.now() - 5000,
          checkpointStage: "planning",
          checkpointDataJson: {
            inputFingerprint: leaseJobRow.inputFingerprint,
            extracted: savedOutput,
            modelName: "mock-checkpoint",
          },
        })
        .where(eq(archiveJobs.id, leaseTaskId))
        .run();

      let extraCalls = 0;
      setArchiveExtractorForTest(async () => {
        extraCalls += 1;
        throw new Error("should not call extractor when checkpoint exists");
      });
      const takeover = await takeoverExpiredArchiveJobs();
      assert.ok(takeover.takenOverTaskIds.includes(leaseTaskId));
      assert.equal(extraCalls, 0);
      const leaseDone = db.select().from(archiveJobs).where(eq(archiveJobs.id, leaseTaskId)).get();
      assert.equal(leaseDone?.status, "succeeded");

      const cancelSucceeded = await reqJson(
        `/api/projects/${proj1Id}/archive-jobs/${primaryTaskId}/cancel`,
        { method: "POST" },
      );
      assert.equal(cancelSucceeded.status, 200);
      assert.equal((cancelSucceeded.json as { alreadyCompleted?: boolean }).alreadyCompleted, true);
      const primaryStillDone = db
        .select()
        .from(archiveJobs)
        .where(eq(archiveJobs.id, primaryTaskId))
        .get();
      assert.equal(primaryStillDone?.status, "succeeded");

      const subCancel = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "待取消测试材料：临时数据 999。" }),
      });
      const { taskId: cancelTaskId, materialId: cancelMatId } = subCancel.json as {
        taskId: string;
        materialId: string;
      };
      setArchiveExtractorForTest(null);
      await processArchiveJob(cancelTaskId);
      const cancelWait = await reqJson(
        `/api/projects/${proj1Id}/archive-jobs/${cancelTaskId}/cancel`,
        { method: "POST" },
      );
      assert.equal(cancelWait.status, 200);
      const cancelRow = db.select().from(archiveJobs).where(eq(archiveJobs.id, cancelTaskId)).get();
      assert.equal(cancelRow?.status, "cancelled");
      const orphanMat = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.id, cancelMatId))
        .get();
      assert.equal(orphanMat, undefined);
    });

    await check("KV-06a FTS5 trigram能力检测与5层作用域检索（含2字中文与动态别名）", async () => {
      const cap = evaluateFts5TrigramCapabilities();
      assert.equal(cap.fts5Available, true);
      assert.equal(cap.trigramAvailable, true);

      for (const q of ["进水口实测", "QL-01", "陈工", "陈建国"]) {
        const s1 = await reqJson(
          `/api/vault/search?projectId=${encodeURIComponent(proj1Id)}&q=${encodeURIComponent(q)}`,
        );
        assert.equal(s1.status, 200);
        assert.ok((s1.json as { hits: unknown[] }).hits.length > 0, `项目1内搜索「${q}」应有命中`);
        const s2 = await reqJson(
          `/api/vault/search?projectId=${encodeURIComponent(proj2Id)}&q=${encodeURIComponent(q)}`,
        );
        assert.equal(s2.status, 200);
        assert.equal(
          (s2.json as { hits: unknown[] }).hits.length,
          0,
          `项目2内搜索「${q}」不得泄露项目1结果`,
        );
      }
    });

    await check("KV-06b no-op / link-only / update 替代链决策", async () => {
      const revBeforeNoop = getProjectCurrentRevisionId(proj1Id);
      const subNoop = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "重复归档：青岚泵站 QL-01 进水口实测水深 12 米。",
        }),
      });
      const noopTaskId = (subNoop.json as { taskId: string }).taskId;
      setArchiveExtractorForTest(async () => ({
        modelName: "mock-noop",
        modelCalls: 1,
        traceEvents: [],
        output: makeFactOutput({
          materialId: reusedTxtMatId,
          materialTitle: "陈工记录.txt",
          quote: "青岚泵站 QL-01 进水口实测水深 12 米。",
          subject: "进水口",
          predicate: "实测水深",
          value: "12 米",
          title: "进水口实测水深 12 米",
          statement: "陈工实测青岚泵站进水口水深 12 米。",
        }),
      }));
      const noopJob = await processArchiveJob(noopTaskId);
      assert.equal(noopJob?.status, "succeeded");
      assert.equal(noopJob?.impactPlan?.overallDecision, "no-op");
      assert.equal(getProjectCurrentRevisionId(proj1Id), revBeforeNoop);
      const noopDec = db
        .select()
        .from(archiveJobDecisions)
        .where(eq(archiveJobDecisions.taskId, noopTaskId))
        .get();
      assert.equal(noopDec?.decision, "no-op");

      const factsNoteBefore = db
        .select()
        .from(vaultNotes)
        .where(eq(vaultNotes.projectId, proj1Id))
        .all()
        .find((n) => n.moduleKey === "facts");
      assert.ok(factsNoteBefore);
      const hashBeforeLink = factsNoteBefore.contentHash;
      const revBeforeLink = getProjectCurrentRevisionId(proj1Id);

      const subLink = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "复核纪要：再次确认进水口实测水深仍为 12 米。" }),
      });
      const { taskId: linkTaskId, materialId: linkMatId } = subLink.json as {
        taskId: string;
        materialId: string;
      };
      setArchiveExtractorForTest(async (input) => ({
        modelName: "mock-link-only",
        modelCalls: 1,
        traceEvents: [],
        output: makeFactOutput({
          materialId: linkMatId,
          materialTitle: input.material.title,
          quote: "再次确认进水口实测水深仍为 12 米。",
          subject: "进水口",
          predicate: "实测水深",
          value: "12 米",
          title: "进水口实测水深 12 米",
          statement: "复核纪要再次确认 12 米。",
        }),
      }));
      const linkJob = await processArchiveJob(linkTaskId);
      assert.equal(linkJob?.status, "succeeded");
      assert.equal(linkJob?.impactPlan?.overallDecision, "link-only");
      assert.equal(getProjectCurrentRevisionId(proj1Id), revBeforeLink);
      const factsNoteAfter = db
        .select()
        .from(vaultNotes)
        .where(eq(vaultNotes.path, factsNoteBefore.path))
        .get();
      assert.equal(factsNoteAfter?.contentHash, hashBeforeLink);
      const depthFact = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.projectId, proj1Id))
        .all()
        .find((f) => f.subject === "进水口" && f.predicate === "实测水深" && f.value === "12 米");
      assert.ok(depthFact);
      assert.ok(depthFact.evidenceJson.length >= 2);

      const subSup = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "2026-05-03 复测通知：进水口实测水深更新为 12.6 米。" }),
      });
      const { taskId: supTaskId, materialId: supMatId } = subSup.json as {
        taskId: string;
        materialId: string;
      };
      setArchiveExtractorForTest(async (input) => ({
        modelName: "mock-supersede",
        modelCalls: 1,
        traceEvents: [],
        output: makeFactOutput({
          materialId: supMatId,
          materialTitle: input.material.title,
          quote: "进水口实测水深更新为 12.6 米。",
          subject: "进水口",
          predicate: "实测水深",
          value: "12.6 米",
          title: "进水口实测水深 12.6 米",
          statement: "2026-05-03 复测为 12.6 米。",
          resolutionMode: "new_measurement",
          validFrom: "2026-05-03",
        }),
      }));
      const supJob = await processArchiveJob(supTaskId);
      assert.equal(supJob?.status, "succeeded");
      assert.equal(supJob?.impactPlan?.overallDecision, "update");
      const allFacts = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.projectId, proj1Id))
        .all();
      const newFact = allFacts.find((f) => f.value === "12.6 米");
      const oldFact = allFacts.find((f) => f.id === depthFact.id);
      assert.equal(newFact?.supersedesFactId, depthFact.id);
      assert.equal(oldFact?.supersededByFactId, newFact?.id);
      assert.equal(oldFact?.validUntil, "2026-05-03");
    });

    await check("KV-06c defer确认（同名、跨项目拆分、来源冲突、人工锁）与409陈旧基线", async () => {
      const subSame = await reqJson(`/api/projects/${proj2Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "松江闸站 SJ-02，陈工汇报水位 5.2 米。" }),
      });
      const { taskId: sameTaskId, materialId: sameMatId } = subSame.json as {
        taskId: string;
        materialId: string;
      };
      let modelCallsSame = 0;
      setArchiveExtractorForTest(async (input) => {
        modelCallsSame += 1;
        return {
          modelName: "mock-same-name",
          modelCalls: 1,
          traceEvents: [],
          output: makeFactOutput({
            materialId: sameMatId,
            materialTitle: input.material.title,
            quote: "陈工汇报水位 5.2 米。",
            subject: "松江闸站",
            predicate: "水位",
            value: "5.2 米",
            title: "水位 5.2 米",
            statement: "陈工汇报松江闸站水位 5.2 米。",
            person: { name: "陈工", org: "" },
          }),
        };
      });
      const sameJob = await processArchiveJob(sameTaskId);
      assert.equal(sameJob?.status, "waiting");
      assert.equal(sameJob?.pendingConfirmation?.kind, "same_name_person");

      const staleConfirm = await reqJson(
        `/api/projects/${proj2Id}/archive-jobs/${sameTaskId}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedBaseRevisionId: "rev-stale-mismatch",
            action: "select_candidate",
            selectedCandidateId: "create:陈工",
          }),
        },
      );
      assert.equal(staleConfirm.status, 409);

      const okConfirm = await reqJson(
        `/api/projects/${proj2Id}/archive-jobs/${sameTaskId}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedBaseRevisionId: sameJob?.baseRevisionId ?? null,
            action: "select_candidate",
            selectedCandidateId: "create:陈工",
            reason: "不同项目同名人员",
          }),
        },
      );
      assert.equal(okConfirm.status, 200);
      assert.equal(modelCallsSame, 1, "确认阶段不得重复调用模型");
      const p2WaterFact = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.projectId, proj2Id))
        .all()
        .find((f) => f.value === "5.2 米");
      assert.ok(p2WaterFact?.sourcesJson.some((s) => s.kind === "user_confirmation"));

      const subCross = await reqJson(`/api/projects/${proj1Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "青岚泵站涵洞高度 2.8 米；顺便提一下松江闸站 SJ-02 下周检修复查。",
        }),
      });
      const { taskId: crossTaskId, materialId: crossMatId } = subCross.json as {
        taskId: string;
        materialId: string;
      };
      setArchiveExtractorForTest(async (input) => ({
        modelName: "mock-cross",
        modelCalls: 1,
        traceEvents: [],
        output: {
          confidence: "high",
          reason: "混合跨项目内容",
          projectSummary: "混合纪要",
          facts: [
            {
              category: "confirmed_fact",
              subject: "涵洞",
              predicate: "高度",
              value: "2.8 米",
              status: "verified",
              title: "涵洞高度 2.8 米",
              statement: "青岚泵站涵洞高度 2.8 米。",
              severity: "medium",
              relatedPeople: [],
              evidence: [
                {
                  materialId: crossMatId,
                  materialTitle: input.material.title,
                  quote: "青岚泵站涵洞高度 2.8 米",
                },
              ],
            },
            {
              category: "confirmed_fact",
              subject: "松江闸站",
              predicate: "计划",
              value: "下周检修复查",
              status: "verified",
              title: "松江闸站 SJ-02 检修",
              statement: "松江闸站 SJ-02 下周检修复查。",
              severity: "normal",
              relatedPeople: [],
              evidence: [
                {
                  materialId: crossMatId,
                  materialTitle: input.material.title,
                  quote: "松江闸站 SJ-02 下周检修复查",
                },
              ],
            },
          ],
          people: [],
          drafts: [],
        },
      }));
      const crossJob = await processArchiveJob(crossTaskId);
      assert.equal(crossJob?.status, "waiting");
      assert.equal(crossJob?.pendingConfirmation?.kind, "cross_project");

      const splitConfirm = await reqJson(
        `/api/projects/${proj1Id}/archive-jobs/${crossTaskId}/confirm`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedBaseRevisionId: crossJob?.baseRevisionId ?? null,
            action: "split",
            selectedCandidateId: "keep-current-only",
          }),
        },
      );
      assert.equal(splitConfirm.status, 200);
      const p1FactsAfterSplit = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.projectId, proj1Id))
        .all();
      assert.ok(p1FactsAfterSplit.some((f) => f.value === "2.8 米"));
      assert.equal(
        p1FactsAfterSplit.some((f) => f.value === "下周检修复查"),
        false,
      );

      const oldWater = p2WaterFact;
      assert.ok(oldWater);
      const subConflict = await reqJson(`/api/projects/${proj2Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "松江闸站另有记录称水位 5.9 米，存在争议。" }),
      });
      const { taskId: confTaskId, materialId: confMatId } = subConflict.json as {
        taskId: string;
        materialId: string;
      };
      setArchiveExtractorForTest(async (input) => ({
        modelName: "mock-conflict",
        modelCalls: 1,
        traceEvents: [],
        output: makeFactOutput({
          materialId: confMatId,
          materialTitle: input.material.title,
          quote: "水位 5.9 米",
          subject: "松江闸站",
          predicate: "水位",
          value: "5.9 米",
          title: "水位 5.9 米",
          statement: "争议记录称水位 5.9 米。",
          status: "disputed",
          resolutionMode: "conflict",
        }),
      }));
      const confJob = await processArchiveJob(confTaskId);
      assert.equal(confJob?.status, "waiting");
      assert.equal(confJob?.pendingConfirmation?.kind, "source_conflict");
      const confOk = await reqJson(`/api/projects/${proj2Id}/archive-jobs/${confTaskId}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedBaseRevisionId: confJob?.baseRevisionId ?? null,
          action: "select_candidate",
          selectedCandidateId: `override:${oldWater.id}`,
        }),
      });
      assert.equal(confOk.status, 200);
      const newWater = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.projectId, proj2Id))
        .all()
        .find((f) => f.value === "5.9 米");
      assert.equal(newWater?.supersedesFactId, oldWater.id);
      assert.ok(newWater?.sourcesJson.some((s) => s.kind === "user_confirmation"));

      const bgNote = db
        .select()
        .from(vaultNotes)
        .where(eq(vaultNotes.projectId, proj2Id))
        .all()
        .find((n) => n.moduleKey === "background");
      assert.ok(bgNote);
      const patchRes = await reqJson("/api/vault/note", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: proj2Id,
          path: bgNote.path,
          operation: "append_section",
          heading: "人工锁测试",
          newText: "- 人工复核锁定备注",
          reason: "测试人工保护锁",
        }),
      });
      assert.equal(patchRes.status, 200);

      const subLock = await reqJson(`/api/projects/${proj2Id}/archive-jobs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "松江闸站补充：泵体型号 SJ-900。" }),
      });
      const { taskId: lockTaskId, materialId: lockMatId } = subLock.json as {
        taskId: string;
        materialId: string;
      };
      setArchiveExtractorForTest(async (input) => ({
        modelName: "mock-lock",
        modelCalls: 1,
        traceEvents: [],
        output: makeFactOutput({
          materialId: lockMatId,
          materialTitle: input.material.title,
          quote: "泵体型号 SJ-900。",
          subject: "泵体",
          predicate: "型号",
          value: "SJ-900",
          title: "泵体型号 SJ-900",
          statement: "松江闸站泵体型号 SJ-900。",
        }),
      }));
      const lockJob = await processArchiveJob(lockTaskId);
      assert.equal(lockJob?.status, "waiting");
      assert.equal(lockJob?.pendingConfirmation?.kind, "manual_lock");

      const lockOk = await reqJson(`/api/projects/${proj2Id}/archive-jobs/${lockTaskId}/confirm`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedBaseRevisionId: lockJob?.baseRevisionId ?? null,
          action: "confirm",
          reason: "人工确认合入",
        }),
      });
      assert.equal(lockOk.status, 200);
      assert.ok(
        db
          .select()
          .from(structuredFacts)
          .where(eq(structuredFacts.projectId, proj2Id))
          .all()
          .some((f) => f.value === "SJ-900"),
      );
    });

    await check("KV-07a/b 严格证据坐标消歧与只读问答引用校验", async () => {
      const dupText = "第一段确认水深正常。\r\n\r\n第一段确认水深正常。";
      const impRes = await reqJson(`/api/projects/${proj1Id}/materials/import`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "重复句测试材料",
          sourceAuthor: "陈工",
          rawText: dupText,
        }),
      });
      assert.equal(impRes.status, 201);
      const dupMatId = (impRes.json as { materials: Array<{ id: string }> }).materials[0]?.id;
      assert.ok(dupMatId);

      const p1Mats = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, proj1Id))
        .all();
      const matMap = new Map(p1Mats.map((m) => [m.id, m]));

      assert.equal(
        resolveStrictEvidenceQuote(
          {
            materialId: dupMatId,
            materialTitle: "重复句测试材料",
            quote: "第一段确认水深正常。",
            paragraphIndex: 99,
          },
          matMap,
          proj1Id,
        ).ok,
        false,
      );
      const occ0 = resolveStrictEvidenceQuote(
        {
          materialId: dupMatId,
          materialTitle: "重复句测试材料",
          quote: "第一段确认水深正常。",
          occurrenceIndex: 0,
        },
        matMap,
        proj1Id,
      );
      const occ1 = resolveStrictEvidenceQuote(
        {
          materialId: dupMatId,
          materialTitle: "重复句测试材料",
          quote: "第一段确认水深正常。",
          occurrenceIndex: 1,
        },
        matMap,
        proj1Id,
      );
      assert.equal(occ0.ok, true);
      assert.equal(occ1.ok, true);
      if (occ0.ok && occ1.ok) {
        assert.notEqual(occ0.anchor.startOffset, occ1.anchor.startOffset);
        assert.notEqual(occ0.anchor.paragraphIndex, occ1.anchor.paragraphIndex);
        assert.equal(typeof occ0.anchor.rawStartOffset, "number");
        assert.equal(typeof occ0.anchor.rawEndOffset, "number");
        assert.equal(typeof occ1.anchor.rawStartOffset, "number");
        assert.ok((occ1.anchor.rawStartOffset ?? 0) > (occ1.anchor.startOffset ?? 0));
      }

      const excelRes = resolveStrictEvidenceQuote(
        {
          materialId: xlsxMatId,
          materialTitle: "现场实测.xlsx",
          quote: "12 米",
        },
        matMap,
        proj1Id,
      );
      assert.equal(excelRes.ok, true);
      if (excelRes.ok) {
        assert.equal(excelRes.anchor.sheetName, "实测表");
        assert.equal(excelRes.anchor.cellRef, "B2");
        assert.equal(typeof excelRes.anchor.startOffset, "number");
        assert.equal(typeof excelRes.anchor.endOffset, "number");
      }

      assert.equal(
        resolveStrictEvidenceQuote(
          {
            materialId: reusedTxtMatId,
            materialTitle: "陈工记录.txt",
            quote: "青岚泵站 QL-01 进水口实测水深 12 米。",
            timestamp: "23:59",
          },
          matMap,
          proj1Id,
        ).ok,
        false,
      );
      assert.equal(
        resolveStrictEvidenceQuote(
          {
            materialId: xlsxMatId,
            materialTitle: "现场实测.xlsx",
            quote: "12 米",
            cellRef: "Z99",
          },
          matMap,
          proj1Id,
        ).ok,
        false,
      );
      assert.equal(
        resolveStrictEvidenceQuote(
          {
            materialId: dupMatId,
            materialTitle: "重复句测试材料",
            quote: "第一段确认水深正常。",
            startOffset: 2,
            endOffset: 8,
          },
          matMap,
          proj1Id,
        ).ok,
        false,
      );

      const p2Mat = db
        .select()
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, proj2Id))
        .get();
      assert.ok(p2Mat);
      assert.equal(
        resolveStrictEvidenceQuote(
          {
            materialId: p2Mat.id,
            materialTitle: p2Mat.title,
            quote: p2Mat.content.slice(0, 6),
          },
          matMap,
          proj1Id,
        ).ok,
        false,
      );

      const revBeforeChat = getProjectCurrentRevisionId(proj1Id);
      setVaultChatResponderForTest(async () => ({
        content: "目前记录进水口水深 12 米（后续复测 12.6 米）。",
        citations: [
          {
            materialId: reusedTxtMatId,
            materialTitle: "陈工记录.txt",
            quote: "青岚泵站 QL-01 进水口实测水深 12 米。",
          },
          {
            materialId: xlsxMatId,
            materialTitle: "现场实测.xlsx",
            quote: "12 米",
          },
          {
            materialId: reusedTxtMatId,
            materialTitle: "陈工记录.txt",
            quote: "不存在的编造引文内容XYZ",
          },
          {
            materialId: p2Mat.id,
            materialTitle: p2Mat.title,
            quote: p2Mat.content.slice(0, 6),
          },
        ],
      }));

      const chatRes = await app.request(`http://localhost/api/projects/${proj1Id}/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "进水口水深是多少？", mode: "chat" }),
      });
      assert.equal(chatRes.status, 200);
      await chatRes.text();
      setVaultChatResponderForTest(null);

      assert.equal(getProjectCurrentRevisionId(proj1Id), revBeforeChat);
      const msgListRes = await reqJson(`/api/projects/${proj1Id}/chat/messages`);
      assert.equal(msgListRes.status, 200);
      const msgs = (
        msgListRes.json as {
          messages: Array<{ role: string; citations?: Array<{ materialId: string }> }>;
        }
      ).messages;
      const lastAssistant = [...msgs].reverse().find((m) => m.role === "assistant");
      assert.equal(lastAssistant?.citations?.length, 2);

      const p1Row = db.select().from(projects).where(eq(projects.id, proj1Id)).get();
      const p2Note = db.select().from(vaultNotes).where(eq(vaultNotes.projectId, proj2Id)).get();
      assert.ok(p1Row && p2Note);
      const { createSalesDomainTools } = await import("../agent/tools/builder/registry.js");
      const { createArchiveExtractionTools } = await import("../agent/tools/archive/registry.js");
      const context = {
        project: p1Row,
        materials: [],
        onTrace: () => {},
      };
      const builder = createSalesDomainTools({
        ...context,
        state: { policyViolationsIntercepted: 0, draftRevisionAttempts: 0, lastViolations: [] },
      });
      assert.deepEqual(
        builder.map((tool) => tool.name),
        [
          "get_cangting_handbook",
          "list_project_materials",
          "commit_truth_and_stakeholders",
          "commit_tech_and_roadmap",
          "commit_and_verify_drafts",
        ],
      );
      const archive = createArchiveExtractionTools({ ...context, onCommitted: () => {} });
      assert.deepEqual(
        archive.map((tool) => tool.name),
        ["get_cangting_handbook", "read_archive_input", "commit_archive_extraction"],
      );
      const chat = {
        project: p1Row,
        onTrace: () => {},
        onNoteChange: () => {},
        onPeopleChange: () => {},
      };
      const tools = createVaultChatTools({ ...chat, readonlyOnly: true });
      const readNames = [
        "vault_list",
        "vault_search",
        "vault_query_facts",
        "vault_cite_evidence",
        "vault_read",
      ];
      assert.deepEqual(
        tools.map((tool) => tool.name),
        [...readNames, "explainImpact"],
      );
      assert.deepEqual(
        createVaultChatTools(chat).map((tool) => tool.name),
        [...readNames, "explainImpact"],
      );
      assert.deepEqual(
        createVaultChatTools({ ...chat, readonlyOnly: false }).map((tool) => tool.name),
        [...readNames, "vault_patch_note", "vault_record_material_note"],
      );
      const readTool = tools.find((t) => t.name === "vault_read");
      assert.ok(readTool);
      const readResult = (await readTool.execute({ pathOrMaterialId: p2Note.path }, {
        signal: new AbortController().signal,
      } as never)) as { error?: string };
      assert.ok(readResult.error, "vault_read 应拦截跨项目读取");
    });

    await check("KV-08a/b/c 旧库迁移、影子重建失败回滚、写冻结503与切流回滚", async () => {
      const legacyDir = path.join(tmpRoot, "legacy-case");
      const legacyDbPath = path.join(legacyDir, "legacy.db");
      const legacyVaultDir = path.join(legacyDir, "legacy-vault");
      const migratedDbPath = path.join(legacyDir, "migrated.db");
      const migratedVaultDir = path.join(legacyDir, "migrated-vault");
      const backupDir = path.join(legacyDir, "backup");
      const rollbackBackupDir = path.join(legacyDir, "rollback-backup");
      const replayOutputPath = path.join(legacyDir, "pending-replay.json");
      fs.mkdirSync(legacyVaultDir, { recursive: true });

      const legDb = new Database(legacyDbPath);
      ensureTablesOnLegacy(legDb);
      const now = Date.now();
      const projId = "leg-proj-1";
      const matId = "leg-mat-1";
      const bgOldPath = "projects/LG-01/01-项目背景与边界.md";
      const pplOldPath = "projects/LG-01/03-涉及人员.md";

      legDb
        .prepare(
          "INSERT INTO projects (id, name, code, owner_org, current_stage, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(projId, "老河口水厂", "LG-01", "老河口水务", "历史迁移", "历史项目", now, now);
      legDb
        .prepare(
          "INSERT INTO source_materials (id, project_id, type, title, source_author, recorded_at, content, sort_order, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          matId,
          projId,
          "note",
          "老河口历史纪要",
          "王工",
          "2026-01-10",
          "老河口水厂原设计流量为每日 5 万吨。",
          0,
          now,
        );
      legDb
        .prepare(
          "INSERT INTO vault_notes (path, project_id, person_id, category, module_key, title, content, tags, wikilinks, manual_override, version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          bgOldPath,
          projId,
          null,
          "projects",
          "background",
          "01-项目背景与边界",
          "# 老河口背景\n数据库版本内容",
          "[]",
          "[]",
          1,
          2,
          now,
        );
      legDb
        .prepare(
          "INSERT INTO vault_notes (path, project_id, person_id, category, module_key, title, content, tags, wikilinks, manual_override, version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          pplOldPath,
          projId,
          null,
          "projects",
          "people",
          "03-涉及人员",
          "# 涉及人员\n- 王工",
          "[]",
          "[]",
          0,
          1,
          now,
        );
      const bgDiskAbs = path.join(legacyVaultDir, bgOldPath);
      fs.mkdirSync(path.dirname(bgDiskAbs), { recursive: true });
      fs.writeFileSync(bgDiskAbs, "# 老河口背景\n磁盘手工修改版本", "utf8");
      const pplDiskAbs = path.join(legacyVaultDir, pplOldPath);
      fs.writeFileSync(pplDiskAbs, "# 涉及人员\n- 王工", "utf8");

      legDb
        .prepare(
          "INSERT INTO vault_revisions (id, note_path, author, reason, previous_content, next_content, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run("vrev-leg-1", bgOldPath, "user", "历史修订", "旧", "新", now);

      legDb
        .prepare(
          "INSERT INTO people_profiles (id, slug, name, aliases, org, role_type, stance, core_concerns, redlines, must_not_mention, linked_projects, note_path, has_unread_update, unread_summary, last_updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "leg-person-1",
          "wang-gong",
          "王工",
          "[]",
          "老河口水务",
          "owner_ops",
          "务实",
          "[]",
          "[]",
          "[]",
          JSON.stringify([
            {
              projectId: projId,
              projectCode: "LG-01",
              projectName: "老河口水厂",
              relationLabel: "总工",
              isCrossProject: false,
            },
          ]),
          "people/wang-gong.md",
          1,
          "待阅读",
          now,
        );

      const snapshot: KnowledgeVault = {
        truthReconciliation: {
          summary: "历史迁移摘要",
          projectStage: "历史迁移",
          budgetStatus: "待核",
          timelineOverview: "待核",
          conflicts: [
            {
              id: "cf-quoted",
              field: "设计流量",
              oldValue: "4万吨",
              newValue: "5万吨",
              severity: "high",
              explanation: "原设计流量为每日 5 万吨。",
              evidence: [
                {
                  materialId: matId,
                  materialTitle: "老河口历史纪要",
                  quote: "原设计流量为每日 5 万吨。",
                },
              ],
            },
          ],
          crossProjectNoise: [],
        },
        stakeholderProtocol: {
          stakeholders: [],
          communicationRedlines: [
            {
              id: "rl-unquoted",
              targetAudience: "owner",
              rule: "不得承诺未经测试的能耗指标",
              mustNotMention: ["未经测试的能耗"],
              mustDo: ["仅引用实测数据"],
              reason: "历史口径红线",
              severity: "high",
              evidence: [],
            },
          ],
        },
        techBoundary: {
          asrCorrections: [],
          capabilityItems: [],
          missingParameters: [],
        },
        actionRoadmap: {
          actions: [],
        },
        isolatedDrafts: {
          drafts: [],
        },
      };
      legDb
        .prepare(
          "INSERT INTO agent_runs (id, project_id, status, model_name, vault_snapshot, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .run("run-leg-1", projId, "completed", "legacy-mock", JSON.stringify(snapshot), now);
      legDb.close();

      const mig1 = await migrateLegacyPair({
        sourceDbPath: legacyDbPath,
        sourceVaultDir: legacyVaultDir,
        targetDbPath: migratedDbPath,
        targetVaultDir: migratedVaultDir,
        backupDir,
      });
      assert.equal(mig1.ok, true);
      assert.equal(mig1.idempotentSkip, false);
      assert.ok(fs.existsSync(mig1.backupManifestPath));
      assert.equal(mig1.projectsCount, 1);
      assert.equal(mig1.historicalExtractsCreated, 1);
      assert.equal(mig1.conflictsDetected, 1);
      assert.equal(mig1.pathAliasesCreated, 2);
      assert.equal(mig1.excerptsMarked, 1);
      assert.equal(mig1.factsMigratedVerified, 1);
      assert.equal(mig1.factsDowngradedPending, 1);
      assert.equal(mig1.readCursorsCreated, 1);
      assert.ok(mig1.indexGeneration >= 1);

      const migDb = new Database(migratedDbPath, { readonly: true });
      const rawLeg = migDb
        .prepare("SELECT is_historical_extract FROM raw_materials WHERE material_id = ?")
        .get(matId) as { is_historical_extract: number };
      assert.equal(rawLeg.is_historical_extract, 1);
      const revLeg = migDb
        .prepare("SELECT excerpt_only FROM vault_revisions WHERE id = 'vrev-leg-1'")
        .get() as { excerpt_only: number };
      assert.equal(revLeg.excerpt_only, 1);
      const bgLeg = migDb
        .prepare("SELECT manual_override FROM vault_notes WHERE path = ?")
        .get(bgOldPath) as { manual_override: number };
      assert.equal(bgLeg.manual_override, 1);
      const factRows = migDb
        .prepare("SELECT category, status FROM structured_facts WHERE project_id = ?")
        .all(projId) as Array<{ category: string; status: string }>;
      assert.equal(factRows.find((f) => f.category === "conflict_ruling")?.status, "verified");
      assert.equal(factRows.find((f) => f.category === "redline_rule")?.status, "pending");
      migDb.close();

      const mig2 = await migrateLegacyPair({
        sourceDbPath: legacyDbPath,
        sourceVaultDir: legacyVaultDir,
        targetDbPath: migratedDbPath,
        targetVaultDir: migratedVaultDir,
        backupDir,
      });
      assert.equal(mig2.idempotentSkip, true);

      const gate = verifyMigrationGate({
        targetDbPath: migratedDbPath,
        targetVaultDir: migratedVaultDir,
      });
      assert.equal(gate.ok, true);

      const p1Bg = db
        .select()
        .from(vaultNotes)
        .where(eq(vaultNotes.projectId, proj1Id))
        .all()
        .find((n) => n.moduleKey === "background");
      assert.ok(p1Bg);
      const legacyAlias = p1Bg.path.replace("01-项目背景与能力边界.md", "01-项目背景与边界.md");
      db.insert(vaultPathAliases)
        .values({
          aliasPath: legacyAlias,
          canonicalPath: p1Bg.path,
          projectId: proj1Id,
          createdAt: Date.now(),
        })
        .onConflictDoNothing()
        .run();
      const aliasRes = await reqJson(`/api/vault/note?path=${encodeURIComponent(legacyAlias)}`);
      assert.equal(aliasRes.status, 200);
      assert.equal((aliasRes.json as { note: { path: string } }).note.path, p1Bg.path);

      const failRebuild = rebuildDerivedIndexes({ injectVerifyFailure: true });
      assert.equal(failRebuild.ok, false);
      assert.equal(failRebuild.switched, false);
      const searchAfterFail = await reqJson(
        `/api/vault/search?projectId=${encodeURIComponent(proj1Id)}&q=${encodeURIComponent("陈工")}`,
      );
      assert.ok((searchAfterFail.json as { hits: unknown[] }).hits.length > 0);

      const freezeSecret = "sk-freeze-secret-77777";
      setVaultWriteFrozen(true, "cutover_test");
      try {
        const blockedRes = await reqJson("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "冻结测试", code: "FZ-01", note: freezeSecret }),
        });
        assert.equal(blockedRes.status, 503);
      } finally {
        setVaultWriteFrozen(false, "done");
      }
      const replayRows = db.select().from(migrationReplayLogs).all();
      assert.ok(replayRows.length >= 1);
      assertNoSecretInDb(freezeSecret, "写冻结拦截日志");

      const liveDbPath = path.join(legacyDir, "live.db");
      const liveVaultDir = path.join(legacyDir, "live-vault");
      fs.copyFileSync(legacyDbPath, liveDbPath);
      fs.cpSync(legacyVaultDir, liveVaultDir, { recursive: true });
      const cutRes = cutoverMigratedPair({
        liveDbPath,
        liveVaultDir,
        migratedDbPath,
        migratedVaultDir,
        rollbackBackupDir,
      });
      assert.equal(cutRes.ok, true);
      const rbRes = rollbackMigratedPair({
        liveDbPath,
        liveVaultDir,
        rollbackDbPath: cutRes.rollbackDbPath,
        rollbackVaultDir: cutRes.rollbackVaultDir,
        pendingReplayOutputPath: replayOutputPath,
      });
      assert.equal(rbRes.ok, true);
      assert.ok(fs.existsSync(replayOutputPath));
      const restoredDb = new Database(liveDbPath, { readonly: true });
      const restoredProj = restoredDb
        .prepare("SELECT name FROM projects WHERE id = ?")
        .get(projId) as { name: string };
      restoredDb.close();
      assert.equal(restoredProj.name, "老河口水厂");
    });

    console.log(`\nALL ${passed} KV-05..KV-08 CHECKS PASSED`);
  } finally {
    setArchiveExtractorForTest(null);
    setVaultChatResponderForTest(null);
    setVaultWriteFrozen(false, "cleanup");
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

function ensureTablesOnLegacy(legDb: Database.Database): void {
  legDb.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL DEFAULT '',
      owner_org TEXT NOT NULL DEFAULT '',
      current_stage TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE source_materials (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      source_author TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      content TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE vault_notes (
      path TEXT PRIMARY KEY,
      project_id TEXT,
      person_id TEXT,
      category TEXT NOT NULL,
      module_key TEXT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      wikilinks TEXT NOT NULL DEFAULT '[]',
      manual_override INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE vault_revisions (
      id TEXT PRIMARY KEY,
      note_path TEXT NOT NULL,
      author TEXT NOT NULL,
      reason TEXT NOT NULL,
      previous_content TEXT NOT NULL,
      next_content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE people_profiles (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '[]',
      org TEXT NOT NULL DEFAULT '',
      role_type TEXT NOT NULL,
      stance TEXT NOT NULL DEFAULT '',
      core_concerns TEXT NOT NULL DEFAULT '[]',
      redlines TEXT NOT NULL DEFAULT '[]',
      must_not_mention TEXT NOT NULL DEFAULT '[]',
      linked_projects TEXT NOT NULL DEFAULT '[]',
      note_path TEXT NOT NULL,
      has_unread_update INTEGER NOT NULL DEFAULT 0,
      unread_summary TEXT NOT NULL DEFAULT '',
      last_updated_at INTEGER NOT NULL
    );
    CREATE TABLE agent_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      status TEXT NOT NULL,
      model_name TEXT NOT NULL DEFAULT '',
      vault_snapshot TEXT,
      created_at INTEGER NOT NULL
    );
  `);
}

main().catch((err) => {
  console.error("[FAIL] kv-batch2:", err);
  process.exit(1);
});

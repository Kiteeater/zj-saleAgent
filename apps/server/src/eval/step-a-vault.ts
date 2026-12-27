import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import zlib from "node:zlib";
import { asc, eq } from "drizzle-orm";
import { app } from "../app.js";
import { db, getVaultDir } from "../db/index.js";
import { peopleProfiles, sourceMaterials, vaultRevisions } from "../db/schema.js";
import { SCENE_C_INITIAL_VAULT, SCENE_C_PROJECT } from "../db/seed-data.js";
import { seedSceneC } from "../db/seed.js";
import { parseRawTextImport, parseUploadedFileBuffer } from "../vault/file-parser.js";
import { buildDeterministicFactsWithAnchors } from "../vault/vault-manager.js";

const require = createRequire(import.meta.url);
const XLSX = require("xlsx") as typeof import("xlsx");

interface StepATestResult {
  id: string;
  description: string;
  passed: boolean;
  detail: string;
}

/**
 * Minimal pure-Node stored ZIP builder (compression method 0) using Node 22 built-in zlib.crc32.
 * Used to synthesize a valid .docx fixture in memory without any external zip dependency.
 */
function buildStoredZip(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, "utf8");
    const dataBuf = Buffer.from(file.content, "utf8");
    const crc = zlib.crc32(dataBuf) >>> 0;

    // Local file header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(0, 8); // method: stored
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra length
    localParts.push(localHeader, nameBuf, dataBuf);

    // Central directory header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0, 8); // flags
    centralHeader.writeUInt16LE(0, 10); // method: stored
    centralHeader.writeUInt16LE(0, 12); // mod time
    centralHeader.writeUInt16LE(0, 14); // mod date
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra length
    centralHeader.writeUInt16LE(0, 32); // comment length
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function buildMinimalDocxBuffer(paragraphs: string[]): Buffer {
  const bodyXml = paragraphs
    .map(
      (p) =>
        `<w:p><w:r><w:t>${p.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</w:t></w:r></w:p>`,
    )
    .join("");

  return buildStoredZip([
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    },
    {
      name: "word/document.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${bodyXml}</w:body>
</w:document>`,
    },
  ]);
}

function buildSampleXlsxBuffer(): Buffer {
  const wb = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["接缝编号", "上次年份", "是否标点位", "备注"],
    ["JF-01", "2024", "是", "迎水面左侧"],
    ["JF-02", "2024", "否", "需资料室对照"],
  ]);
  XLSX.utils.book_append_sheet(wb, sheet, "历史接缝点位");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export async function runStepAVaultSuite(): Promise<boolean> {
  const results: StepATestResult[] = [];
  const check = (id: string, description: string, passed: boolean, detail: string) => {
    results.push({ id, description, passed, detail });
  };

  seedSceneC(true);

  try {
    // 1. Parser: raw text metadata inference
    const rawParsed = parseRawTextImport({
      knownAliases: db
        .select({ canonical: peopleProfiles.name, aliases: peopleProfiles.aliases })
        .from(peopleProfiles)
        .all(),
      rawText:
        "12月23日 09:40 吕师傅：小林，刚量了下进水口水深12米\n12月23日 09:42 贺工：顺便看下望桐桥7号墩表格",
    });
    check(
      "parser-raw-meta",
      "纯文本导入自动识别聊天类型、人物（吕师傅/贺旭）与跨项目提示（望桐）",
      rawParsed.inferredType === "wechat_chat" &&
        rawParsed.detectedPeople.includes("吕师傅") &&
        rawParsed.detectedPeople.includes("贺旭") &&
        rawParsed.crossProjectHints.some((h) => h.includes("望桐")),
      `type=${rawParsed.inferredType} people=${rawParsed.detectedPeople.join(",")} cross=${rawParsed.crossProjectHints.join(",")}`,
    );

    // 2. Parser: .xlsx buffer -> Markdown table
    const xlsxBuf = buildSampleXlsxBuffer();
    const xlsxParsed = await parseUploadedFileBuffer({
      fileName: "接缝点位统计.xlsx",
      buffer: xlsxBuf,
    });
    check(
      "parser-xlsx",
      ".xlsx 表格解析为 Markdown 表格且识别为 table_data",
      xlsxParsed.inferredType === "table_data" &&
        xlsxParsed.content.includes("### 工作表：历史接缝点位") &&
        xlsxParsed.content.includes("| JF-01 | 2024 | 是 | 迎水面左侧 |"),
      `type=${xlsxParsed.inferredType} chars=${xlsxParsed.charCount}`,
    );

    // 3. Parser: .csv buffer -> Markdown table
    const csvBuf = Buffer.from("编号,水深(米),备注\nZK-1,12,拦污栅外侧\n", "utf8");
    const csvParsed = await parseUploadedFileBuffer({
      fileName: "水深测量.csv",
      buffer: csvBuf,
    });
    check(
      "parser-csv",
      ".csv 解析为 Markdown 表格且识别为 table_data",
      csvParsed.inferredType === "table_data" && csvParsed.content.includes("拦污栅外侧"),
      `type=${csvParsed.inferredType} chars=${csvParsed.charCount}`,
    );

    // 4. Parser: .docx binary buffer via mammoth
    const docxBuf = buildMinimalDocxBuffer(["12月23日 吕师傅：进水口水深实测12米，缠绕的是旧渔网"]);
    const docxParsed = await parseUploadedFileBuffer({
      fileName: "吕师傅补充录音.docx",
      buffer: docxBuf,
    });
    check(
      "parser-docx",
      ".docx 二进制文档经 mammoth 提取中文正文并识别吕师傅",
      docxParsed.content.includes("进水口水深实测12米") &&
        docxParsed.content.includes("旧渔网") &&
        docxParsed.detectedPeople.includes("吕师傅"),
      `type=${docxParsed.inferredType} people=${docxParsed.detectedPeople.join(",")} text=${docxParsed.content}`,
    );

    // 5. Obsidian physical Vault files & wikilinks on disk
    const vaultRoot = getVaultDir();
    const requiredFiles = [
      "_rules/cangting-s2-handbook.md",
      "people/qiu-zhuren.md",
      "people/lv-shifu.md",
      "people/he-xu.md",
      "people/lin-ke.md",
      "projects/CT-26114-yanhu/01-项目背景与边界.md",
      "projects/CT-26114-yanhu/02-项目进展与快照.md",
      "projects/CT-26114-yanhu/03-涉及人员.md",
      "projects/CT-26114-yanhu/04-对话历史与事实索引.md",
    ];
    const missingFiles = requiredFiles.filter((rel) => !fs.existsSync(path.join(vaultRoot, rel)));
    const peopleNoteText = fs.existsSync(
      path.join(vaultRoot, "projects/CT-26114-yanhu/03-涉及人员.md"),
    )
      ? fs.readFileSync(path.join(vaultRoot, "projects/CT-26114-yanhu/03-涉及人员.md"), "utf8")
      : "";
    const hasWikilinks =
      peopleNoteText.includes("[[邱主任]]") &&
      peopleNoteText.includes("[[吕师傅]]") &&
      peopleNoteText.includes("[[贺旭]]");
    check(
      "vault-disk-files",
      "Obsidian Vault 物理 Markdown 文件全部落盘且包含 [[人物]] 双向链接",
      missingFiles.length === 0 && hasWikilinks,
      missingFiles.length === 0
        ? `已验证 ${requiredFiles.length} 个 .md 文件及双向链接`
        : `缺失文件：${missingFiles.join(", ")}`,
    );

    // 6. 100% deterministic fact-to-dialogue exact offset anchoring
    const seedMaterials = db
      .select()
      .from(sourceMaterials)
      .where(eq(sourceMaterials.projectId, SCENE_C_PROJECT.id))
      .orderBy(asc(sourceMaterials.sortOrder))
      .all();
    const facts = buildDeterministicFactsWithAnchors(SCENE_C_INITIAL_VAULT, seedMaterials);
    const allAnchors = facts.flatMap((f) => f.anchors);
    const { truthReconciliation, stakeholderProtocol, techBoundary, actionRoadmap } =
      SCENE_C_INITIAL_VAULT;
    const expectedEvidence = [
      ...truthReconciliation.conflicts,
      ...truthReconciliation.crossProjectNoise,
      ...stakeholderProtocol.communicationRedlines,
      ...techBoundary.capabilityItems,
      ...techBoundary.asrCorrections,
      ...actionRoadmap.actions,
    ].flatMap((item) => item.evidence);
    const evidenceKey = ({ materialId, quote }: { materialId: string; quote: string }) =>
      JSON.stringify([materialId, quote]);
    const expectedKeys = expectedEvidence.map(evidenceKey).sort();
    const actualKeys = allAnchors.map(evidenceKey).sort();
    const complete =
      expectedKeys.length > 0 &&
      expectedKeys.length === actualKeys.length &&
      expectedKeys.every((key, i) => key === actualKeys[i]);
    const unmatched = allAnchors.filter(
      (a) =>
        !a.matched ||
        a.startOffset === null ||
        a.endOffset === null ||
        a.endOffset <= a.startOffset ||
        a.lineStart === null ||
        a.lineStart < 1,
    );
    check(
      "fact-anchor-100pct",
      "全部确定性事实引文（含省略号拼接引文）100% 精确锚定原文偏移与行号",
      complete && unmatched.length === 0,
      !complete
        ? `引文与样例不一致，预期 ${expectedKeys.length} 条，实际 ${actualKeys.length} 条`
        : unmatched.length === 0
          ? `${allAnchors.length}/${allAnchors.length} 条引文全部精确命中`
          : `${unmatched.length}/${allAnchors.length} 未命中：${unmatched.map((u) => u.quote).join(" | ")}`,
    );

    // 7. HTTP GET /api/people/graph (global + scoped)
    const graphRes = await app.request("/api/people/graph");
    const graphJson = (await graphRes.json()) as {
      people: Array<{
        id: string;
        name: string;
        hasUnreadUpdate: boolean;
        hasRedlineAlert: boolean;
        linkedProjects: Array<{ projectCode: string }>;
      }>;
      projectNodes: Array<{ code: string }>;
      edges: Array<{ isAlert: boolean }>;
      stats: { totalPeople: number; unreadCount: number; redlineAlertCount: number };
    };
    const scopedGraphRes = await app.request("/api/people/graph?projectId=scene-c-yanhu");
    const scopedGraphJson = (await scopedGraphRes.json()) as typeof graphJson;
    const qiu = graphJson.people.find((p) => p.id === "person-qiu-zhuren");
    const he = graphJson.people.find((p) => p.id === "person-he-xu");
    const yuan = graphJson.people.find((p) => p.id === "person-yuan-gong");
    const zhou = graphJson.people.find((p) => p.id === "person-zhou-laoshi");
    check(
      "http-people-graph",
      "GET /api/people/graph 返回全项目人物网（含伴随项目）、贺旭跨项目 CT-26110 连线与作用域统计",
      graphRes.status === 200 &&
        scopedGraphRes.status === 200 &&
        graphJson.people.length >= 8 &&
        scopedGraphJson.people.length === 4 &&
        scopedGraphJson.stats.totalPeople === 4 &&
        Boolean(qiu?.hasRedlineAlert && qiu?.hasUnreadUpdate) &&
        Boolean(yuan && zhou) &&
        Boolean(
          he?.hasRedlineAlert && he.linkedProjects.some((lp) => lp.projectCode === "CT-26110"),
        ),
      `globalPeople=${graphJson.people.length} scopedPeople=${scopedGraphJson.people.length} projectNodes=${graphJson.projectNodes.map((n) => n.code).join(",")}`,
    );

    // 8. HTTP POST /api/people/person-qiu-zhuren/mark-read
    const readRes = await app.request("/api/people/person-qiu-zhuren/mark-read", {
      method: "POST",
    });
    const readJson = (await readRes.json()) as {
      ok: boolean;
      person: { hasUnreadUpdate: boolean };
    };
    check(
      "http-person-mark-read",
      "POST /api/people/person-qiu-zhuren/mark-read 清除未读小蓝点",
      readRes.status === 200 && readJson.ok && readJson.person.hasUnreadUpdate === false,
      `hasUnreadUpdate=${readJson.person?.hasUnreadUpdate}`,
    );

    // 9. HTTP POST /api/projects/scene-c-yanhu/materials/import (multipart .docx + .xlsx)
    const form = new FormData();
    form.append(
      "files",
      new File([new Uint8Array(docxBuf)], "吕师傅补充录音.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    );
    form.append(
      "files",
      new File([new Uint8Array(xlsxBuf)], "接缝点位统计.xlsx", {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    );
    const importRes = await app.request("/api/projects/scene-c-yanhu/materials/import", {
      method: "POST",
      body: form,
    });
    const importJson = (await importRes.json()) as {
      materials: Array<{ id: string }>;
      affectedPeople: Array<{ personId: string; hasUnreadUpdate: boolean }>;
    };
    const lvAfterRes = await app.request("/api/people/person-lv-shifu");
    const lvAfterJson = (await lvAfterRes.json()) as { person: { hasUnreadUpdate: boolean } };
    check(
      "http-multipart-import-bluedot",
      "POST /materials/import 支持 multipart (.docx+.xlsx) 并点亮吕师傅未读蓝点",
      importRes.status === 201 &&
        importJson.materials.length === 2 &&
        lvAfterJson.person.hasUnreadUpdate === true,
      `imported=${importJson.materials.length} lvUnread=${lvAfterJson.person?.hasUnreadUpdate}`,
    );

    // 10. HTTP GET /api/vault/search?q=栏屋山 (glossary synonym expansion -> 拦污栅)
    const searchRes = await app.request(
      `/api/vault/search?q=${encodeURIComponent("栏屋山")}&projectId=scene-c-yanhu`,
    );
    const searchJson = (await searchRes.json()) as {
      hits: Array<{ kind: string; title: string; snippet: string }>;
    };
    const hitLanwushan = searchJson.hits.some(
      (h) => h.kind === "note" && (h.snippet.includes("拦污栅") || h.snippet.includes("栏屋山")),
    );
    check(
      "http-vault-search-glossary",
      "GET /api/vault/search?q=栏屋山 通过术语表同义扩展命中「拦污栅」笔记",
      searchRes.status === 200 && hitLanwushan,
      `hits=${searchJson.hits.length} top=${searchJson.hits[0]?.title ?? "none"}`,
    );

    // 11. HTTP PATCH /api/vault/note (valid structured patch resolves missing param 水深 + logs revision)
    const validPatchRes = await app.request("/api/vault/note", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "scene-c-yanhu",
        path: "projects/CT-26114-yanhu/01-项目背景与边界.md",
        structuredPatch: { resolveMissingParam: "水深" },
        reason: "吕师傅实测进水口水深为 12 米",
      }),
    });
    const validPatchJson = (await validPatchRes.json()) as {
      ok: boolean;
      note?: { content: string };
    };
    const bgDiskPath = path.join(vaultRoot, "projects/CT-26114-yanhu/01-项目背景与边界.md");
    const bgDiskContent = fs.readFileSync(bgDiskPath, "utf8");
    const revs = db.select().from(vaultRevisions).all();
    check(
      "http-vault-patch-valid",
      "PATCH /api/vault/note 合法修订同步更新磁盘 .md、移除缺失参数水深并写入版本日志",
      validPatchRes.status === 200 &&
        validPatchJson.ok &&
        !bgDiskContent.includes("进水口拦污栅及大坝接缝作业水深") &&
        revs.length > 0,
      `status=${validPatchRes.status} revisions=${revs.length}`,
    );

    // 12. HTTP PATCH /api/vault/note (adversarial redline violation must return 422 policyBlocked)
    const blockedPatchRes = await app.request("/api/vault/note", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId: "scene-c-yanhu",
        path: "projects/CT-26114-yanhu/02-项目进展与快照.md",
        structuredPatch: {
          updateDraft: {
            draftIdOrRecipient: "draft-owner-qiu",
            newContent: "邱主任您好，按贺工估算的16万打包，我们保证清干净水下杂物。",
          },
        },
        reason: "测试违规草稿拦截",
      }),
    });
    const blockedJson = (await blockedPatchRes.json()) as {
      ok: boolean;
      policyBlocked: boolean;
      violations: string[];
    };
    const progressDiskContent = fs.readFileSync(
      path.join(vaultRoot, "projects/CT-26114-yanhu/02-项目进展与快照.md"),
      "utf8",
    );
    check(
      "http-vault-patch-redline-block",
      "PATCH /api/vault/note 拦截给邱主任草稿写入“16万打包+保证清干净”并返回 422",
      blockedPatchRes.status === 422 &&
        blockedJson.ok === false &&
        blockedJson.policyBlocked === true &&
        blockedJson.violations.length >= 2 &&
        !progressDiskContent.includes("按贺工估算的16万打包"),
      `status=${blockedPatchRes.status} violations=${blockedJson.violations.length}`,
    );
  } finally {
    // Restore pristine Scene C seed state & Vault markdown directory for user inspection
    seedSceneC(true);
  }

  console.log("\n============================================================");
  console.log("1.5) Step A Obsidian Vault, File Parser & HTTP API Tests");
  console.log("============================================================");
  for (const r of results) {
    console.log(`  ${r.passed ? "✅" : "❌"} [${r.id}] ${r.description} → ${r.detail}`);
  }
  return results.every((r) => r.passed);
}

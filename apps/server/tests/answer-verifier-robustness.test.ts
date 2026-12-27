import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { ChatStreamEvent } from "@cangting/shared";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cangting-verifier-robust-"));
process.env.DATABASE_URL = path.join(tmpDir, "test.db");
process.env.VAULT_DIR = path.join(tmpDir, "vault");
process.env.LLM_API_KEY = "";
process.env.CANGTING_LLM_API_KEY = "";
process.env.CANGTING_DEMO_MODE = "false";

const { ensureTables, db, sqlite } = await import("../src/db/index.js");
const { projects, sourceMaterials } = await import("../src/db/schema.js");
const { syncMaterialSegmentsForProject } = await import("../src/vault/derived-index.js");
const {
  sanitizeHarnessInlineText,
  validateAndNormalizeDraftAnswer,
  verifyAndFinalizeHarnessAnswer,
} = await import("../src/agent/answer-verifier.js");
const { createConversation, runScopedConversationTurn, setHarnessTurnResponderForTest } =
  await import("../src/agent/conversation-service.js");
const {
  registerBoundTurnScope,
  releaseBoundTurnScope,
  resolveOperatorContext,
  resolveSingleProjectTurnScope,
} = await import("../src/agent/harness-flags.js");

let operator: { operatorId: string; allowedProjectIds: Set<string> };
let projectId = "";
let mat1Id = "";
let mat2Id = "";

before(() => {
  ensureTables();
  const now = Date.now();
  projectId = `proj-vr-${crypto.randomUUID().slice(0, 8)}`;
  mat1Id = `mat-vr-1-${crypto.randomUUID().slice(0, 6)}`;
  mat2Id = `mat-vr-2-${crypto.randomUUID().slice(0, 6)}`;

  db.insert(projects)
    .values({
      id: projectId,
      code: "CT-26901",
      name: "【测试】云汀泵站核验",
      sceneTag: "泵站勘察",
      ownerOrg: "云汀水利管理处",
      channelOrg: null,
      salesRep: "销售A",
      companyBackground: "测试项目",
      currentStage: "需求调研",
      estimatedAmount: "180 万元（估算）",
      updatedAt: now,
    })
    .run();

  const m1Content = [
    "2026-12-27 09:12 顾之澜：我是云汀泵站的项目负责人，预算由我审批，原估预算 180 万元，还未批复。",
    "2026-12-27 09:15 顾之澜：这次只勘察北侧进水口，现场水深 12 米，暂不清淤。",
    "2026-12-27 09:18 夏明舟：我负责在 2026-12-28 前把北侧勘察清单发给顾之澜。",
  ].join("\n");

  const m2Content = [
    "2026-12-27 16:30 顾之澜：云汀泵站预算调整了。原估 180 万元，现改为上限 150 万元，仍未批复。请勿对外承诺金额。",
    "2026-12-27 16:32 顾之澜：确认只勘察北侧进水口。暂不清淤。北侧水深仍为 12 米。",
  ].join("\n");

  db.insert(sourceMaterials)
    .values([
      {
        id: mat1Id,
        projectId,
        title: "初访沟通记录",
        type: "chat_log",
        sourceAuthor: "顾之澜",
        recordedAt: "2026-12-27 09:18",
        content: m1Content,
        isUserAdded: true,
        sortOrder: 1,
        updatedAt: now,
      },
      {
        id: mat2Id,
        projectId,
        title: "预算调整记录",
        type: "chat_log",
        sourceAuthor: "顾之澜",
        recordedAt: "2026-12-27 16:32",
        content: m2Content,
        isUserAdded: true,
        sortOrder: 2,
        updatedAt: now + 1000,
      },
    ])
    .run();

  syncMaterialSegmentsForProject(projectId);
  const opRes = resolveOperatorContext("op-verifier-test");
  assert.equal(opRes.ok, true);
  if (!opRes.ok) throw new Error(opRes.error);
  operator = opRes.context;
});

after(() => {
  setHarnessTurnResponderForTest(null);
  sqlite.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("Answer verifier robustness and fallback", () => {
  it("handles undefined and malformed fields without throwing and rejects unverified claims", () => {
    assert.equal(sanitizeHarnessInlineText(undefined), "");
    assert.equal(sanitizeHarnessInlineText(null), "");

    const invalid = validateAndNormalizeDraftAnswer({
      evidences: [{ id: "e1", materialId: mat1Id }],
      claims: [{ id: "c1", kind: "fact", evidenceIds: ["e1"], text: "预算已批复" }],
      parts: [
        { type: "markdown", claimIds: ["c1"] },
        { type: "change", label: "预算", claimIds: ["c1"] },
        { type: "risk", claimIds: ["c1"] },
        { type: "timeline", items: [{ label: "记录" }] },
      ],
    });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) {
      assert.ok(invalid.errors.length >= 4);
    }

    const scopeRes = resolveSingleProjectTurnScope({
      operator,
      conversationId: "conv-direct",
      turnId: "turn-direct",
      audience: "internal",
      defaultProjectId: projectId,
      readonly: true,
    });
    assert.equal(scopeRes.ok, true);
    if (!scopeRes.ok) return;

    registerBoundTurnScope(scopeRes.bound);
    try {
      const malformedDraft = {
        evidences: [
          {
            id: "e1",
            materialId: mat1Id,
            quote: "这次只勘察北侧进水口，现场水深 12 米，暂不清淤。",
          },
          { id: "e_bad", materialId: mat1Id },
        ],
        claims: [
          {
            id: "c_ok",
            kind: "fact",
            evidenceIds: ["e1"],
            text: "只勘察北侧进水口，现场水深 12 米，暂不清淤。",
          },
          {
            id: "c_unverified",
            kind: "fact",
            evidenceIds: ["e_bad"],
            text: "项目已经正式签约并批复 150 万元",
          },
          { id: "c_missing_text", kind: "fact", evidenceIds: ["e1"] },
        ],
        parts: [
          { type: "markdown", claimIds: ["c_ok"] },
          {
            type: "change",
            label: "预算",
            field: "budget",
            status: "verified",
            claimIds: ["c_ok"],
          },
          { type: "risk", claimIds: ["c_ok"] },
          { type: "timeline", items: [{ label: "时间", claimIds: ["c_ok"] }] },
          { type: "markdown", text: "现场水深 12 米，只勘察北侧进水口。", claimIds: ["c_ok"] },
          { type: "markdown", text: "无证据结论", claimIds: ["c_unverified"] },
        ],
      } as unknown as Parameters<typeof verifyAndFinalizeHarnessAnswer>[0]["draft"];

      const res = verifyAndFinalizeHarnessAnswer({
        scope: scopeRes.bound,
        draft: malformedDraft,
        isFinalAttempt: true,
      });
      assert.equal(res.ok, true);
      if (!res.ok) return;
      assert.equal(res.answer.claims.length, 1);
      assert.ok(res.answer.fallbackText.includes("12 米"));
      assert.ok(!res.answer.fallbackText.includes("正式签约"));
      assert.ok(!res.answer.fallbackText.includes("无证据结论"));
      assert.ok(res.strippedReasons.length >= 3);
    } finally {
      releaseBoundTurnScope(scopeRes.bound.scopeRef);
    }
  });

  it("retries when first attempt is malformed and succeeds on second verified attempt", async () => {
    const conv = createConversation({
      operator,
      input: {
        title: "核验重试测试",
        defaultProjectId: projectId,
        audience: "internal",
      },
    });
    assert.equal(conv.ok, true);
    if (!conv.ok) return;

    let attempts = 0;
    let receivedHint: string | undefined;
    setHarnessTurnResponderForTest(async ({ attempt, rewriteHint }) => {
      attempts = attempt;
      receivedHint = rewriteHint;
      if (attempt === 1) {
        return {
          evidences: [{ id: "e1", materialId: mat1Id } as never],
          claims: [{ id: "c1", kind: "fact", evidenceIds: ["e1"], text: "无引文结论" }],
          parts: [{ type: "markdown", claimIds: ["c1"] } as never],
        };
      }
      return {
        evidences: [
          {
            id: "e1",
            materialId: mat2Id,
            quote:
              "云汀泵站预算调整了。原估 180 万元，现改为上限 150 万元，仍未批复。请勿对外承诺金额。",
          },
        ],
        claims: [
          {
            id: "c1",
            kind: "status",
            evidenceIds: ["e1"],
            text: "预算原估 180 万元，现改为上限 150 万元，仍未批复。",
          },
        ],
        parts: [
          {
            type: "markdown",
            text: "预算原估 180 万元，现改为上限 150 万元，仍未批复。",
            claimIds: ["c1"],
          },
        ],
      };
    });

    try {
      const events: ChatStreamEvent[] = [];
      const turnRes = await runScopedConversationTurn({
        operator,
        conversationId: conv.conversation.id,
        input: {
          message: "预算现在是多少？是否已批准？",
          scope: { kind: "project", ids: [projectId] },
        },
        onEvent: (ev) => {
          events.push(ev);
        },
      });
      assert.equal(turnRes.ok, true);
      assert.equal(attempts, 2);
      assert.ok(receivedHint && receivedHint.length > 0);
      if (turnRes.ok) {
        assert.equal(turnRes.answer.claims.length, 1);
        assert.equal(turnRes.answer.evidences.length, 1);
        assert.ok(turnRes.answer.fallbackText.includes("150 万元"));
        assert.ok(turnRes.answer.fallbackText.includes("仍未批复"));
      }
      assert.ok(events.some((e) => e.type === "answer"));
    } finally {
      setHarnessTurnResponderForTest(null);
    }
  });

  it("answers multi-fact and budget distinction questions accurately with verified quotes in deterministic mode", async () => {
    const conv = createConversation({
      operator,
      input: {
        title: "确定性多事实测试",
        defaultProjectId: projectId,
        audience: "internal",
      },
    });
    assert.equal(conv.ok, true);
    if (!conv.ok) return;

    const q1 = await runScopedConversationTurn({
      operator,
      conversationId: conv.conversation.id,
      input: {
        message: "云汀泵站预算批了没有？勘察哪里、水深多少，谁负责发清单？给出原话。",
        scope: { kind: "project", ids: [projectId] },
      },
      onEvent: () => {},
    });
    assert.equal(q1.ok, true);
    if (q1.ok) {
      assert.ok(q1.answer.evidences.length >= 3);
      assert.ok(q1.answer.fallbackText.includes("仍未批复"));
      assert.ok(q1.answer.fallbackText.includes("180"));
      assert.ok(q1.answer.fallbackText.includes("150"));
      assert.ok(q1.answer.fallbackText.includes("北侧进水口"));
      assert.ok(q1.answer.fallbackText.includes("12 米"));
      assert.ok(q1.answer.fallbackText.includes("夏明舟"));
    }

    const q2 = await runScopedConversationTurn({
      operator,
      conversationId: conv.conversation.id,
      input: {
        message: "预算现在是多少？是否已批准？请区分原估和新上限，附原话。",
        scope: { kind: "project", ids: [projectId] },
      },
      onEvent: () => {},
    });
    assert.equal(q2.ok, true);
    if (q2.ok) {
      assert.ok(q2.answer.evidences.length >= 2);
      const changePart = q2.answer.parts.find((p) => p.type === "change");
      assert.ok(changePart && changePart.type === "change");
      if (changePart && changePart.type === "change") {
        assert.ok(changePart.beforeText.includes("180"));
        assert.ok(changePart.afterText.includes("150"));
        assert.equal(changePart.deltaText, "−30 万");
      }
      assert.ok(q2.answer.fallbackText.includes("仍未批复"));
    }
  });
});

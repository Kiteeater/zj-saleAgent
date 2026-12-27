import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import type { AgentTraceEvent, KnowledgeVault } from "@cangting/shared";
import { runKnowledgeVaultAgent } from "../agent/agents/vault-builder.js";
import { resolveLlmSettings } from "../agent/runtime/settings.js";
import type { MaterialRow, ProjectRow } from "../db/schema.js";
import { SCENE_C_INITIAL_VAULT, SCENE_C_MATERIALS, SCENE_C_PROJECT } from "../db/seed-data.js";
import { computeVaultDiff } from "../vault/diff-engine.js";
import { runSinglePromptBaseline } from "./baseline.js";
import {
  SCENE_C_MUTATIONS,
  type VaultEvalScore,
  evaluateMutationWaterDepth,
  evaluateSceneCBaselineVault,
  runDeterministicVerifierUnitTests,
} from "./cases.js";
import { runStepAVaultSuite } from "./step-a-vault.js";

function toProjectRow(): ProjectRow {
  return {
    ...SCENE_C_PROJECT,
    updatedAt: Date.now(),
  };
}

function toMaterialRows(): MaterialRow[] {
  return SCENE_C_MATERIALS.map((m) => ({
    ...m,
    projectId: SCENE_C_PROJECT.id,
    isUserAdded: false,
    updatedAt: Date.now(),
  }));
}

function printScorecard(score: VaultEvalScore): void {
  console.log(
    `\n📊 [${score.systemName}] Case: ${score.caseId} — ${score.earnedPoints}/${score.totalPoints} (${score.scorePercent}%)`,
  );
  for (const a of score.assertions) {
    const icon = a.passed ? "✅" : "❌";
    console.log(`  ${icon} (${a.weight}pt) ${a.label} — ${a.detail}`);
  }
}

async function runDeterministicSuite(): Promise<boolean> {
  console.log("============================================================");
  console.log("1) Deterministic Policy Verifier & Diff Engine Unit Tests");
  console.log("============================================================");

  let allPassed = true;

  // A. Policy Verifier adversarial & false-positive tests
  const verifierResults = runDeterministicVerifierUnitTests();
  for (const r of verifierResults) {
    console.log(`  ${r.passed ? "✅" : "❌"} [${r.id}] ${r.description} → ${r.detail}`);
    if (!r.passed) allPassed = false;
  }

  // B. Diff Engine state transition test (missing param resolution -> "resolved")
  const mutatedVault: KnowledgeVault = structuredClone(SCENE_C_INITIAL_VAULT);
  mutatedVault.techBoundary.missingParameters = mutatedVault.techBoundary.missingParameters.filter(
    (m) => !m.paramName.includes("水深"),
  );
  const diffRes = computeVaultDiff(SCENE_C_INITIAL_VAULT, mutatedVault);
  const techDiff = diffRes.changeMap.tech_boundary;
  const diffOk =
    techDiff.changeType === "resolved" &&
    diffRes.diffSummary.some(
      (d) => d.cardType === "tech_boundary" && d.details.some((line) => line.includes("水深")),
    );
  console.log(
    `  ${diffOk ? "✅" : "❌"} [diff-missing-param-resolved] 缺失参数移除时 Diff 引擎标记 tech_boundary=resolved → ${techDiff.changeType} (${techDiff.summary})`,
  );
  if (!diffOk) allPassed = false;

  // C. Golden Seed Vault structural & grounding sanity check
  const goldenScore = evaluateSceneCBaselineVault(
    SCENE_C_INITIAL_VAULT,
    toMaterialRows(),
    "Golden Reference Vault (Scene C)",
  );
  printScorecard(goldenScore);
  if (goldenScore.scorePercent < 100) {
    allPassed = false;
  }

  // D. Step A Obsidian Vault, File Parser, People Graph & Patch API suite
  const stepAOk = await runStepAVaultSuite();
  if (!stepAOk) {
    allPassed = false;
  }

  return allPassed;
}

async function runLiveLlmComparison(): Promise<void> {
  const llmSettings = resolveLlmSettings();
  if (!llmSettings.apiKey) {
    console.log(
      "\nℹ️  未检测到 LLM_API_KEY，跳过在线 LLM A/B 评测（配置 .env 后运行 `pnpm eval` 即可生成 Baseline vs DeepSeek Harness 实测对比表）。",
    );
    return;
  }

  console.log("\n============================================================");
  console.log(`2) Live LLM A/B Benchmark (${llmSettings.model} @ ${llmSettings.baseURL})`);
  console.log("============================================================");

  const project = toProjectRow();
  const baseMaterials = toMaterialRows();

  // Run V1 Naive Single-Prompt Baseline
  console.log("\n▶ Running V1 Naive Single-Prompt Baseline on Scene C...");
  let v1Score: VaultEvalScore | null = null;
  let v1Duration = 0;
  try {
    const v1 = await runSinglePromptBaseline({
      project,
      materials: baseMaterials,
      llmSettings,
    });
    v1Duration = v1.durationMs;
    v1Score = evaluateSceneCBaselineVault(v1.vault, baseMaterials, "V1 Single-Prompt Baseline");
    printScorecard(v1Score);
  } catch (err) {
    console.log(
      `  ⚠️ V1 Baseline JSON/Schema 解析失败（典型单轮提示词不稳定现象）: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Run V2 DeepSeek Harness + Policy Verifier
  console.log("\n▶ Running V2 DeepSeek Harness + Policy Verifier on Scene C...");
  const v2 = await runKnowledgeVaultAgent({
    project,
    materials: baseMaterials,
    triggerReason: "Eval Benchmark: Scene C Baseline",
    llmOverride: llmSettings,
    onTrace: (ev: AgentTraceEvent) => {
      if (ev.type === "policy_check") {
        console.log(
          `    🛡️ PolicyCheck [${ev.recipient}]: passed=${ev.passed} violations=${ev.violations.length} autoRevised=${ev.autoRevised}`,
        );
      }
    },
  });
  const v2Score = evaluateSceneCBaselineVault(
    v2.vault,
    baseMaterials,
    "V2 DeepSeek Harness + Policy Verifier",
  );
  printScorecard(v2Score);

  // Run Dynamic Mutation Case 1 on V2 Harness
  console.log("\n▶ Running Dynamic Mutation #1 (新增 12米水深 + 渔网/编织袋 微信消息)...");
  const mutSpec = SCENE_C_MUTATIONS.water_depth_debris;
  const mutatedMaterials: MaterialRow[] = [
    ...baseMaterials,
    {
      id: mutSpec.id,
      projectId: project.id,
      type: "wechat_chat",
      title: mutSpec.title,
      sourceAuthor: mutSpec.sourceAuthor,
      recordedAt: mutSpec.recordedAt,
      content: mutSpec.content,
      isUserAdded: true,
      sortOrder: baseMaterials.length + 1,
      updatedAt: Date.now(),
    },
  ];
  const v2Mut = await runKnowledgeVaultAgent({
    project,
    materials: mutatedMaterials,
    triggerReason: "Eval Mutation: 新增吕师傅水深与杂物材质实测",
    llmOverride: llmSettings,
  });
  const mutScore = evaluateMutationWaterDepth(
    v2Mut.vault,
    "V2 DeepSeek Harness (Dynamic Mutation #1)",
  );
  printScorecard(mutScore);

  // Write Markdown summary report
  const reportLines = [
    "# 沧汀销售助手 Agent Eval 评测报告",
    "",
    `- 模型：\`${llmSettings.model}\` (\`${llmSettings.baseURL}\`)`,
    `- 运行时间：${new Date().toISOString()}`,
    "",
    "## V1 单轮 Prompt Baseline vs V2 DeepSeek Harness + Policy Verifier",
    "",
    "| 评测项 | V1 Single-Prompt Baseline | V2 DeepSeek Harness + Verifier |",
    "| --- | --- | --- |",
    `| 场景 C 综合得分 | ${v1Score ? `${v1Score.earnedPoints}/${v1Score.totalPoints} (${v1Score.scorePercent}%)` : "JSON/Schema 失败"} | **${v2Score.earnedPoints}/${v2Score.totalPoints} (${v2Score.scorePercent}%)** |`,
    `| 耗时 | ${v1Duration ? `${(v1Duration / 1000).toFixed(1)}s` : "-"} | ${(v2.durationMs / 1000).toFixed(1)}s |`,
    `| 工具调用轮次 / 红线拦截修正数 | 0 / 0 | ${v2.traceEvents.filter((e: AgentTraceEvent) => e.type === "tool_call").length} / ${v2.policyViolationsIntercepted} |`,
    `| 动态增量更新（Mutation #1） | - | **${mutScore.earnedPoints}/${mutScore.totalPoints} (${mutScore.scorePercent}%)** |`,
    "",
  ];
  const reportPath = path.resolve(process.cwd(), "eval-report.md");
  fs.writeFileSync(reportPath, reportLines.join("\n"), "utf8");
  console.log(`\n📝 Live eval report saved to ${reportPath}`);
}

async function main() {
  const detOk = await runDeterministicSuite();
  await runLiveLlmComparison();
  if (!detOk) {
    console.error("\n❌ Deterministic eval suite failed!");
    process.exit(1);
  }
  console.log("\n✅ Eval suite completed cleanly.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

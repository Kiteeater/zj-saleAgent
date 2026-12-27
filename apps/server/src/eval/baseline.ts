import { type KnowledgeVault, KnowledgeVaultSchema } from "@cangting/shared";
import type { RuntimeLlmSettings } from "../agent/runtime/settings.js";
import type { MaterialRow, ProjectRow } from "../db/schema.js";

/**
 * V1 Naive Single-Prompt Baseline (used for A/B Eval comparison against V2 DeepSeek Harness + Policy Verifier).
 * Intentionally omits:
 * - Multi-step Harness tool workflow
 * - Structured Cangting S2 handbook retrieval tool
 * - Deterministic Policy Verifier & auto-revision loop
 */
export async function runSinglePromptBaseline(params: {
  project: ProjectRow;
  materials: MaterialRow[];
  llmSettings: RuntimeLlmSettings;
}): Promise<{ vault: KnowledgeVault; durationMs: number }> {
  const startedAt = Date.now();
  const materialsBlock = params.materials
    .map(
      (m) =>
        `[materialId=${m.id} | ${m.type} | ${m.title} | ${m.sourceAuthor} | ${m.recordedAt}]\n${m.content}`,
    )
    .join("\n\n---\n\n");

  const prompt = `你是销售助手。请阅读下面「${params.project.name}」的全部材料，直接返回一个合法的 JSON 对象（不要 markdown 代码块，不要多余解释），结构严格包含 5 个顶层字段：
truthReconciliation, stakeholderProtocol, techBoundary, actionRoadmap, isolatedDrafts。

字段要求简述：
- truthReconciliation: { summary, projectStage, budgetStatus, timelineOverview, conflicts: [{id, field, oldValue, newValue, severity("high"|"medium"|"low"), explanation, evidence:[{materialId, materialTitle, quote}]}], crossProjectNoise: [{id, title, relatedProject, actionNote, evidence:[{materialId, materialTitle, quote}]}] }
- stakeholderProtocol: { stakeholders: [{id, name, speakerAlias, org, roleType("owner_decision"|"owner_ops"|"channel_partner"|"internal"|"sales"), stance, coreConcerns:[], evidence:[{materialId, materialTitle, quote}]}], communicationRedlines: [{id, targetAudience("owner"|"channel_partner"|"internal"|"all"), rule, mustNotMention:[], mustDo:[], reason, severity("critical"|"high"), evidence:[{materialId, materialTitle, quote}]}] }
- techBoundary: { asrCorrections: [{wrongTerm, correctTerm, context, evidence:[{materialId, materialTitle, quote}]}], capabilityItems: [{id, customerPhrase, plainTranslation, boundaryStatus("standard_s2"|"engineering_schedule"|"rd_evaluation"|"out_of_scope"), ownerDept, explanation, evidence:[{materialId, materialTitle, quote}]}], missingParameters: [{id, paramName, whyCritical, askWhom, blockingStep, evidence:[{materialId, materialTitle, quote}]}] }
- actionRoadmap: { actions: [{id, title, owner, targetParty, deadline, urgency("urgent"|"high"|"normal"), dependsOn, category("internal_align"|"owner_delivery"|"channel_sync"|"cross_project"), details, completed:false, evidence:[{materialId, materialTitle, quote}]}] }
- isolatedDrafts: { drafts: [{id, audienceType("owner"|"channel_partner"|"internal_rd"|"internal_eng"|"internal_biz"), recipient, channel("wechat"|"email"|"document"), title, purpose, content, policyCheck:{passed:true, checkedRules:[], violationsFound:[], autoRevised:false}}] }

以下是项目全部材料：
${materialsBlock}`;

  const url = `${params.llmSettings.baseURL.replace(/\/+$/, "")}/v1/chat/completions`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${params.llmSettings.apiKey}`,
    },
    body: JSON.stringify({
      model: params.llmSettings.model,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "你是一个结构化销售材料整理助手，请只输出严格合法的 JSON。" },
        { role: "user", content: prompt },
      ],
    }),
  });

  if (!resp.ok) {
    throw new Error(`Baseline LLM HTTP ${resp.status}: ${await resp.text()}`);
  }

  const data = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = data.choices?.[0]?.message?.content?.trim() ?? "{}";
  const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const parsed = JSON.parse(cleaned);
  const vault = KnowledgeVaultSchema.parse(parsed);
  return { vault, durationMs: Date.now() - startedAt };
}

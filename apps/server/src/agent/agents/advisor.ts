import type { KnowledgeVault } from "@cangting/shared";
import type { MaterialRow, ProjectRow } from "../../db/schema.js";
import { ADVISOR_SYSTEM_PROMPT } from "../prompts/advisor.js";
import { OpenAICompatibleLlmAdapter } from "../providers/openai-compatible.js";
import { type RuntimeLlmSettings, resolveLlmSettings } from "../runtime/settings.js";

export async function askVaultAdvisor(params: {
  project: ProjectRow;
  materials: MaterialRow[];
  currentVault: KnowledgeVault | null;
  question: string;
  llmOverride?: Partial<RuntimeLlmSettings>;
  signal?: AbortSignal;
}): Promise<{ answer: string; modelName: string; durationMs: number }> {
  const startedAt = Date.now();
  const llmSettings = resolveLlmSettings(params.llmOverride);
  if (!llmSettings.apiKey) {
    throw new Error("未配置 LLM_API_KEY，请在 .env 或页面右上角设置 API Key。");
  }

  const adapter = new OpenAICompatibleLlmAdapter({
    providerId: "openai-compat",
    providerName: "OpenAI-Compatible LLM",
    apiKey: llmSettings.apiKey,
    baseURL: llmSettings.baseURL,
    defaultModel: llmSettings.model,
  });

  const contextText = `【项目】${params.project.name}（${params.project.code}）
【沧汀业务背景】
${params.project.companyBackground}

【当前知识卡片摘要】
${params.currentVault ? JSON.stringify(params.currentVault, null, 2).slice(0, 6000) : "暂无"}

【原始同步材料】
${params.materials.map((m) => `### ${m.title}（${m.recordedAt}）\n${m.content}`).join("\n\n")}`;

  let answer = "";
  for await (const chunk of adapter.stream({
    provider: "openai-compat",
    model: llmSettings.model,
    system: ADVISOR_SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: `${contextText}\n\n【销售林可的追问】\n${params.question}` },
        ],
      },
    ],
    temperature: 0.25,
    maxTokens: 1500,
    signal: params.signal,
  })) {
    if (chunk.type === "text-delta") {
      answer += chunk.text;
    }
  }

  return {
    answer: answer.trim(),
    modelName: llmSettings.model,
    durationMs: Date.now() - startedAt,
  };
}

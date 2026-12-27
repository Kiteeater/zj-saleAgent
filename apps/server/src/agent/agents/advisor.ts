import type { ChatCitationItem, KnowledgeVault } from "@cangting/shared";
import {
  type RequestMessage,
  createAssistantMessage,
  createUserMessage,
} from "@deepseek-ai/dsh-llm";
import type { MaterialRow, ProjectRow } from "../../db/schema.js";
import { getVaultNote } from "../../vault/vault-manager.js";
import { ADVISOR_SYSTEM_PROMPT } from "../prompts/advisor.js";
import { OpenAICompatibleLlmAdapter } from "../providers/openai-compatible.js";
import { type RuntimeLlmSettings, resolveLlmSettings } from "../runtime/settings.js";
import {
  buildLocalVaultAdvisorAnswer,
  collectCitationsByKeywords,
  extractQueryTerms,
} from "./advisor-local.js";

export interface AskVaultAdvisorResult {
  answer: string;
  modelName: string;
  durationMs: number;
  mode: "llm" | "local_vault";
  citations: ChatCitationItem[];
}

function readHandbookContent(): string {
  try {
    return getVaultNote("_rules/cangting-s2-handbook.md")?.content ?? "";
  } catch {
    return "";
  }
}

export async function askVaultAdvisor(params: {
  project: ProjectRow;
  materials: MaterialRow[];
  currentVault: KnowledgeVault | null;
  question: string;
  contextDocTitle?: string;
  contextDocExcerpt?: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  llmOverride?: Partial<RuntimeLlmSettings>;
  signal?: AbortSignal;
}): Promise<AskVaultAdvisorResult> {
  const startedAt = Date.now();
  const llmSettings = resolveLlmSettings(params.llmOverride);
  if (!llmSettings.apiKey) {
    const local = buildLocalVaultAdvisorAnswer({
      project: params.project,
      materials: params.materials,
      currentVault: params.currentVault,
      question: params.question,
      contextDocTitle: params.contextDocTitle,
      contextDocExcerpt: params.contextDocExcerpt,
    });
    return {
      answer: local.answer,
      modelName: "本地知识库检索",
      durationMs: Date.now() - startedAt,
      mode: "local_vault",
      citations: local.citations,
    };
  }

  const adapter = new OpenAICompatibleLlmAdapter({
    providerId: "openai-compat",
    providerName: "OpenAI-Compatible LLM",
    apiKey: llmSettings.apiKey,
    baseURL: llmSettings.baseURL,
    defaultModel: llmSettings.model,
  });

  const handbook = readHandbookContent();
  const docContext = params.contextDocTitle
    ? `\n【当前正在查看的文档】${params.contextDocTitle}\n${(params.contextDocExcerpt ?? "").slice(0, 3000)}\n`
    : "";

  const contextText = `【项目】${params.project.name}（${params.project.code}）
【沧汀业务背景】
${params.project.companyBackground}
${handbook ? `\n【汐眼 S2 产品与协同规范】\n${handbook.slice(0, 3000)}\n` : ""}${docContext}
【当前知识卡片摘要】
${params.currentVault ? JSON.stringify(params.currentVault, null, 2).slice(0, 6000) : "暂无"}

【原始同步材料】
${params.materials.map((m) => `### ${m.title}（${m.recordedAt}）\n${m.content}`).join("\n\n")}`;

  const messages: RequestMessage[] = [
    createUserMessage({
      content: [{ type: "text", text: `${contextText}\n\n请基于以上资料直接回答接下来的提问。` }],
      source: { kind: "user" },
    }),
    createAssistantMessage({
      content: [{ type: "text", text: "好的，我已读完当前项目资料、规范和原始记录，请直接提问。" }],
      source: { provider: "openai-compat", model: llmSettings.model },
    }),
  ];
  for (const h of (params.history ?? []).slice(-8)) {
    if (h.role === "assistant") {
      messages.push(
        createAssistantMessage({
          content: [{ type: "text", text: h.content }],
          source: { provider: "openai-compat", model: llmSettings.model },
        }),
      );
    } else {
      messages.push(
        createUserMessage({
          content: [{ type: "text", text: h.content }],
          source: { kind: "user" },
        }),
      );
    }
  }
  messages.push(
    createUserMessage({
      content: [{ type: "text", text: params.question }],
      source: { kind: "user" },
    }),
  );

  let answer = "";
  for await (const chunk of adapter.stream({
    provider: "openai-compat",
    model: llmSettings.model,
    system: ADVISOR_SYSTEM_PROMPT,
    messages,
    temperature: 0.25,
    maxTokens: 1500,
    signal: params.signal,
  })) {
    if (chunk.type === "text-delta") {
      answer += chunk.text;
    }
  }

  const terms = extractQueryTerms(`${params.question} ${answer.slice(0, 200)}`);
  const citations = collectCitationsByKeywords(
    params.project.id,
    params.materials,
    terms.join(" ") || params.question,
    4,
  );

  return {
    answer: answer.trim(),
    modelName: llmSettings.model,
    durationMs: Date.now() - startedAt,
    mode: "llm",
    citations,
  };
}

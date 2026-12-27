import crypto from "node:crypto";
import type { AgentTraceEvent, KnowledgeVault } from "@cangting/shared";
import { Context } from "@deepseek-ai/cordis";
import AgentRegistry from "@deepseek-ai/dsh-agent";
import AgentLoop from "@deepseek-ai/dsh-agent-loop";
import LlmRuntime, { createUserMessage } from "@deepseek-ai/dsh-llm";
import { type SessionHeader, SessionId, checkSessionLog } from "@deepseek-ai/dsh-session";
import {
  ArraySessionData,
  type SessionDataCreateOptions,
  SessionDataService,
} from "@deepseek-ai/dsh-session-data";
import SessionProjection from "@deepseek-ai/dsh-session-projection";
import SessionStore from "@deepseek-ai/dsh-session-store";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import * as NativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import ToolsService from "@deepseek-ai/dsh-tools";
import type { MaterialRow, ProjectRow } from "../db/schema.js";
import { type VaultBuilderState, createSalesDomainTools } from "./domain-tools.js";
import { OpenAICompatibleLlmAdapter } from "./openai-compat-adapter.js";
import { PLAIN_LANGUAGE_PROMPT_BLOCK } from "./plain-language-skill.js";

export interface RuntimeLlmSettings {
  apiKey: string;
  baseURL: string;
  model: string;
}

export function resolveLlmSettings(override?: Partial<RuntimeLlmSettings>): RuntimeLlmSettings {
  return {
    apiKey: override?.apiKey ?? process.env.LLM_API_KEY ?? process.env.DEEPSEEK_API_KEY ?? "",
    baseURL:
      override?.baseURL ??
      process.env.LLM_BASE_URL ??
      process.env.DEEPSEEK_BASE_URL ??
      "https://api.deepseek.com",
    model: override?.model ?? process.env.LLM_MODEL ?? "deepseek-chat",
  };
}

const SYSTEM_PERSONA = `你是「沧汀水下科技」的 AI 销售项目助理，帮销售林可整理项目信息。
你要把杂乱的原始材料（旧项目卡、带错字的现场录音转写、手机随记、微信聊天、后续补充消息），对照沧汀「汐眼 S2」的产品能力和内部规则，整理成清楚、有出处、不串话的项目资料。

请按下面 4 步依次调用工具（不要在聊天正文里输出长 JSON，资料全部通过工具写入）：
1. 先同时调用 \`get_cangting_handbook\` 和 \`list_project_materials\`，看清产品规则和所有材料（特别留意带 \`isUserAdded: true\` 的最新补充，可能推翻旧说法）。
2. 调用 \`commit_truth_and_stakeholders\`：
   - 对比新旧说法，把有冲突的地方挑出来（比如过时预算、需求拆分、传话走样、最新微信推翻早先疑问）；
   - 把混进来的其他项目杂事（比如别的桥或别的项目催办）单独放进 \`crossProjectNoise\`；
   - 写清录音和聊天里每个人是谁、什么态度、最在意什么；
   - 把不能说的话和保密要求写进 \`communicationRedlines\`，填好 \`mustNotMention\` 禁词。
3. 调用 \`commit_tech_and_roadmap\`：
   - 纠正语音转写错字和口误（如 \`栏屋山→拦污栅\`、\`捞水草→水下拦污栅缠绕杂物\`）；
   - 把客户的工程说法翻成销售一眼看懂的大白话，对照沧汀手册标清能不能做（\`standard_s2\` / \`engineering_schedule\` / \`rd_evaluation\` / \`out_of_scope\`），\`missingParameters\` 保持为空数组 \`[]\`；
   - 按截止时间和先后顺序排出待办。
4. 调用 \`commit_and_verify_drafts\`：
   - 至少写出 3 份分开的沟通草稿（发业主、发代理、发内部团队），可以直接复制发送；
   - 如果自检发现踩了红线，马上改好重新调用 \`commit_and_verify_drafts\` 直到通过。

底线要求：
- 每条冲突、人物判断、红线、能力评估和待办都要附上真实的 \`materialId\` 和原文原话（\`quote\`），不编造材料里没有的数字或承诺。
- 如果最新补充改变了事实（比如报了水深、改了预算、取消了限制），相关卡片和草稿要同步改掉。

${PLAIN_LANGUAGE_PROMPT_BLOCK}`;

class TurnSessionData extends SessionDataService {
  protected async createData(header: SessionHeader, options: SessionDataCreateOptions) {
    options.signal?.throwIfAborted();
    return new ArraySessionData(
      checkSessionLog(header.id, header, options.seed, options.inheritedEventCount, "snapshot"),
      this,
    );
  }
  async open(): Promise<never> {
    throw new Error("单次整理会话不支持重新打开");
  }
}
export async function bootHarnessContext(
  llmSettings: RuntimeLlmSettings,
  persona: string,
): Promise<Context> {
  const ctx = new Context();
  ctx.plugin(LlmRuntime);
  ctx.plugin(TurnSessionData);
  ctx.plugin(SessionProjection);
  ctx.plugin(SessionStore);
  ctx.plugin(SystemPrompt, {
    includeHarnessIdentity: false,
    includeRuntimeContext: false,
    personaPrefix: persona,
  });
  ctx.plugin(ToolsService);
  ctx.plugin(NativeToolRegistry);
  ctx.plugin(AgentRegistry);
  ctx.plugin(AgentLoop);

  // Allow Cordis plugins to finish async initialization
  await new Promise((resolve) => setTimeout(resolve, 150));

  const adapter = new OpenAICompatibleLlmAdapter({
    providerId: "openai-compat",
    providerName: "OpenAI-Compatible LLM",
    apiKey: llmSettings.apiKey,
    baseURL: llmSettings.baseURL,
    defaultModel: llmSettings.model,
  });
  ctx.llm.registerAdapter(["openai-compat"], adapter);

  return ctx;
}

export interface HarnessRunResult {
  vault: KnowledgeVault;
  traceEvents: AgentTraceEvent[];
  policyViolationsIntercepted: number;
  durationMs: number;
  modelName: string;
  assistantSummary: string;
}

export async function runKnowledgeVaultAgent(params: {
  project: ProjectRow;
  materials: MaterialRow[];
  triggerReason: string;
  llmOverride?: Partial<RuntimeLlmSettings>;
  signal?: AbortSignal;
  onTrace?: (event: AgentTraceEvent) => void;
}): Promise<HarnessRunResult> {
  const startedAt = Date.now();
  const llmSettings = resolveLlmSettings(params.llmOverride);
  if (!llmSettings.apiKey) {
    throw new Error(
      "未检测到模型 API Key。请在项目根目录 .env 中配置 LLM_API_KEY、LLM_BASE_URL 和 LLM_MODEL，或在页面右上角临时填入 API 设置。",
    );
  }

  const traceEvents: AgentTraceEvent[] = [];
  const emit = (event: AgentTraceEvent) => {
    traceEvents.push(event);
    params.onTrace?.(event);
  };

  emit({
    type: "stage",
    stage: "boot",
    title: "开始整理项目资料",
    status: "running",
    detail: `模型：${llmSettings.model} · 触发原因：${params.triggerReason}`,
    timestamp: Date.now(),
  });

  const ctx = await bootHarnessContext(llmSettings, SYSTEM_PERSONA);
  const state: VaultBuilderState = {
    policyViolationsIntercepted: 0,
    draftRevisionAttempts: 0,
    lastViolations: [],
  };

  const tools = createSalesDomainTools({
    project: params.project,
    materials: params.materials,
    state,
    onTrace: emit,
  });
  for (const tool of tools) {
    ctx.tools.register(tool);
  }

  emit({
    type: "stage",
    stage: "boot",
    title: "整理环境就绪",
    status: "done",
    detail: `已加载 ${tools.length} 个项目整理工具`,
    timestamp: Date.now(),
  });

  let agentError: unknown = null;
  let assistantSummary = "";

  try {
    const sessionId = SessionId(`vault_${params.project.id}_${crypto.randomUUID().slice(0, 8)}`);
    const handle = await ctx.agents.create({
      sessionId,
      agentOptions: {
        provider: "openai-compat",
        model: llmSettings.model,
        maxTokens: 6000,
      },
      signal: params.signal,
    });

    const { agent } = handle;

    if (params.signal) {
      params.signal.addEventListener(
        "abort",
        () => {
          agent.cancel({ kind: "user" });
        },
        { once: true },
      );
    }

    ctx.on("agent/error", (payload) => {
      if (payload.agent.id === agent.id) {
        agentError = payload.error;
      }
    });

    ctx.on("agent/assistant-stream", (payload) => {
      if (payload.agent.id !== agent.id) return;
      if (payload.frame.type === "chunk" && payload.frame.chunk.type === "text-delta") {
        assistantSummary += payload.frame.chunk.text;
      }
    });

    const userPrompt = `请帮项目「${params.project.name}（${params.project.code}）」更新最新资料。
原因：${params.triggerReason}。
先调用 get_cangting_handbook 和 list_project_materials 读全背景和材料，再依次调用 commit_truth_and_stakeholders、commit_tech_and_roadmap、commit_and_verify_drafts 保存资料并完成红线检查。全部完成后，用 2 句大白话交代最重要的变化，不要写小标题。`;

    agent.followup(
      createUserMessage({
        content: [{ type: "text", text: userPrompt }],
        source: { kind: "user" },
      }),
    );

    await agent.whenIdle();

    // Steering guard: if any card wasn't committed yet, steer the Harness AgentLoop up to 2 times
    for (let attempt = 0; attempt < 2; attempt++) {
      if (agentError || params.signal?.aborted) break;
      const missing: string[] = [];
      if (!state.truthReconciliation || !state.stakeholderProtocol) {
        missing.push("commit_truth_and_stakeholders");
      }
      if (!state.techBoundary || !state.actionRoadmap) {
        missing.push("commit_tech_and_roadmap");
      }
      if (!state.isolatedDrafts) {
        missing.push("commit_and_verify_drafts");
      }
      if (missing.length === 0) break;

      emit({
        type: "stage",
        stage: `steer_${attempt + 1}`,
        title: "补齐漏掉的资料",
        status: "running",
        detail: `还有未写入的步骤：${missing.join(", ")}，正在补齐`,
        timestamp: Date.now(),
      });

      agent.followup(
        createUserMessage({
          content: [
            {
              type: "text",
              text: `你尚未完成全部知识卡片的提交，缺少工具调用：${missing.join("、")}。请立即调用这些工具完成提交，不要只在文本里回复。`,
            },
          ],
          source: { kind: "user" },
        }),
      );
      await agent.whenIdle();
    }

    await handle.dispose();
  } finally {
    await ctx.fiber.dispose();
  }

  if (agentError) {
    throw agentError instanceof Error ? agentError : new Error(String(agentError));
  }

  if (
    !state.truthReconciliation ||
    !state.stakeholderProtocol ||
    !state.techBoundary ||
    !state.actionRoadmap ||
    !state.isolatedDrafts
  ) {
    throw new Error(
      "Agent 未能完成全部 5 类知识卡片的提交（可能因上游模型不支持标准 Function Calling 或输出截断）。请检查模型配置后重试。",
    );
  }

  const vault: KnowledgeVault = {
    truthReconciliation: state.truthReconciliation,
    stakeholderProtocol: state.stakeholderProtocol,
    techBoundary: state.techBoundary,
    actionRoadmap: state.actionRoadmap,
    isolatedDrafts: state.isolatedDrafts,
  };

  return {
    vault,
    traceEvents,
    policyViolationsIntercepted: state.policyViolationsIntercepted,
    durationMs: Date.now() - startedAt,
    modelName: llmSettings.model,
    assistantSummary: assistantSummary.trim() || "5 份项目资料已更新，红线检查全部通过。",
  };
}

/**
 * Interactive Q&A / Follow-up Advisor against the current Knowledge Card Vault + raw materials.
 */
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

  const systemPrompt = `你是沧汀水下科技的 AI 销售助手，服务一线销售林可。
请根据下面的产品背景、当前项目资料和原始材料回答追问。
要求：
1. 先给结论和可直接发的话术，再简短写清依据；
2. 严守对业主和代理分开沟通的规矩，不超范围承诺，不编造材料里没有的事实；
3. 引到关键信息时顺手标明出处（如“现场录音 00:04:25 邱主任原话”）。

${PLAIN_LANGUAGE_PROMPT_BLOCK}`;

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
    system: systemPrompt,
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

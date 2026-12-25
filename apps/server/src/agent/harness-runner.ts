import crypto from "node:crypto";
import type { AgentTraceEvent, KnowledgeVault } from "@cangting/shared";
import { Context } from "@deepseek-ai/cordis";
import AgentRegistry from "@deepseek-ai/dsh-agent";
import AgentLoop from "@deepseek-ai/dsh-agent-loop";
import LlmRuntime, { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { SessionDataService } from "@deepseek-ai/dsh-session-data";
import SessionProjection from "@deepseek-ai/dsh-session-projection";
import SessionStore from "@deepseek-ai/dsh-session-store";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import * as NativeToolRegistry from "@deepseek-ai/dsh-tool-registry-native";
import ToolsService from "@deepseek-ai/dsh-tools";
import type { MaterialRow, ProjectRow } from "../db/schema.js";
import { type VaultBuilderState, createSalesDomainTools } from "./domain-tools.js";
import { OpenAICompatibleLlmAdapter } from "./openai-compat-adapter.js";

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

const SYSTEM_PERSONA = `你是「沧汀水下科技」的高级 AI 销售项目知识官（运行在 DeepSeek Harness 业务工具沙箱内）。
你的核心使命：将销售林可同步进来的杂乱多源信息（旧项目卡、含 ASR 错词的现场录音转写、手机随记、多方微信聊天、以及后续补充消息），严格结合沧汀「汐眼 S2」产品能力与内部协同边界，整理为清晰、可溯源、严守口径隔离的「项目知识卡片仓库」。

你必须严格按以下工作流依次调用工具（不要在纯文本里长篇输出 JSON，所有知识必须通过工具写入仓库）：
1. 首先并行调用 \`get_cangting_handbook\` 和 \`list_project_materials\`，完整掌握公司产品规则和全部材料（特别注意带 \`isUserAdded: true\` 的最新补充材料，它们可能推翻旧结论或补齐缺失参数！）。
2. 调用 \`commit_truth_and_stakeholders\`：
   - 交叉比对新旧信息，揪出每一条冲突（如过时预算、范围拆分、传话失真、最新微信推翻随记疑问等）；
   - 将混入的跨项目杂事（如别的桥梁/项目催办）彻底剥离进 \`crossProjectNoise\`；
   - 还原录音里每个说话人的真实身份、立场与核心关切；
   - 提取所有硬性的沟通/保密/渠道口径红线（\`communicationRedlines\`），明确写出 \`mustNotMention\` 禁词列表。
3. 调用 \`commit_tech_and_roadmap\`：
   - 纠正语音转写错词和口误（如 \`栏屋山→拦污栅\`、\`捞水草→水下拦污栅缠绕杂物\`）；
   - 将复杂技术/工程诉求翻译成销售一眼看懂的大白话，并对照沧汀手册标定能力边界（\`standard_s2\` / \`engineering_schedule\` / \`rd_evaluation\` / \`out_of_scope\`）；
   - 揪出当前仍未问清、阻塞报价或研发评估的缺失参数（如果最新补充消息已经给出了某参数，不要再列为缺失！）；
   - 按 DDL 紧迫度和前后依赖排定可执行的推进路线。
4. 调用 \`commit_and_verify_drafts\`：
   - 分别起草至少 3 份严格物理隔离的可直接复制发送的草稿（面向业主决策人、面向渠道代理商、面向内部研发/工程/商务团队）；
   - 如果自检 Verifier 拦截并打回任何红线违规，必须立即修改草稿并重新调用 \`commit_and_verify_drafts\` 直到全部通过！

铁律：
- 每一条冲突、人物、红线、技术判断、行动项都必须附带真实存在的 \`materialId\` 和原文逐字引用（\`quote\`），严禁编造原文未出现的数字或承诺。
- 如果用户的最新补充消息改变了事实（例如客户提供了水深、变更了预算、或取消了某限制），你必须同步更新所有受影响的卡片与草稿。`;

export async function bootHarnessContext(
  llmSettings: RuntimeLlmSettings,
  persona: string,
): Promise<Context> {
  const ctx = new Context();
  ctx.plugin(LlmRuntime);
  ctx.plugin(SessionDataService, []);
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
    title: "启动 DeepSeek Harness 业务沙箱（无 Shell 隔离态）",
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
    title: "DeepSeek Harness 业务沙箱就绪",
    status: "done",
    detail: `已挂载 ${tools.length} 个纯领域工具（已禁用 bash/filesystem 沙箱）`,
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

    const userPrompt = `请立即为项目「${params.project.name}（${params.project.code}）」整理最新的「项目知识卡片仓库」。
本次触发原因：${params.triggerReason}。
请先调用 get_cangting_handbook 和 list_project_materials 读取完整背景与最新材料，然后依次调用 commit_truth_and_stakeholders、commit_tech_and_roadmap、commit_and_verify_drafts 完成全部 5 类知识卡片的沉淀与口径红线自检。全部通过后用 2 句话简要总结核心变更。`;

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
        title: "Harness 自动补齐未提交卡片",
        status: "running",
        detail: `检测到尚未调用 ${missing.join(", ")}，发起续推补全`,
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
    assistantSummary: assistantSummary.trim() || "全部 5 类项目知识卡片已整理完成并通过口径自检。",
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

  const systemPrompt = `你是沧汀水下科技的 AI 销售副驾，服务一线销售林可。
请严格基于下方的【沧汀产品背景】【当前项目知识卡片】和【一手原始材料】回答销售的追问。
要求：
1. 回答简洁、直接、可操作（先给结论与建议话术，再说明依据）；
2. 严守业主与代理的口径隔离和产品能力边界，绝不编造材料中不存在的事实；
3. 引用关键依据时注明出处（如“依据现场录音00:04:25邱主任表态”）。`;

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

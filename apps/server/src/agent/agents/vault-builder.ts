import crypto from "node:crypto";
import type { AgentTraceEvent, KnowledgeVault } from "@cangting/shared";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import type { MaterialRow, ProjectRow } from "../../db/schema.js";
import { SYSTEM_PERSONA } from "../prompts/vault-builder.js";
import { bootHarnessContext } from "../runtime/context.js";
import { type RuntimeLlmSettings, resolveLlmSettings } from "../runtime/settings.js";
import type { VaultBuilderState } from "../tools/builder/context.js";
import { createSalesDomainTools } from "../tools/builder/registry.js";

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

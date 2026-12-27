import crypto from "node:crypto";
import type { AgentTraceEvent, ArchiveExtractionOutput } from "@cangting/shared";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import type { MaterialRow, ProjectRow } from "../../db/schema.js";
import { ARCHIVE_EXTRACTION_PERSONA } from "../prompts/archive.js";
import { bootHarnessContext } from "../runtime/context.js";
import { type RuntimeLlmSettings, resolveLlmSettings } from "../runtime/settings.js";
import { createArchiveExtractionTools } from "../tools/archive/registry.js";

export interface ArchiveExtractionInput {
  project: ProjectRow;
  material: MaterialRow;
  materials?: MaterialRow[];
  supplementNote?: string | null;
  existingMaterials: MaterialRow[];
  llmOverride?: Partial<RuntimeLlmSettings>;
  signal?: AbortSignal;
  onTrace?: (event: AgentTraceEvent) => void;
}

export interface ArchiveExtractionResult {
  output: ArchiveExtractionOutput;
  modelName: string;
  modelCalls: number;
  traceEvents: AgentTraceEvent[];
  waitingReason?: string;
}

export function redactSecrets(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[REDACTED]");
}

export function classifyArchiveError(err: unknown): {
  kind: "auth" | "transient" | "fatal";
  statusCode: number | null;
  message: string;
} {
  const rawMsg = err instanceof Error ? err.message : String(err);
  const message = redactSecrets(rawMsg);
  const statusCandidate =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: unknown }).status)
      : typeof err === "object" && err !== null && "statusCode" in err
        ? Number((err as { statusCode?: unknown }).statusCode)
        : Number.NaN;
  const statusCode = Number.isFinite(statusCandidate) ? statusCandidate : null;
  const transientFlag =
    typeof err === "object" &&
    err !== null &&
    "transient" in err &&
    Boolean((err as { transient?: unknown }).transient);

  if (
    statusCode === 401 ||
    statusCode === 403 ||
    /\b(401|403)\b|invalid[_\s-]?api[_\s-]?key|unauthorized|incorrect api key/i.test(rawMsg)
  ) {
    return { kind: "auth", statusCode: statusCode ?? 401, message };
  }
  if (
    transientFlag ||
    statusCode === 429 ||
    (statusCode !== null && statusCode >= 500 && statusCode <= 599) ||
    /\b(429|500|502|503|504)\b|rate limit|timeout|timed out|ECONNRESET|ETIMEDOUT|temporarily unavailable/i.test(
      rawMsg,
    )
  ) {
    return { kind: "transient", statusCode, message };
  }
  return { kind: "fatal", statusCode, message };
}

export type ArchiveExtractorFn = (
  input: ArchiveExtractionInput,
) => Promise<ArchiveExtractionResult>;

let testExtractorOverride: ArchiveExtractorFn | null = null;

export function setArchiveExtractorForTest(fn: ArchiveExtractorFn | null): void {
  testExtractorOverride = fn;
}

export async function runArchiveExtractionAgent(
  input: ArchiveExtractionInput,
): Promise<ArchiveExtractionResult> {
  if (testExtractorOverride) {
    return testExtractorOverride(input);
  }

  const llmSettings = resolveLlmSettings(input.llmOverride);
  if (!llmSettings.apiKey) {
    return {
      output: {
        confidence: "low",
        reason: "未检测到模型 API Key，任务已挂起等待配置模型后继续整理",
        people: [],
        facts: [],
        drafts: [],
      },
      modelName: llmSettings.model,
      modelCalls: 0,
      traceEvents: [],
      waitingReason: "missing_api_key",
    };
  }

  const evidenceMaterials =
    input.materials && input.materials.length > 0 ? input.materials : [input.material];
  const traceEvents: AgentTraceEvent[] = [];
  const emit = (ev: AgentTraceEvent) => {
    traceEvents.push(ev);
    input.onTrace?.(ev);
  };

  let committed: ArchiveExtractionOutput | null = null;
  let agentError: unknown = null;
  let modelCalls = 0;

  const ctx = await bootHarnessContext(llmSettings, ARCHIVE_EXTRACTION_PERSONA);
  const tools = createArchiveExtractionTools({
    project: input.project,
    materials: evidenceMaterials,
    supplementNote: input.supplementNote,
    onTrace: emit,
    onCommitted: (out) => {
      committed = out;
    },
  });
  for (const tool of tools) {
    ctx.tools.register(tool);
  }

  try {
    const sessionId = SessionId(`archive_${input.project.id}_${crypto.randomUUID().slice(0, 8)}`);
    const handle = await ctx.agents.create({
      sessionId,
      agentOptions: {
        provider: "openai-compat",
        model: llmSettings.model,
        maxTokens: 3000,
      },
      signal: input.signal,
    });
    const { agent } = handle;

    if (input.signal) {
      input.signal.addEventListener(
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
      if (payload.frame.type === "start") {
        modelCalls += 1;
      }
    });

    agent.followup(
      createUserMessage({
        content: [
          {
            type: "text",
            text: `请先调用 read_archive_input 读取项目「${input.project.name}」的新增原件（materialId=${input.material.id}），提取其中明确的人物和带逐字引用的事实，每个本项目明确承诺或待核实的行动单列 confirmed_action，subject 为承诺方，predicate 为具体动作，value 为交付内容和时间，title 为简短行动。填写 commitment：owner 谁答应、targetParty 答应谁、side 按承诺方分我方销售、客户、内部协作或待确认（枚举我方|客户|内部|待确认），deadline 逐字保留日期时间。人名和时间只摘录原话，不明填待确认，含糊或指代不清标 pending，不推算日期。排除建议、已完成、取消及其他项目行动。预算估算与上限分开，客户意向、请求、暂缓、独立推进、研发未确认、点位测量及风险分别逐句摘录，不得把请求或意向当成承诺。然后调用 commit_archive_extraction 提交。`,
          },
        ],
        source: { kind: "user" },
      }),
    );

    await agent.whenIdle();

    if (!committed && !agentError && !input.signal?.aborted) {
      agent.followup(
        createUserMessage({
          content: [
            {
              type: "text",
              text: "请立即调用 commit_archive_extraction 提交提取结果，不要仅用纯文本回复。",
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
    const rawMsg = agentError instanceof Error ? agentError.message : String(agentError);
    throw new Error(redactSecrets(rawMsg));
  }

  if (!committed) {
    return {
      output: {
        confidence: "low",
        reason: "模型未提交结构化归档提取结果，任务已挂起等待确认",
        people: [],
        facts: [],
        drafts: [],
      },
      modelName: llmSettings.model,
      modelCalls: Math.max(1, modelCalls),
      traceEvents,
    };
  }

  return {
    output: committed,
    modelName: llmSettings.model,
    modelCalls: Math.max(1, modelCalls),
    traceEvents,
  };
}

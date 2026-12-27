import {
  type ContentBlock,
  type GenerateOptions,
  LlmAdapter,
  LlmError,
  type LlmModelInfo,
  type LlmProviderInfo,
  type RequestMessage,
  type StreamChunk,
  ToolCallId,
  attributionHeaders,
} from "@deepseek-ai/dsh-llm";

export interface OpenAICompatConfig {
  providerId?: string;
  providerName?: string;
  apiKey: string;
  baseURL: string;
  defaultModel: string;
}

interface OpenAIMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

function joinText(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function mapMessagesToOpenAI(messages: RequestMessage[], topSystem?: string): OpenAIMessage[] {
  const out: OpenAIMessage[] = [];
  if (topSystem?.trim()) {
    out.push({ role: "system", content: topSystem });
  }

  for (const msg of messages) {
    if (msg.role === "system") {
      const text = joinText(msg.content);
      if (text.trim()) {
        out.push({ role: "system", content: text });
      }
      continue;
    }
    if (msg.role === "developer") {
      const text = joinText(msg.content);
      if (text.trim()) {
        out.push({ role: "system", content: text });
      }
      continue;
    }
    if (msg.role === "user") {
      out.push({ role: "user", content: joinText(msg.content) || " " });
      continue;
    }
    if (msg.role === "assistant") {
      const text = joinText(msg.content);
      const toolCalls = msg.content
        .filter((b): b is Extract<ContentBlock, { type: "tool-call" }> => b.type === "tool-call")
        .map((tc) => ({
          id: String(tc.id),
          type: "function" as const,
          function: {
            name: tc.name,
            arguments: tc.arguments,
          },
        }));
      out.push({
        role: "assistant",
        content: text || (toolCalls.length > 0 ? null : ""),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
      continue;
    }
    if (msg.role === "tool") {
      out.push({
        role: "tool",
        tool_call_id: String(msg.toolCallId),
        content: joinText(msg.content) || "{}",
      });
    }
  }

  return out;
}

function normalizeEndpoint(baseURL: string): string {
  const trimmed = baseURL.replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) {
    return trimmed;
  }
  if (trimmed.endsWith("/v1")) {
    return `${trimmed}/chat/completions`;
  }
  return `${trimmed}/v1/chat/completions`;
}

export class OpenAICompatibleLlmAdapter extends LlmAdapter {
  private readonly cfg: Required<OpenAICompatConfig>;

  constructor(config: OpenAICompatConfig) {
    super();
    this.cfg = {
      providerId: config.providerId ?? "openai-compat",
      providerName: config.providerName ?? "OpenAI-Compatible LLM",
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      defaultModel: config.defaultModel,
    };
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.cfg.providerName };
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return [
      {
        provider,
        id: this.cfg.defaultModel,
        name: this.cfg.defaultModel,
        inputModalities: ["text"],
      },
    ];
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    if (!this.cfg.apiKey) {
      throw new LlmError(
        "LLM_API_KEY is not configured. Set LLM_API_KEY, LLM_BASE_URL, and LLM_MODEL in .env.",
        "AUTH",
      );
    }

    const endpoint = normalizeEndpoint(this.cfg.baseURL);
    const body: Record<string, unknown> = {
      model: options.model || this.cfg.defaultModel,
      messages: mapMessagesToOpenAI(options.messages, options.system),
      stream: true,
      temperature: options.temperature ?? 0.2,
    };

    if (options.maxTokens) {
      body.max_tokens = options.maxTokens;
    }
    if (options.stop?.length) {
      body.stop = options.stop;
    }
    if (options.tools?.length) {
      body.tools = options.tools.map((t) => ({
        type: "function",
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      body.tool_choice = "auto";
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        ...attributionHeaders(),
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.cfg.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: options.signal,
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      const code =
        response.status === 401 || response.status === 403
          ? "AUTH"
          : response.status === 429
            ? "RATE_LIMIT"
            : "SERVER";
      throw new LlmError(
        `Upstream LLM API error (${response.status}): ${errorBody.slice(0, 400)}`,
        code,
        { status: response.status },
      );
    }

    if (!response.body) {
      throw new LlmError("Upstream LLM response has no body stream", "TRANSPORT");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    let nextBlockIndex = 0;
    let textBlockIndex: number | null = null;
    let textBuffer = "";
    let reasoningBlockIndex: number | null = null;
    let reasoningBuffer = "";

    const toolBlocks = new Map<
      number,
      { blockIndex: number; id: ToolCallId; name: string; args: string }
    >();

    let rawFinishReason: string | null = null;
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).trim();
          buffer = buffer.slice(newlineIdx + 1);
          newlineIdx = buffer.indexOf("\n");

          if (!line || line.startsWith(":")) continue;
          if (!line.startsWith("data:")) continue;
          const dataStr = line.slice(5).trim();
          if (dataStr === "[DONE]") continue;

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(dataStr) as Record<string, unknown>;
          } catch {
            continue;
          }

          const usage = parsed.usage as
            | { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }
            | undefined;
          if (usage) {
            promptTokens = usage.prompt_tokens ?? promptTokens;
            completionTokens = usage.completion_tokens ?? completionTokens;
            totalTokens = usage.total_tokens ?? totalTokens;
          }

          const choices = parsed.choices as
            | Array<{
                delta?: {
                  content?: string | null;
                  reasoning_content?: string | null;
                  tool_calls?: Array<{
                    index?: number;
                    id?: string;
                    function?: { name?: string; arguments?: string };
                  }>;
                };
                finish_reason?: string | null;
              }>
            | undefined;

          const choice = choices?.[0];
          if (!choice) continue;

          if (choice.finish_reason) {
            rawFinishReason = choice.finish_reason;
          }

          const delta = choice.delta;
          if (!delta) continue;

          if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
            if (reasoningBlockIndex === null) {
              reasoningBlockIndex = nextBlockIndex++;
              yield { type: "block-start", index: reasoningBlockIndex, blockType: "reasoning" };
            }
            reasoningBuffer += delta.reasoning_content;
            yield {
              type: "reasoning-delta",
              index: reasoningBlockIndex,
              text: delta.reasoning_content,
            };
          }

          if (typeof delta.content === "string" && delta.content.length > 0) {
            if (textBlockIndex === null) {
              textBlockIndex = nextBlockIndex++;
              yield { type: "block-start", index: textBlockIndex, blockType: "text" };
            }
            textBuffer += delta.content;
            yield { type: "text-delta", index: textBlockIndex, text: delta.content };
          }

          if (Array.isArray(delta.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0;
              let entry = toolBlocks.get(idx);
              if (!entry) {
                const blockIndex = nextBlockIndex++;
                const callId = ToolCallId(tc.id || `call_${Date.now()}_${idx}`);
                entry = {
                  blockIndex,
                  id: callId,
                  name: tc.function?.name ?? "",
                  args: "",
                };
                toolBlocks.set(idx, entry);
                yield { type: "block-start", index: blockIndex, blockType: "tool-call" };
              }
              if (tc.function?.name && !entry.name) {
                entry.name = tc.function.name;
              }
              const argDelta = tc.function?.arguments ?? "";
              entry.args += argDelta;
              yield {
                type: "tool-call-delta",
                index: entry.blockIndex,
                id: entry.id,
                ...(tc.function?.name ? { name: tc.function.name } : {}),
                argumentsDelta: argDelta,
              };
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (reasoningBlockIndex !== null) {
      yield {
        type: "block-end",
        index: reasoningBlockIndex,
        block: { type: "reasoning", text: reasoningBuffer },
      };
    }

    if (textBlockIndex !== null) {
      yield {
        type: "block-end",
        index: textBlockIndex,
        block: { type: "text", text: textBuffer },
      };
    }

    for (const entry of toolBlocks.values()) {
      yield {
        type: "block-end",
        index: entry.blockIndex,
        block: {
          type: "tool-call",
          id: entry.id,
          name: entry.name,
          arguments: entry.args || "{}",
        },
      };
    }

    if (promptTokens > 0 || completionTokens > 0) {
      yield {
        type: "usage",
        usage: {
          inputTokens: promptTokens,
          outputTokens: completionTokens,
          ...(totalTokens > 0 ? { totalTokens } : {}),
        },
      };
    }

    const hasToolCalls = toolBlocks.size > 0;
    const reason =
      hasToolCalls || rawFinishReason === "tool_calls"
        ? ({ kind: "tool-calls" } as const)
        : rawFinishReason === "length"
          ? ({ kind: "max-tokens" } as const)
          : ({ kind: "stop" } as const);

    yield { type: "finish", reason };
  }
}

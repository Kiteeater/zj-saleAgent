import type { AppType } from "@cangting/server/src/app";
import type { AgentTraceEvent } from "@cangting/shared";
import { hc } from "hono/client";

export const apiClient = hc<AppType>("/");

export interface LlmOverrideConfig {
  apiKey?: string;
  baseURL?: string;
  model?: string;
}

export async function streamAgentRun(params: {
  projectId: string;
  triggerReason: string;
  llmOverride?: LlmOverrideConfig;
  signal: AbortSignal;
  onEvent: (event: AgentTraceEvent) => void;
}): Promise<void> {
  const response = await fetch(`/api/projects/${encodeURIComponent(params.projectId)}/agent/run`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify({
      triggerReason: params.triggerReason,
      ...(params.llmOverride?.apiKey ? { llmOverride: params.llmOverride } : {}),
    }),
    signal: params.signal,
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`Agent 请求失败 (${response.status}): ${text}`);
  }
  if (!response.body) {
    throw new Error("SSE 响应流不可用");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";

      for (const rawBlock of chunks) {
        const lines = rawBlock.split("\n");
        let dataLine = "";
        for (const line of lines) {
          if (line.startsWith("data:")) {
            dataLine += line.slice(5).trim();
          }
        }
        if (!dataLine) continue;
        try {
          const parsed = JSON.parse(dataLine) as AgentTraceEvent;
          params.onEvent(parsed);
        } catch {
          // Ignore malformed keepalive chunks
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

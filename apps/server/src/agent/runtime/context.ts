import { Context } from "@deepseek-ai/cordis";
import AgentRegistry from "@deepseek-ai/dsh-agent";
import AgentLoop from "@deepseek-ai/dsh-agent-loop";
import LlmRuntime from "@deepseek-ai/dsh-llm";
import { type SessionHeader, checkSessionLog } from "@deepseek-ai/dsh-session";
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
import { OpenAICompatibleLlmAdapter } from "../providers/openai-compatible.js";
import type { RuntimeLlmSettings } from "./settings.js";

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

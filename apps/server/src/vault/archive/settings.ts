import type { RuntimeLlmSettings } from "../../agent/runtime/settings.js";

const transientLlmOverrides = new Map<string, Partial<RuntimeLlmSettings>>();
export function setTransientOverride(
  taskId: string,
  llmOverride?: Partial<RuntimeLlmSettings>,
): void {
  if (!llmOverride) return;
  if (!llmOverride.apiKey && !llmOverride.baseURL && !llmOverride.model) return;
  transientLlmOverrides.set(taskId, {
    ...(llmOverride.apiKey ? { apiKey: llmOverride.apiKey } : {}),
    ...(llmOverride.baseURL ? { baseURL: llmOverride.baseURL } : {}),
    ...(llmOverride.model ? { model: llmOverride.model } : {}),
  });
}

export function getTransientOverride(taskId: string) {
  return transientLlmOverrides.get(taskId);
}

export function clearTransientOverride(taskId: string) {
  transientLlmOverrides.delete(taskId);
}

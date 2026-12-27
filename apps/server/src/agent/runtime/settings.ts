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

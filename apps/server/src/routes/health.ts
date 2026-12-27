import { Hono } from "hono";
import { resolveLlmSettings } from "../agent/runtime/settings.js";
import { isDemoSeedEnabled } from "./shared/demo-seed.js";

export const healthRoutes = new Hono().get("/health", (c) => {
  const cfg = resolveLlmSettings();
  return c.json({
    ok: true,
    llmConfigured: Boolean(cfg.apiKey),
    model: cfg.model,
    baseURL: cfg.baseURL,
    demoSeedEnabled: isDemoSeedEnabled(),
    harness: "@deepseek-ai/dsh-agent-loop@0.3.0-rc.5 (sandbox-free)",
  });
});

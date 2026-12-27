import type { AgentTraceEvent } from "@cangting/shared";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { askProjectAdvisor, prepareProjectRun, runProjectAgent } from "../services/agent.js";
import { getProject } from "../services/projects/projects.js";
import { llmOverrideSchema } from "./shared/llm-override.js";

const runAgentBodySchema = z.object({
  triggerReason: z.string().min(1).max(200).optional(),
  llmOverride: llmOverrideSchema,
});

const askBodySchema = z.object({
  question: z.string().min(1, "问题不能为空").max(2000),
  contextDocTitle: z.string().max(200).optional(),
  contextDocExcerpt: z.string().max(4000).optional(),
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(4000),
      }),
    )
    .max(10)
    .optional(),
  llmOverride: llmOverrideSchema,
});

export const agentRoutes = new Hono()
  .post("/:projectId/agent/run", zValidator("json", runAgentBodySchema), (c) => {
    const projectId = c.req.param("projectId");
    const body = c.req.valid("json");

    const run = prepareProjectRun(projectId);
    if (!run) {
      return c.json({ error: "项目不存在" }, 404);
    }

    return streamSSE(c, async (stream) => {
      const abortController = new AbortController();
      stream.onAbort(() => {
        abortController.abort();
      });

      const sendEvent = async (event: AgentTraceEvent) => {
        await stream.writeSSE({
          event: event.type,
          data: JSON.stringify(event),
        });
      };

      await runProjectAgent(run, body, abortController.signal, sendEvent);
    });
  })
  .post("/:projectId/ask", zValidator("json", askBodySchema), async (c) => {
    const projectId = c.req.param("projectId");
    const body = c.req.valid("json");

    const project = getProject(projectId);
    if (!project) {
      return c.json({ error: "项目不存在" }, 404);
    }

    try {
      const result = await askProjectAdvisor(project, body);
      return c.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return c.json({ error: message }, 400);
    }
  });

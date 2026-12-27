import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { toLosslessJson } from "../json.js";

export function createExplainImpactTool(projectId: string, conversationId = "default") {
  return defineTool({
    name: "explainImpact",
    description: "查看当前项目最近变化、影响和待确认项。建议不能当作已发生的事实。",
    parameters: {},
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val) }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      const { listArchiveJobs } = await import("../../../vault/archive-jobs.js");
      return toLosslessJson(
        listArchiveJobs(projectId)
          .filter((j) => j.conversationId === conversationId && j.answer)
          .slice(0, 5)
          .map((j) => ({ answer: j.answer, events: j.businessEvents })),
      );
    },
  });
}

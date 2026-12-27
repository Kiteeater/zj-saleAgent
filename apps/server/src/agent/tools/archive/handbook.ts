import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { CANGTING_HANDBOOK } from "../../../vault/cangting-policy.js";
import { toLosslessJson } from "../json.js";
import type { ArchiveToolContext } from "./context.js";

export function createHandbookTool({ onTrace }: ArchiveToolContext) {
  return defineTool({
    name: "get_cangting_handbook",
    description: "读取沧汀产品手册与行业术语对照表。",
    parameters: {},
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "get_cangting_handbook",
        summary: "读取沧汀产品与术语规范",
        timestamp: Date.now(),
      });
      onTrace({
        type: "tool_result",
        toolName: "get_cangting_handbook",
        summary: "已加载术语与产品规范",
        timestamp: Date.now(),
      });
      return toLosslessJson(CANGTING_HANDBOOK);
    },
  });
}

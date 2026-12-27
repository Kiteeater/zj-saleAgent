import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { queryProjectFacts } from "../../../vault/chat-repository.js";

import { toLosslessJson } from "../json.js";
import type { ChatToolContext } from "./context.js";

export function createVaultQueryFactsTool({ project, onTrace }: ChatToolContext) {
  return defineTool({
    name: "vault_query_facts",
    description: "只读查询当前项目已入库的结构化事实（支持按状态、关键词筛选与查看替代链）。",
    parameters: {
      keyword: { type: "string", description: "可选过滤关键词" },
      status: {
        type: "string",
        enum: ["verified", "inferred", "pending", "disputed"],
        description: "可选事实状态筛选",
      },
      includeSuperseded: { type: "boolean", description: "是否包含已被新事实替代的历史条目" },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_query_facts",
        summary: `查已记录的事实${args.keyword ? `：「${args.keyword}」` : ""}`,
        timestamp: Date.now(),
      });
      const rows = queryProjectFacts(project.id, args);
      onTrace({
        type: "tool_result",
        toolName: "vault_query_facts",
        summary: `找到 ${rows.length} 条记录`,
        timestamp: Date.now(),
      });
      return toLosslessJson({
        facts: rows.map((f) => ({
          id: f.id,
          subject: f.subject,
          predicate: f.predicate,
          value: f.value,
          status: f.status,
          title: f.title,
          statement: f.statement,
          validFrom: f.validFrom,
          validUntil: f.validUntil,
          supersedesFactId: f.supersedesFactId,
          supersededByFactId: f.supersededByFactId,
          sources: f.sourcesJson,
          anchors: f.evidenceJson,
        })),
      });
    },
  });
}

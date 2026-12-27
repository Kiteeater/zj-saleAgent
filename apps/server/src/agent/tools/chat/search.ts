import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { searchVault } from "../../../vault/vault-manager.js";
import { toLosslessJson } from "../json.js";
import type { ChatToolContext } from "./context.js";

export function createVaultSearchTool({ project, onTrace }: ChatToolContext) {
  return defineTool({
    name: "vault_search",
    description:
      "在 Vault 笔记、原始材料和人物档案中按关键词检索（内置 ASR/术语别名扩展，如栏屋山↔拦污栅）。",
    parameters: {
      query: { type: "string", required: true, description: "搜索关键词" },
      category: {
        type: "string",
        enum: ["all", "notes", "materials", "people"],
        description: "限定搜索范围，默认 all",
      },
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
        toolName: "vault_search",
        summary: `搜索「${args.query}」`,
        timestamp: Date.now(),
      });

      const hits = searchVault({
        query: args.query,
        projectId: project.id,
        category: args.category ?? "all",
      });

      onTrace({
        type: "tool_result",
        toolName: "vault_search",
        summary: `命中 ${hits.length} 条相关片段`,
        timestamp: Date.now(),
      });

      return toLosslessJson({ query: args.query, hits });
    },
  });
}

import { defineTool } from "@deepseek-ai/dsh-tools";
import { CANGTING_HANDBOOK } from "../../../vault/cangting-policy.js";
import type { BuilderToolContext } from "./context.js";

export function createGetCangtingHandbookTool({ project, onTrace }: BuilderToolContext) {
  return defineTool({
    name: "get_cangting_handbook",
    description:
      "查询沧汀水下科技的产品手册（「汐眼 S2」标准包 vs 选配项）、内部协同边界（工程排期、研发评估、商务口径隔离）及行业术语对照表。",
    parameters: {},
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "get_cangting_handbook",
        summary: "查看「汐眼 S2」产品边界和行业术语",
        timestamp: Date.now(),
      });
      const result = {
        ...CANGTING_HANDBOOK,
        projectBackground: project.companyBackground,
      };
      onTrace({
        type: "tool_result",
        toolName: "get_cangting_handbook",
        summary: "已读取标配清单、4 条内部红线和术语表",
        timestamp: Date.now(),
      });
      return result;
    },
  });
}

import { defineTool } from "@deepseek-ai/dsh-tools";
import type { BuilderToolContext } from "./context.js";

export function createListProjectMaterialsTool({
  project,
  materials,
  onTrace,
}: BuilderToolContext) {
  return defineTool({
    name: "list_project_materials",
    description:
      "读取当前项目已同步的全部多源原始材料（原项目卡、录音转写、随记、多方微信聊天、用户补充信息）及精确的 materialId，用于证据溯源。",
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
        toolName: "list_project_materials",
        summary: `读取 ${materials.length} 份已同步的现场与多方沟通材料`,
        timestamp: Date.now(),
      });
      const result = {
        project: {
          id: project.id,
          code: project.code,
          name: project.name,
          ownerOrg: project.ownerOrg,
          channelOrg: project.channelOrg,
          salesRep: project.salesRep,
          oldStage: project.currentStage,
          oldEstimatedAmount: project.estimatedAmount,
        },
        materials: materials.map((m) => ({
          materialId: m.id,
          type: m.type,
          title: m.title,
          sourceAuthor: m.sourceAuthor,
          recordedAt: m.recordedAt,
          isUserAdded: m.isUserAdded,
          content: m.content,
        })),
      };
      onTrace({
        type: "tool_result",
        toolName: "list_project_materials",
        summary: `已载入 ${materials.length} 份原始证据源（含 ${materials.filter((m) => m.isUserAdded).length} 份用户动态补充）`,
        timestamp: Date.now(),
      });
      return result;
    },
  });
}

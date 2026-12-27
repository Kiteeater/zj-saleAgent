import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { toLosslessJson } from "../json.js";
import type { ArchiveToolContext } from "./context.js";

export function createReadInputTool({
  project,
  materials,
  supplementNote,
  onTrace,
}: ArchiveToolContext) {
  return defineTool({
    name: "read_archive_input",
    description:
      "读取当前项目元数据与本次待归档只读原件列表（materials[]）及独立补充说明（supplementNote，严禁引用为事实证据）。",
    parameters: {},
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      const totalChars = materials.reduce((sum, m) => sum + m.content.length, 0);
      onTrace({
        type: "tool_call",
        toolName: "read_archive_input",
        summary: `读取 ${materials.length} 份原件`,
        timestamp: Date.now(),
      });
      onTrace({
        type: "tool_result",
        toolName: "read_archive_input",
        summary: `已载入 ${materials.length} 份原件（${totalChars} 字）`,
        timestamp: Date.now(),
      });
      return toLosslessJson({
        project: {
          id: project.id,
          code: project.code,
          name: project.name,
          ownerOrg: project.ownerOrg,
          currentStage: project.currentStage,
        },
        materials: materials.map((m) => ({
          materialId: m.id,
          title: m.title,
          recordedAt: m.recordedAt,
          content: m.content,
        })),
        supplementNote: supplementNote || null,
        evidenceRule:
          "只能从 materials[] 的正文中逐字引用 evidence.quote；禁止引用 supplementNote，禁止引用其他项目材料。",
      });
    },
  });
}

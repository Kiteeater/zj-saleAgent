import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { listProjectMaterials } from "../../../db/material-repository.js";

import { resolveStrictEvidenceQuote } from "../../../vault/impact-planner.js";
import { toLosslessJson } from "../json.js";
import { anchorToCitation } from "./citation.js";
import type { ChatToolContext } from "./context.js";

export function createVaultCiteEvidenceTool({ project, onTrace, onCitation }: ChatToolContext) {
  return defineTool({
    name: "vault_cite_evidence",
    description:
      "校验并登记一条只读证据引用（逐字校验原件归属、偏移、段落或表格单元格坐标），仅通过校验的引用会被展示。",
    parameters: {
      materialId: { type: "string", required: true, description: "当前项目内的材料 ID" },
      materialTitle: { type: "string", description: "材料标题" },
      quote: { type: "string", required: true, description: "逐字连续原句" },
      factId: { type: "string", description: "可选关联事实 ID" },
      speaker: { type: "string", description: "可选发言人" },
      timestamp: { type: "string", description: "可选原文时间戳" },
      paragraphIndex: { type: "number", description: "可选段落编号" },
      sheetName: { type: "string", description: "可选工作表名称" },
      cellRef: { type: "string", description: "可选单元格坐标，如 B2" },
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
        toolName: "vault_cite_evidence",
        summary: `核验引用：${args.materialId}`,
        timestamp: Date.now(),
      });
      const materials = listProjectMaterials(project.id);
      const materialMap = new Map(materials.map((m) => [m.id, m]));
      const mat = materialMap.get(args.materialId);
      const checked = resolveStrictEvidenceQuote(
        {
          materialId: args.materialId,
          materialTitle: args.materialTitle || mat?.title || args.materialId,
          quote: args.quote,
          speaker: args.speaker,
          timestamp: args.timestamp,
          paragraphIndex: args.paragraphIndex,
          sheetName: args.sheetName,
          cellRef: args.cellRef,
        },
        materialMap,
        project.id,
      );
      if (!checked.ok) {
        onTrace({
          type: "tool_result",
          toolName: "vault_cite_evidence",
          summary: `引用校验未通过：${checked.error}`,
          timestamp: Date.now(),
        });
        return toLosslessJson({ ok: false, error: checked.error });
      }
      const citation = anchorToCitation(checked.anchor, args.factId);
      onCitation?.(citation);
      onTrace({
        type: "tool_result",
        toolName: "vault_cite_evidence",
        summary: `已登记校验引用 ${citation.materialId}#L${citation.lineStart ?? 1}`,
        timestamp: Date.now(),
      });
      return toLosslessJson({ ok: true, citation });
    },
  });
}

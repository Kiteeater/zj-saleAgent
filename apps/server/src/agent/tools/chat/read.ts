import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { findProjectMaterial, materialExists } from "../../../db/material-repository.js";

import { getVaultNote } from "../../../vault/vault-manager.js";
import { toLosslessJson } from "../json.js";
import type { ChatToolContext } from "./context.js";

export function createVaultReadTool({ project, onTrace, linkedPersonIds }: ChatToolContext) {
  return defineTool({
    name: "vault_read",
    description:
      "读取当前项目 Vault Markdown 笔记（传 path）或原始材料（传 materialId）的完整正文。",
    parameters: {
      pathOrMaterialId: {
        type: "string",
        required: true,
        description:
          "笔记路径（如 projects/CT-26114-yanhu/02-项目进展与快照.md）或材料 ID（如 mat-c-transcript）",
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
        toolName: "vault_read",
        summary: `读取内容：${args.pathOrMaterialId}`,
        timestamp: Date.now(),
      });

      const mat = findProjectMaterial(project.id, args.pathOrMaterialId);
      if (mat) {
        onTrace({
          type: "tool_result",
          toolName: "vault_read",
          summary: `已读取原始材料「${mat.title}」（${mat.content.length}字）`,
          timestamp: Date.now(),
        });
        return toLosslessJson({
          kind: "material",
          materialId: mat.id,
          title: mat.title,
          sourceAuthor: mat.sourceAuthor,
          recordedAt: mat.recordedAt,
          content: mat.content,
        });
      }

      if (materialExists(args.pathOrMaterialId)) {
        return toLosslessJson({
          ok: false,
          error: `禁止跨项目读取材料：${args.pathOrMaterialId}`,
        });
      }

      try {
        const note = getVaultNote(args.pathOrMaterialId);
        if (note) {
          const allowed =
            (note.category === "rules" && note.projectId === null) ||
            (note.category === "projects" && note.projectId === project.id) ||
            (note.category === "people" &&
              Boolean(note.personId && linkedPersonIds.has(note.personId)));
          if (!allowed) {
            return toLosslessJson({
              ok: false,
              error: `禁止跨项目读取笔记：${args.pathOrMaterialId}`,
            });
          }
          onTrace({
            type: "tool_result",
            toolName: "vault_read",
            summary: `已读取 Vault 笔记「${note.path}」（v${note.version}）`,
            timestamp: Date.now(),
          });
          return toLosslessJson({ kind: "note", ...note });
        }
      } catch {}

      return toLosslessJson({
        ok: false,
        error: `未找到路径或材料 ID：${args.pathOrMaterialId}`,
      });
    },
  });
}

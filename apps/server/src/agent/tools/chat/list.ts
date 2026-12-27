import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { orderedProjectMaterials } from "../../../db/material-repository.js";
import { listLinkedPeople } from "../../../vault/chat-repository.js";

import { getVaultTree } from "../../../vault/vault-manager.js";
import { toLosslessJson } from "../json.js";
import type { ChatToolContext } from "./context.js";

export function createVaultListTool({ project, onTrace, linkedPersonIds }: ChatToolContext) {
  return defineTool({
    name: "vault_list",
    description: "列出当前项目的 Vault Markdown 文件树、原始材料清单与人物未读/红线状态。",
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
        toolName: "vault_list",
        summary: "查看档案目录、原始材料和人物提醒",
        timestamp: Date.now(),
      });

      const notes = getVaultTree(project.id);
      const materials = orderedProjectMaterials(project.id).map((m) => ({
        materialId: m.id,
        type: m.type,
        title: m.title,
        sourceAuthor: m.sourceAuthor,
        recordedAt: m.recordedAt,
        charCount: m.content.length,
        isUserAdded: m.isUserAdded,
      }));
      const people = listLinkedPeople(linkedPersonIds).map((p) => ({
        id: p.id,
        name: p.name,
        roleType: p.roleType,
        hasUnreadUpdate: p.hasUnreadUpdate,
        hasRedlineAlert: p.hasRedlineAlert,
        unreadSummary: p.unreadSummary,
        notePath: p.notePath,
      }));

      onTrace({
        type: "tool_result",
        toolName: "vault_list",
        summary: `共有 ${notes.length} 篇笔记、${materials.length} 份原件、${people.length} 位相关人员`,
        timestamp: Date.now(),
      });

      return toLosslessJson({ notes, materials, people });
    },
  });
}

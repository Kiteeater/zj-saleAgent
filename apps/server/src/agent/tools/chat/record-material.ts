import crypto from "node:crypto";
import type { SourceMaterialType } from "@cangting/shared";
import { defineTool } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { countProjectMaterials, insertMaterial } from "../../../db/material-repository.js";
import type { MaterialRow } from "../../../db/schema.js";

import { flagPeopleUnreadFromMaterials } from "../../../vault/vault-manager.js";
import { toLosslessJson } from "../json.js";
import type { ChatToolContext } from "./context.js";

export function createVaultRecordMaterialNoteTool({
  project,
  onTrace,
  onPeopleChange,
}: ChatToolContext) {
  return defineTool({
    name: "vault_record_material_note",
    description:
      "当用户在聊天中口头补充了新的现场线索（未上传文件）时，将其写入原始材料证据池，并自动点亮提及人物的未读蓝点。",
    parameters: {
      title: { type: "string", required: true, description: "简明标题" },
      sourceAuthor: { type: "string", required: true, description: "来源人/渠道" },
      type: {
        type: "string",
        enum: ["wechat_chat", "field_note", "transcript", "table_data", "other"],
        description: "材料类型",
      },
      content: { type: "string", required: true, description: "记录的原文或事实内容" },
    },
    output: {
      schema: { type: "json" },
      render: (_args, val) => [{ type: "text", text: JSON.stringify(val, null, 2) }],
    },
    async execute(args, exec): Promise<JsonValue> {
      exec.signal.throwIfAborted();
      onTrace({
        type: "tool_call",
        toolName: "vault_record_material_note",
        summary: `记录新消息：「${args.title}」`,
        timestamp: Date.now(),
      });

      const existingCount = countProjectMaterials(project.id);
      const now = Date.now();
      const row: MaterialRow = {
        id: `mat-chat-${crypto.randomUUID().slice(0, 8)}`,
        projectId: project.id,
        type: (args.type ?? "field_note") as SourceMaterialType,
        title: args.title,
        sourceAuthor: args.sourceAuthor,
        recordedAt: new Date(now).toLocaleString("zh-CN", {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        }),
        content: args.content,
        isUserAdded: true,
        sortOrder: existingCount + 1,
        updatedAt: now,
      };
      insertMaterial(row);
      const alerted = flagPeopleUnreadFromMaterials(project.id, [row]);
      if (alerted.length > 0) {
        onPeopleChange(alerted);
      }

      onTrace({
        type: "tool_result",
        toolName: "vault_record_material_note",
        summary: `已保存原件 ${row.id}，提醒了 ${alerted.length} 位相关人员`,
        timestamp: Date.now(),
      });

      return toLosslessJson({
        ok: true,
        materialId: row.id,
        affectedPeople: alerted,
      });
    },
  });
}

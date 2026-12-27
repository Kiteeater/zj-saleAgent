import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import { getLinkedPersonIdsForProject } from "../../../vault/chat-repository.js";

import { createVaultCiteEvidenceTool } from "./cite-evidence.js";
import type { ChatToolContext } from "./context.js";
import { createExplainImpactTool } from "./explain-impact.js";
import { createVaultListTool } from "./list.js";
import { createVaultPatchNoteTool } from "./patch-note.js";
import { createVaultQueryFactsTool } from "./query-facts.js";
import { createVaultReadTool } from "./read.js";
import { createVaultRecordMaterialNoteTool } from "./record-material.js";
import { createVaultSearchTool } from "./search.js";

export function createVaultChatTools({
  readonlyOnly = true,
  ...params
}: Omit<ChatToolContext, "linkedPersonIds"> & {
  readonlyOnly?: boolean;
  conversationId?: string;
}): ToolDefinition[] {
  const context = {
    ...params,
    linkedPersonIds: getLinkedPersonIdsForProject(params.project.id, params.project.code),
  };
  const baseTools = [
    createVaultListTool(context),
    createVaultSearchTool(context),
    createVaultQueryFactsTool(context),
    createVaultCiteEvidenceTool(context),
    createVaultReadTool(context),
  ];
  return readonlyOnly
    ? [...baseTools, createExplainImpactTool(params.project.id, params.conversationId)]
    : [...baseTools, createVaultPatchNoteTool(context), createVaultRecordMaterialNoteTool(context)];
}

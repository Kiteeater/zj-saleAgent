import type { ConversationScope } from "@cangting/shared";
import {
  attachMessageToConversation,
  updateConversationScope,
} from "../../db/conversation-repository.js";
import type { ConversationRow } from "../../db/schema.js";
import { submitArchiveJob } from "../../vault/archive-jobs.js";

export { findConversation } from "../../db/conversation-repository.js";

export function archiveConversationTurn(
  conv: ConversationRow,
  scope: ConversationScope,
  input: Parameters<typeof submitArchiveJob>[0],
) {
  const conversationId = conv.id;
  const submitted = submitArchiveJob({ ...input, conversationId });
  if (submitted.userMessage) {
    attachMessageToConversation(submitted.userMessage.id, conversationId, scope);
  }
  updateConversationScope(conversationId, conv.defaultProjectId ?? input.projectId, scope);

  return submitted;
}

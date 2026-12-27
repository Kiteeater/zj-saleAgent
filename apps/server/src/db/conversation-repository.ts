import type { ConversationScope } from "@cangting/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "./index.js";
import { chatMessages, conversations } from "./schema.js";

export function findConversation(conversationId: string) {
  return db.select().from(conversations).where(eq(conversations.id, conversationId)).get();
}

export function listConversationMessages(projectId: string, conversationIds: string[]) {
  return db
    .select()
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.projectId, projectId),
        inArray(chatMessages.conversationId, conversationIds),
      ),
    )
    .orderBy(asc(chatMessages.createdAt))
    .all();
}

export function attachMessageToConversation(
  messageId: string,
  conversationId: string,
  scope: ConversationScope,
) {
  db.update(chatMessages)
    .set({ conversationId, scopeJson: scope })
    .where(eq(chatMessages.id, messageId))
    .run();
}

export function updateConversationScope(
  conversationId: string,
  defaultProjectId: string,
  scope: ConversationScope,
) {
  db.update(conversations)
    .set({ defaultProjectId, lastScopeJson: scope, updatedAt: Date.now() })
    .where(eq(conversations.id, conversationId))
    .run();
}

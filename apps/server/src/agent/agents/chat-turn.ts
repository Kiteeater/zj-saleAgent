import type { ChatStreamEvent } from "@cangting/shared";
import type { ProjectRow } from "../../db/schema.js";
import type { RuntimeLlmSettings } from "../runtime/settings.js";

export interface ChatTurnInput {
  project: ProjectRow;
  message: string;
  mode?: "auto" | "chat" | "ingest";
  readonlyOnly?: boolean;
  operatorHeader?: string;
  legacyThread?: boolean;
  reference?: string;
  conversationId?: string;
  uploads?: Array<{ fileName: string; buffer: Buffer }>;
  llmOverride?: Partial<RuntimeLlmSettings>;
  signal?: AbortSignal;
  onEvent: (event: ChatStreamEvent) => void | Promise<void>;
}

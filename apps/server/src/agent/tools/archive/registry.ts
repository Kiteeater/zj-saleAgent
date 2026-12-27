import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import { createCommitExtractionTool } from "./commit-extraction.js";
import type { ArchiveToolContext } from "./context.js";
import { createHandbookTool } from "./handbook.js";
import { createReadInputTool } from "./read-input.js";

export function createArchiveExtractionTools(context: ArchiveToolContext): ToolDefinition[] {
  return [
    createHandbookTool(context),
    createReadInputTool(context),
    createCommitExtractionTool(context),
  ];
}

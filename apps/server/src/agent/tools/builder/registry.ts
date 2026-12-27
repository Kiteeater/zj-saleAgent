import type { ToolDefinition } from "@deepseek-ai/dsh-tools";
import { createCommitTechAndRoadmapTool } from "./commit-roadmap.js";
import { createCommitTruthAndStakeholdersTool } from "./commit-truth.js";
import type { BuilderToolContext } from "./context.js";
import { createGetCangtingHandbookTool } from "./handbook.js";
import { createListProjectMaterialsTool } from "./list-materials.js";
import { createCommitAndVerifyDraftsTool } from "./verify-drafts.js";

export function createSalesDomainTools(context: BuilderToolContext): ToolDefinition[] {
  return [
    createGetCangtingHandbookTool(context),
    createListProjectMaterialsTool(context),
    createCommitTruthAndStakeholdersTool(context),
    createCommitTechAndRoadmapTool(context),
    createCommitAndVerifyDraftsTool(context),
  ];
}

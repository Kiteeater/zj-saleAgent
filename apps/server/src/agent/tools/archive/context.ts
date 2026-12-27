import type { AgentTraceEvent, ArchiveExtractionOutput } from "@cangting/shared";
import type { MaterialRow, ProjectRow } from "../../../db/schema.js";

export interface ArchiveToolContext {
  project: ProjectRow;
  materials: MaterialRow[];
  supplementNote?: string | null;
  onTrace: (event: AgentTraceEvent) => void;
  onCommitted: (output: ArchiveExtractionOutput) => void;
}

import type { AgentTraceEvent, KnowledgeVault } from "@cangting/shared";
import type { MaterialRow, ProjectRow } from "../../../db/schema.js";

export interface VaultBuilderState {
  truthReconciliation?: KnowledgeVault["truthReconciliation"];
  stakeholderProtocol?: KnowledgeVault["stakeholderProtocol"];
  techBoundary?: KnowledgeVault["techBoundary"];
  actionRoadmap?: KnowledgeVault["actionRoadmap"];
  isolatedDrafts?: KnowledgeVault["isolatedDrafts"];
  policyViolationsIntercepted: number;
  draftRevisionAttempts: number;
  lastViolations: string[];
}

export interface BuilderToolContext {
  project: ProjectRow;
  materials: MaterialRow[];
  state: VaultBuilderState;
  onTrace: (event: AgentTraceEvent) => void;
}

import type { ArchiveGroupCounts, PendingConfirmation } from "@cangting/shared";
import type {
  AnchoredEvidenceLocation,
  ArchiveDecisionKind,
  ArchiveExtractionOutput,
  ArchiveImpactPlan,
  FactSourceRecord,
  KnowledgeVault,
  PublishManifestFile,
} from "@cangting/shared";
import type { ProjectRow } from "../../../db/schema.js";
import type { ConfirmationResolution } from "../../impact-planner.js";
import type { RenderedBlockOutcome } from "../../note-blocks.js";

export interface ValidatedPersonChange {
  id: string;
  slug: string;
  name: string;
  aliases: string[];
  org: string;
  roleType: ArchiveExtractionOutput["people"][number]["roleType"];
  relationLabel: string;
  stance: string;
  coreConcerns: string[];
  redlines: string[];
  mustNotMention: string[];
  notePath: string;
  anchors: AnchoredEvidenceLocation[];
  unreadSummary: string;
}

export interface ValidatedFactChange {
  id: string;
  category: ArchiveExtractionOutput["facts"][number]["category"];
  subject: string;
  predicate: string;
  value: string;
  status: ArchiveExtractionOutput["facts"][number]["status"];
  title: string;
  statement: string;
  severity: ArchiveExtractionOutput["facts"][number]["severity"];
  relatedPeople: string[];
  anchors: AnchoredEvidenceLocation[];
  sources: FactSourceRecord[];
  validFrom: string | null;
  validUntil: string | null;
  supersedesFactId: string | null;
  supersededByFactId: string | null;
}

export interface CandidateFileEntry {
  meta: PublishManifestFile;
  content: string;
  tags: string[];
  wikilinks: string[];
  blocks?: RenderedBlockOutcome[];
}

export interface PartialPublishPendingMeta {
  waitingReason: string;
  pendingConfirmation: PendingConfirmation;
  groupCounts: ArchiveGroupCounts;
  publishedPlanItemIds: string[];
  pendingPlanItemIds: string[];
}

export interface PublishCandidatePayload {
  actions?: KnowledgeVault["actionRoadmap"]["actions"];
  projectId: string;
  taskId: string;
  materialId: string;
  parentRevisionId: string | null;
  projectSummary: string;
  projectStage: string;
  modelName: string;
  facts: ValidatedFactChange[];
  people: ValidatedPersonChange[];
  linkUpdates?: Array<{
    existingFactId: string;
    anchors: AnchoredEvidenceLocation[];
    sources: FactSourceRecord[];
  }>;
  files: CandidateFileEntry[];
  assistantSummary: string;
  decision?: ArchiveDecisionKind;
  impactPlan?: ArchiveImpactPlan;
  groupCounts?: ArchiveGroupCounts;
  publishedPlanItemIds?: string[];
  partialPublishPending?: PartialPublishPendingMeta | null;
  allowManualOverridePaths?: string[];
  confirmationOperator?: string;
  confirmationAction?: string;
  confirmationReason?: string;
}

export interface CandidateInput {
  project: ProjectRow;
  taskId: string;
  materialId: string;
  materialIds?: string[];
  modelName: string;
  extraction: ArchiveExtractionOutput;
  baseRevisionId: string | null;
  confirmation?: ConfirmationResolution;
  forcePublishCandidate?: boolean;
}

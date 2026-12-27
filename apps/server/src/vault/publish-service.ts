export {
  sha256Hex,
  isReservedInternalVaultPath,
  assertSafeVaultRelativePath,
  assertNoSymlinkEscape,
  fsyncDirSync,
  writeFileDurableSync,
} from "./storage/files.js";
export { normalizeRawText, buildCoordinateMap } from "./storage/raw-text.js";
export {
  projectStorageFolder,
  inferModuleKeyFromPath,
  stableNoteIdForPath,
} from "./storage/paths.js";
export {
  persistRawTextToDisk,
  persistRawBinaryToDisk,
  recordRawMaterialSource,
  isMaterialReferencedByPublishedRevision,
  removeUnpublishedMaterialIfOrphan,
  removeRawFileBestEffort,
  isMaterialReadonly,
  cleanupOrphanRawFiles,
} from "./storage/materials.js";
export {
  type PublishCrashPoint,
  SimulatedPublishCrashError,
  VaultIntegrityError,
} from "./publish/errors.js";
export {
  type PublishEventBusListener,
  registerPublishEventListener,
  notifyCommittedRevision,
} from "./publish/events.js";
export { computeTaskGroupCounts } from "./publish/groups.js";
export type {
  PartialPublishPendingMeta,
  PublishCandidatePayload,
} from "./publish/candidate/types.js";
export {
  validateAndPlanPublishCandidate,
  validateAndBuildPublishCandidate,
} from "./publish/candidate/plan.js";
export {
  recordArchiveDecision,
  applyLinkOnlyDecision,
  applyNoOpDecision,
} from "./publish/decisions.js";
export { commitStagedRevision } from "./publish/commit/apply.js";
export { publishArchiveCandidate } from "./publish/stage.js";
export { recoverPendingPublications, restoreFrozenRevision } from "./publish/recovery.js";
export { readVerifiedPublishedNoteContent } from "./publish/integrity.js";
export {
  getProjectCurrentRevisionId,
  getRevisionManifest,
  listStructuredFactsForProject,
} from "./publish/queries.js";
export { reviseBlock } from "./patches/revise-block.js";
export { decideBusiness } from "./publish/business.js";

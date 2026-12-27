export { normalizeVaultPath, resolveDiskVaultPath, getProjectVaultFolder } from "./notes/paths.js";
export { extractWikilinks } from "./notes/markdown.js";
export { getVaultTree, getVaultNote, searchVault } from "./notes/read.js";
export { resolveCanonicalPersonIdentity } from "./people/identity.js";
export { getPeopleGraph } from "./people/graph.js";
export { getPersonDetail } from "./people/detail.js";
export {
  flagPeopleUnreadFromMaterials,
  markPersonRead,
  markAllPeopleRead,
} from "./people/read-state.js";
export { locateQuoteInMaterial } from "./evidence/locate.js";
export { buildDeterministicFactsWithAnchors } from "./evidence/facts.js";
export { syncObsidianVaultFromRun } from "./sync.js";
export { getLatestCompletedVault } from "./cards.js";
export type {
  StructuredVaultPatch,
  ApplyVaultPatchParams,
  ApplyVaultPatchResult,
} from "./patches/types.js";
export { applyVaultPatch } from "./patches/apply.js";

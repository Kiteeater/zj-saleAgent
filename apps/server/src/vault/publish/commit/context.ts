import type { ProjectRow } from "../../../db/schema.js";
import type { PublishCandidatePayload } from "../candidate/types.js";

export interface CommitContext {
  candidate: PublishCandidatePayload;
  revisionId: string;
  now: number;
  project: ProjectRow;
  releaseDir: string;
}

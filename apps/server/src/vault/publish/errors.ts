export type PublishCrashPoint =
  | "before_rename"
  | "after_rename_before_commit"
  | "after_commit_before_notify";

export class SimulatedPublishCrashError extends Error {
  readonly crashPoint: PublishCrashPoint;
  readonly revisionId: string;

  constructor(crashPoint: PublishCrashPoint, revisionId: string) {
    super(`Simulated publish crash at ${crashPoint} (${revisionId})`);
    this.name = "SimulatedPublishCrashError";
    this.crashPoint = crashPoint;
    this.revisionId = revisionId;
  }
}

export class VaultIntegrityError extends Error {
  readonly revisionId: string | null;
  readonly notePath: string;
  readonly frozen = true;

  constructor(message: string, notePath: string, revisionId: string | null) {
    super(message);
    this.name = "VaultIntegrityError";
    this.notePath = notePath;
    this.revisionId = revisionId;
  }
}

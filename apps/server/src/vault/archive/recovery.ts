import { recoverPendingPublications } from "../publish/recovery.js";
import { listExpiredLeases } from "./lease.js";
import { processArchiveJob } from "./worker.js";

export async function takeoverExpiredArchiveJobs(): Promise<{
  recoveredPublications: ReturnType<typeof recoverPendingPublications>;
  takenOverTaskIds: string[];
}> {
  const recoveredPublications = recoverPendingPublications();
  const expired = listExpiredLeases(Date.now());

  const takenOverTaskIds: string[] = [];
  for (const job of expired) {
    const processed = await processArchiveJob(job.id);
    if (processed) {
      takenOverTaskIds.push(job.id);
    }
  }
  return { recoveredPublications, takenOverTaskIds };
}

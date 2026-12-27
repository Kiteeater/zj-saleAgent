import { dispatchStoredEvent } from "../events.js";
import { toJobItem } from "../queries.js";
import { setTransientOverride } from "../settings.js";
import { scheduleArchiveWorker } from "../worker.js";
import { type SubmissionInput, type SubmitArchiveJobResult, prepareSubmission } from "./input.js";
import { type SubmissionRecord, findDuplicateSubmission, persistSubmission } from "./persist.js";
import { discardSubmission, stageSubmission } from "./stage.js";

function submissionResult(record: SubmissionRecord): SubmitArchiveJobResult {
  return { ...record, job: toJobItem(record.job) };
}

export function submitArchiveJob(params: SubmissionInput): SubmitArchiveJobResult {
  const input = prepareSubmission(params);
  const duplicate = findDuplicateSubmission(input);
  if (duplicate) return submissionResult(duplicate);
  const staged = stageSubmission(input);
  const { taskId } = staged;
  let result: SubmissionRecord;
  try {
    result = persistSubmission(staged);
  } catch (err) {
    discardSubmission(staged);
    throw err;
  }
  if (result.deduplicated) {
    discardSubmission(staged);
    return submissionResult(result);
  }
  setTransientOverride(taskId, params.llmOverride);

  dispatchStoredEvent(taskId, 1);

  const shouldAutoSchedule = params.autoSchedule ?? process.env.ARCHIVE_WORKER_AUTOSTART !== "0";
  if (shouldAutoSchedule) {
    scheduleArchiveWorker();
  }

  return submissionResult(result);
}

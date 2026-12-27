import type { ChatStreamEvent } from "@cangting/shared";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import {
  type SubmitArchiveJobResult,
  getArchiveJob,
  listArchiveJobEvents,
  subscribeArchiveJobEvents,
} from "../../vault/archive-jobs.js";

export function streamArchiveJob(c: Context, projectId: string, submitted: SubmitArchiveJobResult) {
  return streamSSE(c, async (stream) => {
    let closed = false;
    let lastSeq = 0;
    stream.onAbort(() => {
      closed = true;
    });

    const forwardEvent = async (ev: ReturnType<typeof listArchiveJobEvents>[number]) => {
      if (closed || ev.seq <= lastSeq) return;
      lastSeq = ev.seq;
      const streamEv: ChatStreamEvent = {
        type: "archive_job",
        taskId: ev.taskId,
        seq: ev.seq,
        status: String(ev.payload.status ?? ev.eventType),
        eventType: ev.eventType,
        materialId:
          typeof ev.payload.materialId === "string" ? ev.payload.materialId : submitted.materialId,
        revisionId: typeof ev.payload.revisionId === "string" ? ev.payload.revisionId : null,
        message: typeof ev.payload.message === "string" ? ev.payload.message : undefined,
        deduplicated: ev.seq === 1 ? submitted.deduplicated : undefined,
        timestamp: ev.createdAt,
      };
      await stream.writeSSE({
        id: String(ev.seq),
        event: "archive_job",
        data: JSON.stringify(streamEv),
      });
    };

    for (const ev of listArchiveJobEvents(submitted.taskId, 0)) {
      await forwardEvent(ev);
    }

    const terminalStatuses = new Set(["succeeded", "waiting", "failed", "cancelled"]);
    const latest = getArchiveJob(projectId, submitted.taskId);
    if (!latest || terminalStatuses.has(latest.status) || closed) {
      for (const ev of listArchiveJobEvents(submitted.taskId, lastSeq)) await forwardEvent(ev);
      return;
    }

    await new Promise<void>((resolve) => {
      const unsubscribe = subscribeArchiveJobEvents(submitted.taskId, (ev) => {
        void forwardEvent(ev).then(() => {
          if (
            ev.eventType === "succeeded" ||
            ev.eventType === "waiting" ||
            ev.eventType === "failed" ||
            ev.eventType === "cancelled"
          ) {
            unsubscribe();
            resolve();
          }
        });
      });
      stream.onAbort(() => {
        closed = true;
        unsubscribe();
        resolve();
      });
    });
  });
}

import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  getArchiveJob,
  listArchiveJobEvents,
  subscribeArchiveJobEvents,
} from "../../vault/archive-jobs.js";

export const archiveEventRoutes = new Hono().get("/:projectId/archive-jobs/:taskId/events", (c) => {
  const { projectId, taskId } = c.req.param();
  const job = getArchiveJob(projectId, taskId);
  if (!job) {
    return c.json({ error: "任务不存在" }, 404);
  }
  const afterSeq = Number(c.req.query("afterSeq") ?? "0") || 0;
  const accept = c.req.header("accept") ?? "";
  const wantsStream = c.req.query("stream") === "1" || accept.includes("text/event-stream");
  if (!wantsStream) {
    const events = listArchiveJobEvents(taskId, afterSeq);
    return c.json({ taskId, status: job.status, events });
  }

  const terminalStatuses = new Set(["succeeded", "waiting", "failed", "cancelled"]);
  return streamSSE(c, async (stream) => {
    let lastSentSeq = afterSeq;
    let closed = false;
    stream.onAbort(() => {
      closed = true;
    });

    const writeEvent = async (ev: ReturnType<typeof listArchiveJobEvents>[number]) => {
      if (closed || ev.seq <= lastSentSeq) return;
      lastSentSeq = ev.seq;
      await stream.writeSSE({
        id: String(ev.seq),
        event: ev.eventType,
        data: JSON.stringify(ev),
      });
    };

    const initialEvents = listArchiveJobEvents(taskId, afterSeq);
    for (const ev of initialEvents) {
      await writeEvent(ev);
    }

    const currentJob = getArchiveJob(projectId, taskId);
    if (!currentJob || terminalStatuses.has(currentJob.status) || closed) {
      return;
    }

    await new Promise<void>((resolve) => {
      const unsubscribe = subscribeArchiveJobEvents(taskId, (ev) => {
        void writeEvent(ev).then(() => {
          if (
            ev.eventType === "succeeded" ||
            ev.eventType === "waiting" ||
            ev.eventType === "failed" ||
            ev.eventType === "cancelled"
          ) {
            clearInterval(pollTimer);
            unsubscribe();
            resolve();
          }
        });
      });

      const pollTimer = setInterval(() => {
        if (closed) {
          clearInterval(pollTimer);
          unsubscribe();
          resolve();
          return;
        }
        const latestEvents = listArchiveJobEvents(taskId, lastSentSeq);
        for (const ev of latestEvents) {
          void writeEvent(ev);
        }
        const refreshed = getArchiveJob(projectId, taskId);
        if (!refreshed || terminalStatuses.has(refreshed.status)) {
          clearInterval(pollTimer);
          unsubscribe();
          resolve();
        }
      }, 400);

      stream.onAbort(() => {
        closed = true;
        clearInterval(pollTimer);
        unsubscribe();
        resolve();
      });
    });
  });
});

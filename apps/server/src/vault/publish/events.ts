import { asc, inArray } from "drizzle-orm";
import { and, desc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import { archiveJobEvents, vaultPublishRevisions } from "../../db/schema.js";

export type PublishEventBusListener = (event: {
  taskId: string;
  seq: number;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: number;
}) => void;

const publishListeners = new Set<PublishEventBusListener>();

export function registerPublishEventListener(listener: PublishEventBusListener): () => void {
  publishListeners.add(listener);
  return () => {
    publishListeners.delete(listener);
  };
}

function emitPublishedEvent(event: {
  taskId: string;
  seq: number;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: number;
}): void {
  for (const listener of publishListeners) {
    listener(event);
  }
}

export function appendJobEventTx(
  taskId: string,
  eventType: string,
  payload: Record<string, unknown>,
  now: number,
): { seq: number; inserted: boolean } {
  if (eventType === "succeeded") {
    const existingSucceeded = db
      .select()
      .from(archiveJobEvents)
      .where(and(eq(archiveJobEvents.taskId, taskId), eq(archiveJobEvents.eventType, "succeeded")))
      .get();
    if (existingSucceeded) {
      return { seq: existingSucceeded.seq, inserted: false };
    }
  }
  const latest = db
    .select({ seq: archiveJobEvents.seq })
    .from(archiveJobEvents)
    .where(eq(archiveJobEvents.taskId, taskId))
    .orderBy(desc(archiveJobEvents.seq))
    .limit(1)
    .get();
  const nextSeq = (latest?.seq ?? 0) + 1;
  db.insert(archiveJobEvents)
    .values({
      taskId,
      seq: nextSeq,
      eventType: eventType as "succeeded",
      payload,
      createdAt: now,
    })
    .run();
  return { seq: nextSeq, inserted: true };
}

export function notifyCommittedRevision(revisionId: string): void {
  const rev = db
    .select()
    .from(vaultPublishRevisions)
    .where(eq(vaultPublishRevisions.id, revisionId))
    .get();
  if (!rev || rev.status === "notified") return;
  if (rev.status !== "committed") return;

  if (rev.taskId) {
    const events = db
      .select()
      .from(archiveJobEvents)
      .where(
        and(
          eq(archiveJobEvents.taskId, rev.taskId),
          inArray(archiveJobEvents.eventType, ["vault_updated", "waiting", "succeeded"]),
        ),
      )
      .orderBy(asc(archiveJobEvents.seq))
      .all();
    for (const event of events) {
      if (event.payload.revisionId === revisionId) emitPublishedEvent(event);
    }
  }

  db.update(vaultPublishRevisions)
    .set({
      status: "notified",
      notifiedAt: Date.now(),
    })
    .where(eq(vaultPublishRevisions.id, revisionId))
    .run();
}

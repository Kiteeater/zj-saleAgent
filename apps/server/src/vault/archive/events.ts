import type {
  ArchiveJobEventItem,
  ArchiveJobEventType,
  ArchiveToolSummaryItem,
} from "@cangting/shared";
import { and, asc, desc, eq, gt } from "drizzle-orm";
import { db, sqlite } from "../../db/index.js";
import { type ArchiveJobEventRow, archiveJobEvents, archiveJobs } from "../../db/schema.js";
import { registerPublishEventListener } from "../publish/events.js";

type JobEventListener = (event: ArchiveJobEventItem) => void;

const taskListeners = new Map<string, Set<JobEventListener>>();

registerPublishEventListener(({ taskId, seq }) => dispatchStoredEvent(taskId, seq));

export function dispatchStoredEvent(taskId: string, seq: number) {
  const row = db
    .select()
    .from(archiveJobEvents)
    .where(and(eq(archiveJobEvents.taskId, taskId), eq(archiveJobEvents.seq, seq)))
    .get();
  if (row) {
    dispatchEventToListeners(toEventItem(row));
  }
}

function toEventItem(row: ArchiveJobEventRow): ArchiveJobEventItem {
  return {
    id: row.id,
    taskId: row.taskId,
    seq: row.seq,
    eventType: row.eventType,
    payload: row.payload,
    createdAt: row.createdAt,
  };
}

export function dispatchEventToListeners(item: ArchiveJobEventItem): void {
  const listeners = taskListeners.get(item.taskId);
  if (!listeners) return;
  for (const listener of listeners) {
    listener(item);
  }
}

export function subscribeArchiveJobEvents(taskId: string, listener: JobEventListener): () => void {
  let set = taskListeners.get(taskId);
  if (!set) {
    set = new Set();
    taskListeners.set(taskId, set);
  }
  set.add(listener);
  return () => {
    const curr = taskListeners.get(taskId);
    if (!curr) return;
    curr.delete(listener);
    if (curr.size === 0) {
      taskListeners.delete(taskId);
    }
  };
}

export function appendArchiveJobEvent(
  taskId: string,
  eventType: ArchiveJobEventType,
  payload: Record<string, unknown>,
): ArchiveJobEventItem {
  const now = Date.now();
  const inserted = sqlite.transaction(() => {
    const latest = db
      .select({ seq: archiveJobEvents.seq })
      .from(archiveJobEvents)
      .where(eq(archiveJobEvents.taskId, taskId))
      .orderBy(desc(archiveJobEvents.seq))
      .limit(1)
      .get();
    const seq = (latest?.seq ?? 0) + 1;
    return db
      .insert(archiveJobEvents)
      .values({
        taskId,
        seq,
        eventType,
        payload,
        createdAt: now,
      })
      .returning()
      .get();
  })();

  const item = toEventItem(inserted);
  dispatchEventToListeners(item);
  return item;
}

export function listArchiveJobEvents(taskId: string, afterSeq = 0): ArchiveJobEventItem[] {
  return db
    .select()
    .from(archiveJobEvents)
    .where(and(eq(archiveJobEvents.taskId, taskId), gt(archiveJobEvents.seq, afterSeq)))
    .orderBy(asc(archiveJobEvents.seq))
    .all()
    .map(toEventItem);
}

export function appendToolSummary(taskId: string, entry: ArchiveToolSummaryItem): void {
  const row = db
    .select({ toolSummaryJson: archiveJobs.toolSummaryJson })
    .from(archiveJobs)
    .where(eq(archiveJobs.id, taskId))
    .get();
  const next = [...(row?.toolSummaryJson ?? []), entry].slice(-40);
  db.update(archiveJobs)
    .set({ toolSummaryJson: next, updatedAt: Date.now() })
    .where(eq(archiveJobs.id, taskId))
    .run();
}

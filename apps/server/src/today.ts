import { type SalesAction, comparePriority, localDay, priority } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { allowed } from "./attention.js";
import { db } from "./db/index.js";
import { personProjectMemberships } from "./db/schema.js";
import { listArchiveJobs } from "./vault/archive-jobs.js";
import { getLatestCompletedVault } from "./vault/cards.js";
import { listSalesActions } from "./vault/sales-actions.js";
export function todayBoard(scope: ReadonlySet<string>, now = Date.now()) {
  const rows = listSalesActions().filter((i) => allowed(i.projectId) && scope.has(i.projectId));
  const groups = new Map<string, SalesAction[]>();
  for (const row of rows) {
    const peers = groups.get(row.projectId) ?? [];
    peers.push(row.action);
    groups.set(row.projectId, peers);
  }
  const items = [...groups]
    .flatMap(([id, peers]) => {
      const reminders = new Map(
        listArchiveJobs(id).flatMap((j) =>
          j.attention?.actionId ? [[j.attention.actionId, j.attention] as const] : [],
        ),
      );
      const members = new Set(
        db
          .select()
          .from(personProjectMemberships)
          .where(eq(personProjectMemberships.projectId, id))
          .all()
          .map((m) => m.personId),
      );
      const drafts = peers.some((a) => a.binding)
        ? getLatestCompletedVault(id)?.isolatedDrafts.drafts
        : [];
      return rows
        .filter((i) => i.projectId === id)
        .map((row) => {
          const a = row.action;
          const attention = reminders.get(a.id);
          const rank = priority(a, peers, now);
          if (attention?.deferred && !rank.overdue && rank.state !== "到期跟进")
            rank.actionable = false;
          const draft = drafts?.find(
            (d) =>
              a.binding &&
              members.has(a.binding.memberId) &&
              d.id === a.binding.draftId &&
              d.memberId === a.binding.memberId,
          );
          return { ...row, rank, attention, draft };
        });
    })
    .sort((a, b) => comparePriority(a, b) || a.projectId.localeCompare(b.projectId));
  const top = items.filter((i) => i.rank.actionable).slice(0, 3);
  return {
    day: localDay(now),
    items,
    top: top.map((i) => [i.projectId, i.action.id]),
    overdue: items.filter((i) => i.rank.overdue).length,
    waiting: items.filter((i) => i.rank.state === "等待中").length,
  };
}

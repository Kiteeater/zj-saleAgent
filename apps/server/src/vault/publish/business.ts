import { and, desc, eq } from "drizzle-orm";
import { db, sqlite } from "../../db/index.js";
import {
  agentRuns,
  archiveJobs,
  knowledgeCards,
  structuredFacts,
  vaultNotes,
} from "../../db/schema.js";
import { invalidateDrafts } from "../draft-review.js";
import { attentionEnabled, businessEvents } from "../impact-planner.js";
import { reviseBlock } from "../patches/revise-block.js";

export function decideBusiness(
  projectId: string,
  taskId: string,
  command: import("@cangting/shared").BusinessCommand,
) {
  return sqlite
    .transaction(() => {
      const job = db
        .select()
        .from(archiveJobs)
        .where(and(eq(archiveJobs.id, taskId), eq(archiveJobs.projectId, projectId)))
        .get();
      const plan = job?.impactPlanJson;
      if (
        !job?.publishedRevisionId ||
        job.status !== "succeeded" ||
        !plan ||
        !attentionEnabled(projectId)
      )
        return null;
      const history = plan.decisions ?? [];
      const prior = history.find((h) => h.key === command.key);
      if (prior)
        return prior.eventId === command.eventId &&
          prior.action === command.action &&
          prior.base === command.base &&
          prior.reason === command.reason
          ? prior
          : null;
      const event = businessEvents(
        projectId,
        job.publishedRevisionId,
        plan.businessFactIds ?? [],
        history,
      ).find((e) => e.id === command.eventId);
      const note = db
        .select()
        .from(vaultNotes)
        .where(and(eq(vaultNotes.projectId, projectId), eq(vaultNotes.moduleKey, "progress")))
        .get();
      const run = db
        .select()
        .from(agentRuns)
        .where(and(eq(agentRuns.projectId, projectId), eq(agentRuns.status, "completed")))
        .orderBy(desc(agentRuns.createdAt))
        .get();
      if (
        !event ||
        event.kind !== "budget_limit_proposed" ||
        event.base !== command.base ||
        !note ||
        note.frozen ||
        note.manualOverride ||
        !run?.vaultSnapshot
      )
        return null;
      const snapshot = run.vaultSnapshot;
      const previous = snapshot.truthReconciliation.budgetStatus.replace(/ · 待确认上限 .*$/, "");
      const last = history.filter((h) => h.eventId === event.id).at(-1);
      const undo = command.action === "undo";
      if (
        undo
          ? !last || last.action === "undo" || previous !== last.result
          : event.state !== "proposed" && event.state !== "undone"
      )
        return null;
      const result =
        undo && last
          ? last.previous
          : command.action === "accept"
            ? `上限 ${event.after.value}`
            : previous;
      const at = Math.max(Date.now(), run.createdAt + 1);
      const revision = reviseBlock(
        note,
        `${note.content.replace(/\n预算口径：.*$/gm, "")}\n预算口径：${result}`,
        command.reason,
      );
      const record = { ...command, actor: "local-user", at, previous, result, revision };
      db.update(archiveJobs)
        .set({ impactPlanJson: { ...plan, decisions: [...history, record] }, updatedAt: at })
        .where(eq(archiveJobs.id, taskId))
        .run();
      db.update(structuredFacts)
        .set({ status: undo ? "pending" : command.action === "accept" ? "verified" : "disputed" })
        .where(eq(structuredFacts.id, event.after.factId))
        .run();
      snapshot.truthReconciliation.budgetStatus = result;
      invalidateDrafts(snapshot, ["业务原话/新上限"]);
      db.update(knowledgeCards)
        .set({ payload: snapshot.isolatedDrafts, runId: revision, updatedAt: at })
        .where(
          and(
            eq(knowledgeCards.projectId, projectId),
            eq(knowledgeCards.cardType, "isolated_drafts"),
          ),
        )
        .run();
      db.insert(agentRuns)
        .values({
          ...run,
          id: revision,
          createdAt: at,
          triggerReason: command.reason,
          modelName: "local-user",
          traceEvents: [],
          diffSummary: [],
          vaultSnapshot: snapshot,
        })
        .run();
      db.update(knowledgeCards)
        .set({ payload: snapshot.truthReconciliation, runId: revision, updatedAt: at })
        .where(
          and(
            eq(knowledgeCards.projectId, projectId),
            eq(knowledgeCards.cardType, "truth_reconciliation"),
          ),
        )
        .run();
      return record;
    })
    .immediate();
}

import { and, desc, eq } from "drizzle-orm";
import { db } from "./index.js";
import { type AgentRunRow, agentRuns } from "./schema.js";

export function insertAgentRun(run: AgentRunRow) {
  db.insert(agentRuns).values(run).run();
}

export function recentRuns(projectId: string, limit: number) {
  return db
    .select()
    .from(agentRuns)
    .where(eq(agentRuns.projectId, projectId))
    .orderBy(desc(agentRuns.createdAt))
    .limit(limit)
    .all();
}

export function lastCompletedRun(projectId: string) {
  return db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.projectId, projectId), eq(agentRuns.status, "completed")))
    .orderBy(desc(agentRuns.createdAt))
    .limit(1)
    .get();
}

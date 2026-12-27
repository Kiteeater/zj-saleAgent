import { attentionEnabled } from "../../vault/impact-planner.js";

export function assertArchiveIntent(projectId: string, body: Record<string, unknown>) {
  if (!attentionEnabled(projectId)) return;
  if (
    (body.mode !== undefined && body.mode !== "ingest") ||
    (body.projectId !== undefined && body.projectId !== projectId) ||
    body.compare ||
    body.entity ||
    body.projectIds ||
    body.scope
  )
    throw new Error("请先选择一个归档项目");
}

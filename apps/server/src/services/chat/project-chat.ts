import { mapStoredChatMessageRow } from "../../agent/conversation-service.js";
import { allowed } from "../../attention.js";
import { listConversationMessages } from "../../db/conversation-repository.js";
import { findProjectMaterial } from "../../db/material-repository.js";
import { findProject, findProjectMembership } from "../../db/project-repository.js";
import { listArchiveJobs } from "../../vault/archive-jobs.js";
import { attentionEnabled } from "../../vault/impact-planner.js";
import { getPeopleGraph } from "../../vault/vault-manager.js";

export function compareProjects(projectId: string, otherId: string, conversationId: string) {
  const ids = [projectId, otherId];
  if (
    ids[0] === ids[1] ||
    !ids.every((id) => allowed(id) && attentionEnabled(id) && findProject(id))
  )
    return null;
  return {
    columns: ids.map((id) => ({
      id,
      changes: listArchiveJobs(id)
        .filter((j) => j.conversationId === conversationId)
        .flatMap((j) => (j.answer ? [j.answer.fallbackText] : []))
        .slice(0, 3),
    })),
  };
}

export function listProjectMessages(
  projectId: string,
  operatorId: string,
  conversationId?: string,
) {
  const ids =
    conversationId === "second" ? ["second"] : ["default", `conv-proj-${operatorId}-${projectId}`];
  const rows = listConversationMessages(projectId, ids);
  return rows.map(mapStoredChatMessageRow);
}

export function resolveChatReference(projectId: string, entity: string) {
  const pilot = attentionEnabled(projectId);
  const person = getPeopleGraph({ projectId }).people.find((p) => `person-${p.id}` === entity);

  const material = entity.startsWith("material-")
    ? findProjectMaterial(projectId, entity.slice("material-".length))
    : undefined;
  if (!pilot || (!person && !material)) return { error: "请重选人物或材料", status: 403 as const };
  const membership = person && findProjectMembership(projectId, person.id);
  if (person && !membership) return { error: "请重选项目成员", status: 403 as const };
  const reference =
    person && membership
      ? JSON.stringify({
          name: person.name,
          memberId: membership.id,
          role: membership.roleType,
          quotes: membership.evidenceJson.filter((e) => e.matched).map((e) => e.quote),
        })
      : JSON.stringify({ title: material?.title, content: material?.content });

  return { reference };
}

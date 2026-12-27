import { eq } from "drizzle-orm";
import { db, sqlite } from "../../db/index.js";
import { projects, vaultNotes } from "../../db/schema.js";
import { getLatestCompletedVault } from "../cards.js";
import { normalizeVaultPath } from "../notes/paths.js";
import { applyMarkdownPatch } from "./markdown.js";
import { applyStructuredPatch } from "./structured.js";
import type { ApplyVaultPatchParams, ApplyVaultPatchResult } from "./types.js";

export function applyVaultPatch(params: ApplyVaultPatchParams): ApplyVaultPatchResult {
  if (params.structuredPatch) return sqlite.transaction(() => applyPatch(params)).immediate();
  return applyPatch(params);
}

function applyPatch(params: ApplyVaultPatchParams): ApplyVaultPatchResult {
  const normalizedPath = normalizeVaultPath(params.notePath);
  const project = db.select().from(projects).where(eq(projects.id, params.projectId)).get();
  if (!project) {
    return {
      ok: false,
      policyBlocked: false,
      violations: [],
      error: `项目不存在：${params.projectId}`,
      affectedPeople: [],
    };
  }

  const existingNote = db
    .select()
    .from(vaultNotes)
    .where(eq(vaultNotes.path, normalizedPath))
    .get();
  const latestVault = getLatestCompletedVault(params.projectId);
  if (params.structuredPatch) {
    if (!latestVault) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "当前项目暂无已完成整理的 KnowledgeVault 快照，无法执行结构化纠错。",
        affectedPeople: [],
      };
    }

    return applyStructuredPatch(
      params,
      params.structuredPatch,
      project,
      normalizedPath,
      existingNote,
      latestVault,
    );
  }
  return applyMarkdownPatch(params, normalizedPath, existingNote, latestVault, []);
}

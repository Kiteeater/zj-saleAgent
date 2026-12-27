import crypto from "node:crypto";
import type { KnowledgeVault } from "@cangting/shared";
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  type ProjectRow,
  type VaultNoteRow,
  agentRuns,
  sourceMaterials,
  structuredFacts,
  vaultNotes,
  vaultRevisions,
} from "../../db/schema.js";
import { persistVaultCards } from "../cards.js";
import { computeVaultDiff } from "../diff-engine.js";
import { MANUAL_ANNOTATION_MARKER } from "../notes/markdown.js";
import { getProjectVaultFolder } from "../notes/paths.js";
import { getVaultNote } from "../notes/read.js";
import { writeDiskNote } from "../notes/write.js";
import { syncObsidianVaultFromRun } from "../sync.js";
import { applyMarkdownPatch } from "./markdown.js";
import { prepareStructuredPatch } from "./prepare.js";
import { reviseBlock } from "./revise-block.js";
import type {
  ApplyVaultPatchParams,
  ApplyVaultPatchResult,
  StructuredVaultPatch,
} from "./types.js";

export function applyStructuredPatch(
  params: ApplyVaultPatchParams,
  sp: StructuredVaultPatch,
  project: ProjectRow,
  normalizedPath: string,
  existingNote: VaultNoteRow | undefined,
  latestVault: KnowledgeVault,
): ApplyVaultPatchResult {
  const prepared = prepareStructuredPatch(params, sp, latestVault, existingNote);
  if ("ok" in prepared) return prepared;
  const { nextVault, resolvedParamMeta, confirmedParamRecordText, paramId, marker } = prepared;
  const { diffSummary, changeMap } = computeVaultDiff(latestVault, nextVault);
  const runId = `run-patch-${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();

  db.insert(agentRuns)
    .values({
      id: runId,
      projectId: params.projectId,
      status: "completed",
      triggerReason: `${params.source === "agent_patch" ? "Agent 对话纠错" : "手动修订"}：${params.reason}`,
      modelName: params.source,
      traceEvents: [
        {
          type: "stage",
          stage: "patch",
          title: "Vault 精准修订并生成新进度快照",
          status: "done",
          detail: params.reason,
          timestamp: now,
        },
      ],
      diffSummary,
      vaultSnapshot: nextVault,
      policyViolationsIntercepted: 0,
      durationMs: 0,
      createdAt: now,
    })
    .run();

  persistVaultCards({
    projectId: params.projectId,
    runId,
    vault: nextVault,
    changeMap,
  });

  if (sp.updateDraft && existingNote) {
    const original = latestVault.isolatedDrafts.drafts.find(
      (d) => d.id === sp.updateDraft?.draftIdOrRecipient,
    );
    const old = original?.content;
    const flat = existingNote.content.includes("**沟通草稿（按对象分开）**");
    const start = existingNote.content.indexOf(
      flat
        ? `**${original?.title}**（发给：${original?.recipient}｜`
        : `### ${original?.title}（受众：${original?.recipient}｜`,
    );
    const end = existingNote.content.indexOf(flat ? "\n**" : "\n##", start + 1);
    const section = existingNote.content.slice(start, end < 0 ? undefined : end);
    const next =
      start >= 0 && old && section.includes(old)
        ? existingNote.content.replace(section, () =>
            section.replace(old, () => sp.updateDraft?.newContent ?? ""),
          )
        : existingNote.content;
    reviseBlock(existingNote, next, params.reason);
    return {
      ok: true,
      policyBlocked: false,
      violations: [],
      affectedPeople: [],
      note: getVaultNote(normalizedPath) ?? undefined,
    };
  }
  if (paramId && existingNote) {
    const content = sp.upsertMissingParam
      ? existingNote.content
          .split("\n")
          .filter((line) => !line.endsWith(marker))
          .join("\n")
      : `${existingNote.content}\n${(confirmedParamRecordText ?? `已确认参数 ${resolvedParamMeta?.paramName}`).replace(/[\r\n]/g, " ")}${marker}`;
    reviseBlock(existingNote, content, params.reason);
    db.update(structuredFacts)
      .set({ supersededByFactId: sp.upsertMissingParam ? null : runId })
      .where(
        and(
          eq(structuredFacts.id, paramId),
          eq(structuredFacts.projectId, params.projectId),
          eq(structuredFacts.category, "missing_param"),
        ),
      )
      .run();
    return {
      ok: true,
      policyBlocked: false,
      violations: [],
      affectedPeople: [],
      note: getVaultNote(normalizedPath) ?? undefined,
      resolvedParam: resolvedParamMeta,
    };
  }
  const materials = db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, params.projectId))
    .orderBy(asc(sourceMaterials.sortOrder))
    .all();

  const syncRes = syncObsidianVaultFromRun({
    project,
    materials,
    vault: nextVault,
    previousVault: latestVault,
    source: "agent_ingest",
    resetVault: false,
  });

  if (confirmedParamRecordText) {
    const bgPath = `${getProjectVaultFolder(project)}/01-项目背景与边界.md`;
    const bgRow = db.select().from(vaultNotes).where(eq(vaultNotes.path, bgPath)).get();
    if (bgRow) {
      const nextBg = bgRow.content.includes(MANUAL_ANNOTATION_MARKER)
        ? `${bgRow.content.trim()}\n${confirmedParamRecordText}\n`
        : `${bgRow.content.trim()}\n\n${MANUAL_ANNOTATION_MARKER}\n${confirmedParamRecordText}\n`;
      db.update(vaultNotes)
        .set({ content: nextBg, updatedAt: Date.now() })
        .where(eq(vaultNotes.path, bgPath))
        .run();
      writeDiskNote(bgPath, nextBg);
    }
  }

  if (!params.newText && !params.oldText) {
    const targetNote =
      getVaultNote(normalizedPath) ??
      getVaultNote(syncRes.updatedNotes[0]?.notePath ?? normalizedPath);
    const rev = db
      .select()
      .from(vaultRevisions)
      .where(eq(vaultRevisions.notePath, targetNote?.path ?? normalizedPath))
      .orderBy(desc(vaultRevisions.createdAt))
      .get();
    return {
      ok: true,
      policyBlocked: false,
      violations: [],
      note: targetNote ?? undefined,
      revision: rev,
      affectedPeople: syncRes.affectedPeople,
      resolvedParam: resolvedParamMeta,
    };
  }

  return applyMarkdownPatch(params, normalizedPath, existingNote, latestVault, [
    ...syncRes.affectedPeople,
  ]);
}

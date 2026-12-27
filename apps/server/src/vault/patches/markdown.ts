import crypto from "node:crypto";
import type { ChatPersonAlertChange, IsolatedDraftItem, KnowledgeVault } from "@cangting/shared";
import { eq } from "drizzle-orm";
import { db } from "../../db/index.js";
import {
  type VaultNoteRow,
  type VaultRevisionRow,
  peopleProfiles,
  vaultNotes,
  vaultRevisions,
} from "../../db/schema.js";
import { verifyDraftsAgainstPolicy } from "../cangting-policy.js";
import { indexProjectDerivedData } from "../derived-index.js";
import { MANUAL_ANNOTATION_MARKER, extractWikilinks } from "../notes/markdown.js";
import { getVaultNote } from "../notes/read.js";
import { writeDiskNote } from "../notes/write.js";
import { findPersonRow } from "../people/identity.js";
import { setPersonReadState } from "../people/read-state.js";
import { sha256Hex } from "../storage/files.js";
import type { ApplyVaultPatchParams, ApplyVaultPatchResult } from "./types.js";

function checkRawOwnerDraftSectionPolicy(
  candidateText: string,
  vault: KnowledgeVault,
): { passed: boolean; violations: string[] } {
  const sections = candidateText.split(/(?=^###\s+)/m);
  const ownerChunks = sections.filter(
    (s) =>
      s.includes("audienceType`: `owner`") ||
      s.includes("`owner`") ||
      /邱主任/.test(s.slice(0, 80)),
  );
  if (ownerChunks.length === 0) {
    return { passed: true, violations: [] };
  }

  const pseudoDrafts: IsolatedDraftItem[] = ownerChunks.map((chunk, i) => {
    const fenceMatch = /```text\n([\s\S]*?)```/.exec(chunk);
    const content = fenceMatch?.[1] ?? chunk;
    return {
      id: `raw-owner-check-${i}`,
      audienceType: "owner",
      recipient: "邱主任（砚湖水库运行中心）",
      channel: "wechat",
      title: chunk.split("\n")[0]?.replace(/^#+\s*/, "") ?? "业主草稿",
      purpose: "红线编辑校验",
      content,
      policyCheck: { passed: true, checkedRules: [], violationsFound: [], autoRevised: false },
    };
  });

  const audit = verifyDraftsAgainstPolicy({
    drafts: pseudoDrafts,
    stakeholderProtocol: vault.stakeholderProtocol,
    truthReconciliation: vault.truthReconciliation,
  });
  return { passed: audit.passed, violations: audit.allViolations };
}

export function applyMarkdownPatch(
  params: ApplyVaultPatchParams,
  normalizedPath: string,
  existingNote: VaultNoteRow | undefined,
  latestVault: KnowledgeVault | null,
  affectedPeople: ChatPersonAlertChange[],
): ApplyVaultPatchResult {
  if (!existingNote && !params.structuredPatch) {
    return {
      ok: false,
      policyBlocked: false,
      violations: [],
      error: `未找到 Vault 文件：${normalizedPath}`,
      affectedPeople: [],
    };
  }

  const baseNote =
    db.select().from(vaultNotes).where(eq(vaultNotes.path, normalizedPath)).get() ?? existingNote;
  if (!baseNote) {
    return {
      ok: false,
      policyBlocked: false,
      violations: [],
      error: `未找到 Vault 文件：${normalizedPath}`,
      affectedPeople: [],
    };
  }

  const operation = params.operation ?? "replace_text";
  let nextContent = baseNote.content;

  if (operation === "replace_text") {
    if (!params.oldText || params.newText === undefined) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "replace_text 操作必须同时提供 oldText 和 newText。",
        affectedPeople: [],
      };
    }
    if (!baseNote.content.includes(params.oldText)) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "未在文件中找到完全匹配的 oldText，请先调用 vault_read 查看最新原文后再精确替换。",
        affectedPeople: [],
      };
    }
    nextContent = baseNote.content.replace(params.oldText, params.newText);
  } else if (operation === "append_section") {
    const addition = params.newText?.trim() ?? "";
    if (!addition) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "append_section 操作的 newText 不能为空。",
        affectedPeople: [],
      };
    }
    const heading = params.heading?.trim();
    if (heading && baseNote.content.includes(heading)) {
      nextContent = baseNote.content.replace(heading, `${heading}\n${addition}`);
    } else {
      const header = heading ?? MANUAL_ANNOTATION_MARKER;
      nextContent = baseNote.content.includes(header)
        ? `${baseNote.content.trim()}\n- ${addition}\n`
        : `${baseNote.content.trim()}\n\n${header}\n- ${addition}\n`;
    }
  } else if (operation === "overwrite_full") {
    if (params.newText === undefined) {
      return {
        ok: false,
        policyBlocked: false,
        violations: [],
        error: "overwrite_full 操作必须提供 newText。",
        affectedPeople: [],
      };
    }
    nextContent = params.newText;
  }

  // Deterministic guardrail if editing owner draft text directly in 02-项目进展与快照.md
  if (latestVault && normalizedPath.endsWith("02-项目进展与快照.md")) {
    const draftSection = (text: string) =>
      text.match(
        /(?:## 分口径隔离沟通草稿|\*\*沟通草稿（按对象分开）\*\*)[\s\S]*?(?=\n## |\n\*\*历史记录\*\*|$)/,
      )?.[0];
    if (draftSection(nextContent) !== draftSection(baseNote.content))
      return {
        ok: false,
        policyBlocked: true,
        violations: ["请在草稿页审核后保存"],
        affectedPeople: [],
      };
    const check = checkRawOwnerDraftSectionPolicy(nextContent, latestVault);
    if (!check.passed) {
      return {
        ok: false,
        policyBlocked: true,
        violations: check.violations,
        error: "口径红线自检拦截：修改后的业主草稿区块触发业务红线，未写入文件。",
        affectedPeople: [],
      };
    }
  }

  const now = Date.now();
  const nextVersion = baseNote.version + 1;
  const wikilinks = extractWikilinks(nextContent);
  db.update(vaultNotes)
    .set({
      content: nextContent,
      wikilinks,
      manualOverride: true,
      contentHash: sha256Hex(nextContent),
      releaseFilePath: null,
      publishedRevisionId: null,
      version: nextVersion,
      updatedAt: now,
    })
    .where(eq(vaultNotes.path, normalizedPath))
    .run();
  writeDiskNote(normalizedPath, nextContent);

  const revision: VaultRevisionRow = {
    id: `rev-${crypto.randomUUID().slice(0, 10)}`,
    revisionId: null,
    notePath: normalizedPath,
    projectId: baseNote.projectId,
    source: params.source,
    summary: params.reason,
    contentHash: sha256Hex(nextContent),
    beforeExcerpt: (params.oldText ?? baseNote.content).slice(0, 260),
    afterExcerpt: (params.newText ?? nextContent).slice(0, 260),
    excerptOnly: true,
    createdAt: now,
  };
  db.insert(vaultRevisions).values(revision).run();

  if (baseNote.projectId) {
    try {
      indexProjectDerivedData(baseNote.projectId);
    } catch {}
  }

  if (params.source === "agent_patch") {
    const targets = new Set<string>(wikilinks);
    if (baseNote.personId) {
      const p = db
        .select()
        .from(peopleProfiles)
        .where(eq(peopleProfiles.id, baseNote.personId))
        .get();
      if (p) targets.add(p.name);
    }
    for (const target of targets) {
      const pRow = findPersonRow(target);
      if (!pRow) continue;
      setPersonReadState(pRow, true, `Agent 修订了「${baseNote.title}」：${params.reason}`);
      if (!affectedPeople.some((ap) => ap.personId === pRow.id)) {
        affectedPeople.push({
          personId: pRow.id,
          name: pRow.name,
          hasUnreadUpdate: true,
          hasRedlineAlert: pRow.hasRedlineAlert,
          summary: `Agent 修订：${params.reason}`,
        });
      }
    }
  }

  const updatedNote = getVaultNote(normalizedPath) ?? undefined;
  return {
    ok: true,
    policyBlocked: false,
    violations: [],
    note: updatedNote,
    revision,
    affectedPeople,
  };
}

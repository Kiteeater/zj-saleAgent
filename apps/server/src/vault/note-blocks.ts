import crypto from "node:crypto";
import type { ExtractedArchiveFact } from "@cangting/shared";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  type ProjectRow,
  type VaultNoteBlockRow,
  vaultNoteBlocks,
  vaultNotes,
  vaultRevisions,
} from "../db/schema.js";

export interface ControlledBlockSpec {
  blockId: string;
  heading: string;
  content: string;
}

export interface RenderedBlockOutcome {
  blockId: string;
  heading: string;
  content: string;
  blockHash: string;
  isManualLocked: boolean;
  lockedBy: string | null;
  lockedReason: string | null;
}

function sha256Local(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

export function computeControlledBlockHash(heading: string, content: string): string {
  return sha256Local(`${heading.trim()}\n${content.trim()}`);
}

function projectFolderRel(project: Pick<ProjectRow, "id" | "code">): string {
  if (project.id === "scene-c-yanhu") {
    return `projects/${project.code}-yanhu`;
  }
  const safeId = project.id.replace(/[^a-zA-Z0-9_-]/g, "");
  const safeCode = project.code.replace(/[^a-zA-Z0-9_-]/g, "");
  return safeCode ? `projects/${safeCode}-${safeId}` : `projects/${safeId}`;
}

export function canonicalProjectNotePaths(project: Pick<ProjectRow, "id" | "code">): {
  bg01: string;
  progress02: string;
  people03: string;
  facts04: string;
} {
  const folder = projectFolderRel(project);
  return {
    bg01: `${folder}/01-项目背景与能力边界.md`,
    progress02: `${folder}/02-项目进展与快照.md`,
    people03: `${folder}/03-涉及人员与口径红线.md`,
    facts04: `${folder}/04-对话历史与事实索引.md`,
  };
}

export function inferFactTargetNotesAndBlocks(
  project: Pick<ProjectRow, "id" | "code">,
  fact: Pick<ExtractedArchiveFact, "category" | "subject" | "predicate" | "title" | "statement">,
): {
  notePaths: string[];
  blockIds: string[];
} {
  const paths = canonicalProjectNotePaths(project);
  const noteSet = new Set<string>([paths.facts04]);
  const blockSet = new Set<string>(["04:facts"]);

  const text = `${fact.subject} ${fact.predicate} ${fact.title} ${fact.statement}`;
  const isBudgetOrQuote = /预算|报价|上限|总价|金额|底价/.test(text);
  const isActionOrRequest =
    fact.category === "confirmed_action" ||
    /回复|请求|推进|阶段|节点|截止|下周|周[一二三四五六日天]/.test(text);
  const isCapabilityOrBoundary =
    fact.category === "capability_boundary" ||
    fact.category === "missing_param" ||
    /能力|边界|风险|阻塞|参数|研发|浑水|能见度|清理|声呐/.test(text);

  if (isBudgetOrQuote) {
    noteSet.add(paths.progress02);
    blockSet.add("02:budget");
  }
  if (isActionOrRequest) {
    noteSet.add(paths.progress02);
    blockSet.add("02:requests");
  }
  if (isCapabilityOrBoundary) {
    noteSet.add(paths.bg01);
    blockSet.add("01:capabilities");
    blockSet.add("01:facts");
  }
  if (!isBudgetOrQuote && !isActionOrRequest && !isCapabilityOrBoundary) {
    noteSet.add(paths.bg01);
    blockSet.add("01:facts");
  }

  const projectLockedBlocks = db
    .select()
    .from(vaultNoteBlocks)
    .where(and(eq(vaultNoteBlocks.projectId, project.id), eq(vaultNoteBlocks.isManualLocked, true)))
    .all();

  for (const lb of projectLockedBlocks) {
    const headingNorm = lb.heading.trim().toLowerCase();
    if (
      headingNorm &&
      (fact.subject.toLowerCase().includes(headingNorm) ||
        fact.predicate.toLowerCase().includes(headingNorm) ||
        fact.title.toLowerCase().includes(headingNorm) ||
        headingNorm.includes(fact.subject.toLowerCase()))
    ) {
      noteSet.add(lb.notePath);
      blockSet.add(lb.blockId);
    }
  }

  return {
    notePaths: [...noteSet],
    blockIds: [...blockSet],
  };
}

export function listLockedBlocksForProject(projectId: string): VaultNoteBlockRow[] {
  return db
    .select()
    .from(vaultNoteBlocks)
    .where(and(eq(vaultNoteBlocks.projectId, projectId), eq(vaultNoteBlocks.isManualLocked, true)))
    .orderBy(asc(vaultNoteBlocks.notePath), asc(vaultNoteBlocks.blockId))
    .all();
}

export function renderMarkdownFromControlledBlocks(params: {
  projectId: string;
  notePath: string;
  frontmatter: string;
  headerBlock: string;
  generatedBlocks: ControlledBlockSpec[];
  allowOverwriteLockedBlockIds?: Set<string>;
}): {
  markdown: string;
  blocks: RenderedBlockOutcome[];
} {
  const existingBlocks = db
    .select()
    .from(vaultNoteBlocks)
    .where(
      and(
        eq(vaultNoteBlocks.projectId, params.projectId),
        eq(vaultNoteBlocks.notePath, params.notePath),
      ),
    )
    .orderBy(asc(vaultNoteBlocks.updatedAt))
    .all();

  const existingByBlockId = new Map(existingBlocks.map((b) => [b.blockId, b]));
  const usedBlockIds = new Set<string>();
  const outcomes: RenderedBlockOutcome[] = [];

  for (const spec of params.generatedBlocks) {
    usedBlockIds.add(spec.blockId);
    const prev = existingByBlockId.get(spec.blockId);
    const isUnlockedNow = params.allowOverwriteLockedBlockIds?.has(spec.blockId) ?? false;
    if (prev?.isManualLocked && !isUnlockedNow) {
      outcomes.push({
        blockId: prev.blockId,
        heading: prev.heading,
        content: prev.content,
        blockHash: prev.blockHash,
        isManualLocked: true,
        lockedBy: prev.lockedBy ?? null,
        lockedReason: prev.lockedReason ?? null,
      });
    } else {
      const cleanHeading = spec.heading.trim();
      const cleanContent = spec.content.trim();
      outcomes.push({
        blockId: spec.blockId,
        heading: cleanHeading,
        content: cleanContent,
        blockHash: computeControlledBlockHash(cleanHeading, cleanContent),
        isManualLocked: false,
        lockedBy: null,
        lockedReason: null,
      });
    }
  }

  for (const prev of existingBlocks) {
    if (usedBlockIds.has(prev.blockId)) continue;
    if (prev.isManualLocked) {
      outcomes.push({
        blockId: prev.blockId,
        heading: prev.heading,
        content: prev.content,
        blockHash: prev.blockHash,
        isManualLocked: true,
        lockedBy: prev.lockedBy ?? null,
        lockedReason: prev.lockedReason ?? null,
      });
    }
  }

  const sectionStrings = outcomes.map((b) => `## ${b.heading}\n${b.content}`);
  const markdown = `${params.frontmatter.trim()}\n\n${params.headerBlock.trim()}\n\n${sectionStrings.join("\n\n")}\n`;

  return {
    markdown,
    blocks: outcomes,
  };
}

export function persistNoteBlocksInTx(params: {
  projectId: string;
  notePath: string;
  revisionId: string | null;
  blocks: RenderedBlockOutcome[];
  now: number;
}): void {
  for (const b of params.blocks) {
    const existing = db
      .select()
      .from(vaultNoteBlocks)
      .where(
        and(eq(vaultNoteBlocks.notePath, params.notePath), eq(vaultNoteBlocks.blockId, b.blockId)),
      )
      .get();

    if (!existing) {
      db.insert(vaultNoteBlocks)
        .values({
          id: `vnb-${sha256Local(`${params.notePath}:${b.blockId}`).slice(0, 14)}`,
          projectId: params.projectId,
          notePath: params.notePath,
          blockId: b.blockId,
          heading: b.heading,
          content: b.content,
          blockHash: b.blockHash,
          isManualLocked: b.isManualLocked,
          lockedBy: b.lockedBy,
          lockedReason: b.lockedReason,
          revisionId: params.revisionId,
          updatedAt: params.now,
        })
        .run();
    } else if (existing.blockHash !== b.blockHash || existing.isManualLocked !== b.isManualLocked) {
      db.update(vaultNoteBlocks)
        .set({
          heading: b.heading,
          content: b.content,
          blockHash: b.blockHash,
          isManualLocked: b.isManualLocked,
          lockedBy: b.lockedBy,
          lockedReason: b.lockedReason,
          revisionId: params.revisionId,
          updatedAt: params.now,
        })
        .where(eq(vaultNoteBlocks.id, existing.id))
        .run();
    }
  }
}

export function lockVaultNoteBlock(params: {
  projectId: string;
  notePath: string;
  blockId: string;
  heading: string;
  content: string;
  operator?: string;
  reason?: string;
}): {
  ok: true;
  block: VaultNoteBlockRow;
  noteHash: string | null;
} {
  const now = Date.now();
  const cleanHeading = params.heading.trim();
  const cleanContent = params.content.trim();
  const blockHash = computeControlledBlockHash(cleanHeading, cleanContent);
  const id = `vnb-${sha256Local(`${params.notePath}:${params.blockId}`).slice(0, 14)}`;

  const existingBlock = db
    .select()
    .from(vaultNoteBlocks)
    .where(
      and(
        eq(vaultNoteBlocks.notePath, params.notePath),
        eq(vaultNoteBlocks.blockId, params.blockId),
      ),
    )
    .get();

  if (!existingBlock) {
    db.insert(vaultNoteBlocks)
      .values({
        id,
        projectId: params.projectId,
        notePath: params.notePath,
        blockId: params.blockId,
        heading: cleanHeading,
        content: cleanContent,
        blockHash,
        isManualLocked: true,
        lockedBy: params.operator ?? "local-operator",
        lockedReason: params.reason ?? "人工锁定块",
        revisionId: null,
        updatedAt: now,
      })
      .run();
  } else {
    db.update(vaultNoteBlocks)
      .set({
        heading: cleanHeading,
        content: cleanContent,
        blockHash,
        isManualLocked: true,
        lockedBy: params.operator ?? "local-operator",
        lockedReason: params.reason ?? "人工锁定块",
        updatedAt: now,
      })
      .where(eq(vaultNoteBlocks.id, existingBlock.id))
      .run();
  }

  const existingNote = db
    .select()
    .from(vaultNotes)
    .where(eq(vaultNotes.path, params.notePath))
    .get();

  let noteHash: string | null = existingNote?.contentHash ?? null;
  if (existingNote) {
    const escapedHeading = cleanHeading.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const sectionRe = new RegExp(`##\\s+${escapedHeading}\\n[\\s\\S]*?(?=\\n##\\s+|$)`);
    const replacementSection = `## ${cleanHeading}\n${cleanContent}`;
    const nextContent = sectionRe.test(existingNote.content)
      ? existingNote.content.replace(sectionRe, replacementSection)
      : `${existingNote.content.trimEnd()}\n\n${replacementSection}\n`;
    noteHash = sha256Local(nextContent);

    db.update(vaultNotes)
      .set({
        content: nextContent,
        contentHash: noteHash,
        releaseFilePath: null,
        version: existingNote.version + 1,
        updatedAt: now,
      })
      .where(eq(vaultNotes.path, existingNote.path))
      .run();

    db.insert(vaultRevisions)
      .values({
        id: `vrev-${crypto.randomUUID().slice(0, 10)}`,
        revisionId: null,
        notePath: existingNote.path,
        projectId: params.projectId,
        source: "user_edit",
        summary: `人工锁定块 ${params.blockId}：${params.reason ?? "人工修订"}`,
        contentHash: noteHash,
        beforeExcerpt: existingNote.content.slice(0, 220),
        afterExcerpt: nextContent.slice(0, 220),
        createdAt: now,
      })
      .run();
  }

  const savedBlock = db
    .select()
    .from(vaultNoteBlocks)
    .where(
      and(
        eq(vaultNoteBlocks.notePath, params.notePath),
        eq(vaultNoteBlocks.blockId, params.blockId),
      ),
    )
    .get();

  if (!savedBlock) {
    throw new Error("受控块保存后读取失败");
  }

  return {
    ok: true,
    block: savedBlock,
    noteHash,
  };
}

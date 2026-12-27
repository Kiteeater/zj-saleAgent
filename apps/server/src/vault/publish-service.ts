import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AnchoredEvidenceLocation,
  ArchiveDecisionKind,
  ArchiveExtractionOutput,
  ArchiveGroupCounts,
  ArchiveImpactPlan,
  ArchiveJobResultSummary,
  ChatNoteChange,
  ChatPersonAlertChange,
  DeterministicFactItem,
  EvidenceQuote,
  FactSourceRecord,
  KnowledgeVault,
  PendingConfirmation,
  PersonProjectLink,
  PublishManifestFile,
  VaultFolderCategory,
  VaultNoteModuleKey,
} from "@cangting/shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { verifyDraftsAgainstPolicy } from "../agent/cangting-skill.js";
import { db, getVaultDir, sqlite } from "../db/index.js";
import {
  type ArchivePlanItemRow,
  type MaterialRow,
  type ProjectRow,
  type VaultNoteRow,
  type VaultPublishRevisionRow,
  agentRuns,
  archiveJobDecisions,
  archiveJobEvents,
  archiveJobs,
  archivePlanItems,
  chatMessages,
  knowledgeCards,
  peopleProfiles,
  personProjectMemberships,
  projectPublishPointers,
  projects,
  rawMaterialSources,
  rawMaterials,
  sourceMaterials,
  structuredFacts,
  vaultNotes,
  vaultPublishRevisions,
  vaultRevisions,
} from "../db/schema.js";
import { indexProjectDerivedData } from "./derived-index.js";
import { invalidateDrafts } from "./draft-review.js";
import {
  type ConfirmationResolution,
  attentionEnabled,
  businessEvents,
  planGroupedArchiveExtraction,
  resolveStrictEvidenceQuote,
} from "./impact-planner.js";
import {
  type RenderedBlockOutcome,
  canonicalProjectNotePaths,
  inferFactTargetNotesAndBlocks,
  persistNoteBlocksInTx,
  renderMarkdownFromControlledBlocks,
} from "./note-blocks.js";
import {
  actionEvidence,
  actionFromFact,
  applyScopeChanges,
  linkActionEvidence,
  mergeActions,
} from "./sales-actions.js";

export type PublishCrashPoint =
  | "before_rename"
  | "after_rename_before_commit"
  | "after_commit_before_notify";

export class SimulatedPublishCrashError extends Error {
  readonly crashPoint: PublishCrashPoint;
  readonly revisionId: string;

  constructor(crashPoint: PublishCrashPoint, revisionId: string) {
    super(`Simulated publish crash at ${crashPoint} (${revisionId})`);
    this.name = "SimulatedPublishCrashError";
    this.crashPoint = crashPoint;
    this.revisionId = revisionId;
  }
}

export class VaultIntegrityError extends Error {
  readonly revisionId: string | null;
  readonly notePath: string;
  readonly frozen = true;

  constructor(message: string, notePath: string, revisionId: string | null) {
    super(message);
    this.name = "VaultIntegrityError";
    this.notePath = notePath;
    this.revisionId = revisionId;
  }
}

export type PublishEventBusListener = (event: {
  taskId: string;
  seq: number;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: number;
}) => void;

const publishListeners = new Set<PublishEventBusListener>();

export function registerPublishEventListener(listener: PublishEventBusListener): () => void {
  publishListeners.add(listener);
  return () => {
    publishListeners.delete(listener);
  };
}

function emitPublishedEvent(event: {
  taskId: string;
  seq: number;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: number;
}): void {
  for (const listener of publishListeners) {
    listener(event);
  }
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function normalizeRawText(rawText: string): string {
  return rawText
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

export function buildCoordinateMap(rawText: string): {
  parseVersion: number;
  lineCount: number;
  charLength: number;
  lineOffsets: number[];
} {
  const lineOffsets: number[] = [0];
  for (let i = 0; i < rawText.length; i++) {
    if (rawText[i] === "\n") {
      lineOffsets.push(i + 1);
    }
  }
  return {
    parseVersion: 1,
    lineCount: lineOffsets.length,
    charLength: rawText.length,
    lineOffsets,
  };
}

export function isReservedInternalVaultPath(relPath: string): boolean {
  const cleaned = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  return (
    cleaned.startsWith("_staging/") ||
    cleaned === "_staging" ||
    cleaned.startsWith("_releases/") ||
    cleaned === "_releases" ||
    cleaned.startsWith("_backups/") ||
    cleaned === "_backups"
  );
}

export function assertSafeVaultRelativePath(relPath: string): string {
  if (relPath.includes("\0")) {
    throw new Error("非法路径：包含空字节");
  }
  const cleaned = relPath.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned) {
    throw new Error("Vault 文件路径不能为空");
  }
  if (isReservedInternalVaultPath(cleaned)) {
    throw new Error(`禁止直接访问内部未发布目录：${relPath}`);
  }
  const segments = cleaned.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw new Error(`非法 Vault 文件路径：${relPath}`);
  }
  return segments.join("/");
}

export function assertNoSymlinkEscape(rootDir: string, targetPath: string): void {
  const lexicalRoot = path.resolve(rootDir);
  const resolvedRoot = fs.existsSync(lexicalRoot) ? fs.realpathSync(lexicalRoot) : lexicalRoot;
  const lexicalTarget = path.resolve(targetPath);

  const relativeToLexical = path.relative(lexicalRoot, lexicalTarget);
  if (relativeToLexical.startsWith("..") || path.isAbsolute(relativeToLexical)) {
    const relativeToReal = path.relative(resolvedRoot, lexicalTarget);
    if (relativeToReal.startsWith("..") || path.isAbsolute(relativeToReal)) {
      throw new Error(`路径越界：${targetPath}`);
    }
  }

  let existingAncestor = lexicalTarget;
  const tailSegments: string[] = [];
  while (!fs.existsSync(existingAncestor)) {
    tailSegments.unshift(path.basename(existingAncestor));
    const parent = path.dirname(existingAncestor);
    if (parent === existingAncestor) break;
    existingAncestor = parent;
  }
  const realAncestor = fs.existsSync(existingAncestor)
    ? fs.realpathSync(existingAncestor)
    : existingAncestor;
  const realTarget = path.resolve(realAncestor, ...tailSegments);
  if (realTarget !== resolvedRoot && !realTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`禁止符号链接逃逸：${targetPath}`);
  }
}

export function fsyncDirSync(dirPath: string): void {
  try {
    const fd = fs.openSync(dirPath, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {}
}

export function writeFileDurableSync(filePath: string, data: string | Buffer, mode?: number): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const fd = fs.openSync(tmpPath, "w", 0o644);
  try {
    if (typeof data === "string") {
      fs.writeFileSync(fd, data, "utf8");
    } else {
      fs.writeFileSync(fd, data);
    }
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (mode !== undefined) {
    fs.chmodSync(tmpPath, mode);
  }
  fs.renameSync(tmpPath, filePath);
  fsyncDirSync(dir);
}

export function projectStorageFolder(project: Pick<ProjectRow, "id" | "code">): string {
  if (project.id === "scene-c-yanhu") {
    return `projects/${project.code}-yanhu`;
  }
  const safeId = project.id.replace(/[^a-zA-Z0-9_-]/g, "");
  const safeCode = project.code.replace(/[^a-zA-Z0-9_-]/g, "");
  return safeCode ? `projects/${safeCode}-${safeId}` : `projects/${safeId}`;
}

export function inferModuleKeyFromPath(
  relPath: string,
  category: VaultFolderCategory,
): VaultNoteModuleKey {
  if (category === "rules") return "rule";
  if (category === "people") return "person";
  const base = path.posix.basename(relPath);
  if (base.startsWith("01-")) return "background";
  if (base.startsWith("02-")) return "progress";
  if (base.startsWith("03-")) return "people";
  if (base.startsWith("04-")) return "facts";
  return "other";
}

export function stableNoteIdForPath(
  relPath: string,
  category: VaultFolderCategory,
  projectId: string | null,
  personId: string | null,
): string {
  if (category === "people" && personId) {
    return `note-person-${personId}`;
  }
  if (category === "projects" && projectId) {
    const mod = inferModuleKeyFromPath(relPath, category);
    if (mod !== "other") {
      return `note-${projectId}-${mod}`;
    }
  }
  return `note-${sha256Hex(relPath).slice(0, 12)}`;
}

export function persistRawTextToDisk(params: {
  project: ProjectRow;
  materialId: string;
  rawText: string;
  fileName: string;
}): {
  rawPath: string;
  fullPath: string;
  contentHash: string;
  byteSize: number;
  normalizedText: string;
  coordinateMap: Record<string, unknown>;
} {
  const normalizedText = normalizeRawText(params.rawText);
  const contentHash = sha256Hex(normalizedText);
  const buf = Buffer.from(normalizedText, "utf8");
  const folder = projectStorageFolder(params.project);
  const safeMatId = params.materialId.replace(/[^a-zA-Z0-9_-]/g, "");
  const rawPath = `${folder}/raw/${safeMatId}.raw.txt`;
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, rawPath);
  assertNoSymlinkEscape(vaultRoot, fullPath);
  writeFileDurableSync(fullPath, buf, 0o444);
  return {
    rawPath,
    fullPath,
    contentHash,
    byteSize: buf.byteLength,
    normalizedText,
    coordinateMap: buildCoordinateMap(normalizedText),
  };
}

export function persistRawBinaryToDisk(params: {
  project: ProjectRow;
  materialId: string;
  buffer: Buffer;
  ext: string;
}): {
  rawPath: string;
  fullPath: string;
  contentHash: string;
  byteSize: number;
} {
  const safeExt = params.ext.replace(/[^a-zA-Z0-9.]/g, "").toLowerCase() || ".bin";
  const contentHash = sha256Hex(params.buffer);
  const folder = projectStorageFolder(params.project);
  const safeMatId = params.materialId.replace(/[^a-zA-Z0-9_-]/g, "");
  const rawPath = `${folder}/raw/${safeMatId}${safeExt}`;
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, rawPath);
  assertNoSymlinkEscape(vaultRoot, fullPath);
  writeFileDurableSync(fullPath, params.buffer, 0o444);
  return {
    rawPath,
    fullPath,
    contentHash,
    byteSize: params.buffer.byteLength,
  };
}

export function recordRawMaterialSource(params: {
  materialId: string;
  projectId: string;
  contentHash: string;
  sourceType: "paste" | "upload" | "legacy_import" | "supplement";
  sourceKind?: "evidence" | "supplement" | "legacy";
  fileName: string;
  sourceAuthor?: string;
  mimeType: string;
  byteSize: number;
  taskId?: string | null;
}): void {
  const now = Date.now();
  const id = `rms-${sha256Hex(`${params.projectId}:${params.materialId}:${params.contentHash}:${params.sourceType}:${params.fileName}:${params.taskId ?? ""}`).slice(0, 14)}`;
  const existing = db
    .select({ id: rawMaterialSources.id })
    .from(rawMaterialSources)
    .where(eq(rawMaterialSources.id, id))
    .get();
  if (existing) return;
  db.insert(rawMaterialSources)
    .values({
      id,
      materialId: params.materialId,
      projectId: params.projectId,
      taskId: params.taskId ?? null,
      sourceType: params.sourceType,
      sourceKind: params.sourceKind ?? "evidence",
      fileName: params.fileName,
      sourceAuthor: params.sourceAuthor ?? "未知来源",
      mimeType: params.mimeType,
      byteSize: params.byteSize,
      contentHash: params.contentHash,
      createdAt: now,
    })
    .run();
}

export function isMaterialReferencedByPublishedRevision(
  projectId: string,
  materialId: string,
): boolean {
  const facts = db
    .select({ evidenceJson: structuredFacts.evidenceJson })
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, projectId))
    .all();
  for (const f of facts) {
    if (f.evidenceJson.some((a) => a.materialId === materialId)) return true;
  }
  const memberships = db
    .select({ evidenceJson: personProjectMemberships.evidenceJson })
    .from(personProjectMemberships)
    .where(eq(personProjectMemberships.projectId, projectId))
    .all();
  for (const m of memberships) {
    if (m.evidenceJson.some((a) => a.materialId === materialId)) return true;
  }
  return false;
}

export function removeUnpublishedMaterialIfOrphan(
  projectId: string,
  materialId: string,
  excludeTaskId?: string,
): boolean {
  if (isMaterialReferencedByPublishedRevision(projectId, materialId)) {
    return false;
  }
  const otherJobs = db
    .select({ id: archiveJobs.id, materialId: archiveJobs.materialId, status: archiveJobs.status })
    .from(archiveJobs)
    .where(eq(archiveJobs.projectId, projectId))
    .all()
    .filter(
      (j) =>
        j.id !== excludeTaskId &&
        j.materialId === materialId &&
        j.status !== "cancelled" &&
        j.status !== "failed",
    );
  if (otherJobs.length > 0) {
    return false;
  }
  const rawRow = db
    .select()
    .from(rawMaterials)
    .where(and(eq(rawMaterials.materialId, materialId), eq(rawMaterials.projectId, projectId)))
    .get();
  db.delete(rawMaterialSources)
    .where(
      and(
        eq(rawMaterialSources.materialId, materialId),
        eq(rawMaterialSources.projectId, projectId),
      ),
    )
    .run();
  db.delete(rawMaterials)
    .where(and(eq(rawMaterials.materialId, materialId), eq(rawMaterials.projectId, projectId)))
    .run();
  db.delete(sourceMaterials)
    .where(and(eq(sourceMaterials.id, materialId), eq(sourceMaterials.projectId, projectId)))
    .run();
  if (rawRow) {
    removeRawFileBestEffort(path.resolve(getVaultDir(), rawRow.rawPath));
  }
  return true;
}

export function removeRawFileBestEffort(fullPath: string): void {
  try {
    if (fs.existsSync(fullPath)) {
      fs.chmodSync(fullPath, 0o644);
      fs.rmSync(fullPath, { force: true });
    }
  } catch {}
}

export function isMaterialReadonly(materialId: string): boolean {
  const row = db
    .select({ readonly: rawMaterials.readonly })
    .from(rawMaterials)
    .where(eq(rawMaterials.materialId, materialId))
    .get();
  return Boolean(row?.readonly);
}

export function cleanupOrphanRawFiles(graceMs = 60_000): { removed: string[] } {
  const vaultRoot = path.resolve(getVaultDir());
  const projectsDir = path.join(vaultRoot, "projects");
  const removed: string[] = [];
  if (!fs.existsSync(projectsDir)) {
    return { removed };
  }
  const linkedPaths = new Set(
    db
      .select({ rawPath: rawMaterials.rawPath })
      .from(rawMaterials)
      .all()
      .map((r) => r.rawPath),
  );
  const now = Date.now();
  for (const entry of fs.readdirSync(projectsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const rawDir = path.join(projectsDir, entry.name, "raw");
    if (!fs.existsSync(rawDir)) continue;
    for (const fileEntry of fs.readdirSync(rawDir, { withFileTypes: true })) {
      if (!fileEntry.isFile()) continue;
      const rel = path.posix.join("projects", entry.name, "raw", fileEntry.name);
      if (linkedPaths.has(rel)) continue;
      const fullPath = path.join(rawDir, fileEntry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (now - stat.mtimeMs >= graceMs) {
          removeRawFileBestEffort(fullPath);
          removed.push(rel);
        }
      } catch {}
    }
  }
  return { removed };
}

function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === "\n") line++;
  }
  return line;
}

function resolveSlugForPerson(name: string): string {
  const clean = name.replace(/[（(][^）)]*[）)]/g, "").trim();
  const ascii = clean
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii.length >= 2) return ascii;
  return `p-${sha256Hex(clean).slice(0, 8)}`;
}

function extractStrictAnchoredEvidence(
  quotes: EvidenceQuote[],
  materialMap: Map<string, MaterialRow>,
  projectId: string,
): { ok: boolean; anchors: AnchoredEvidenceLocation[]; errors: string[] } {
  const anchors: AnchoredEvidenceLocation[] = [];
  const errors: string[] = [];

  for (const ev of quotes) {
    const resolved = resolveStrictEvidenceQuote(ev, materialMap, projectId);
    if (!resolved.ok) {
      errors.push(resolved.error);
      continue;
    }
    anchors.push(resolved.anchor);
  }

  return { ok: errors.length === 0 && anchors.length > 0, anchors, errors };
}

interface ValidatedPersonChange {
  id: string;
  slug: string;
  name: string;
  aliases: string[];
  org: string;
  roleType: ArchiveExtractionOutput["people"][number]["roleType"];
  relationLabel: string;
  stance: string;
  coreConcerns: string[];
  redlines: string[];
  mustNotMention: string[];
  notePath: string;
  anchors: AnchoredEvidenceLocation[];
  unreadSummary: string;
}

interface ValidatedFactChange {
  id: string;
  category: ArchiveExtractionOutput["facts"][number]["category"];
  subject: string;
  predicate: string;
  value: string;
  status: ArchiveExtractionOutput["facts"][number]["status"];
  title: string;
  statement: string;
  severity: ArchiveExtractionOutput["facts"][number]["severity"];
  relatedPeople: string[];
  anchors: AnchoredEvidenceLocation[];
  sources: FactSourceRecord[];
  validFrom: string | null;
  validUntil: string | null;
  supersedesFactId: string | null;
  supersededByFactId: string | null;
}

interface CandidateFileEntry {
  meta: PublishManifestFile;
  content: string;
  tags: string[];
  wikilinks: string[];
  blocks?: RenderedBlockOutcome[];
}

export interface PartialPublishPendingMeta {
  waitingReason: string;
  pendingConfirmation: PendingConfirmation;
  groupCounts: ArchiveGroupCounts;
  publishedPlanItemIds: string[];
  pendingPlanItemIds: string[];
}

export interface PublishCandidatePayload {
  actions?: KnowledgeVault["actionRoadmap"]["actions"];
  projectId: string;
  taskId: string;
  materialId: string;
  parentRevisionId: string | null;
  projectSummary: string;
  projectStage: string;
  modelName: string;
  facts: ValidatedFactChange[];
  people: ValidatedPersonChange[];
  linkUpdates?: Array<{
    existingFactId: string;
    anchors: AnchoredEvidenceLocation[];
    sources: FactSourceRecord[];
  }>;
  files: CandidateFileEntry[];
  assistantSummary: string;
  decision?: ArchiveDecisionKind;
  impactPlan?: ArchiveImpactPlan;
  groupCounts?: ArchiveGroupCounts;
  publishedPlanItemIds?: string[];
  partialPublishPending?: PartialPublishPendingMeta | null;
  allowManualOverridePaths?: string[];
  confirmationOperator?: string;
  confirmationAction?: string;
  confirmationReason?: string;
}

function extractWikilinksLocal(markdown: string): string[] {
  const links = new Set<string>();
  const regex = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  for (const match of markdown.matchAll(regex)) {
    const target = match[1]?.trim();
    if (target) links.add(target);
  }
  return [...links];
}

function renderBlockedBackgroundMarkdown(params: {
  project: ProjectRow;
  notePath: string;
  summary: string;
  stage: string;
  facts: ValidatedFactChange[];
  people: ValidatedPersonChange[];
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
  const codeLabel = params.project.code ? `（${params.project.code}）` : "";
  const peopleLinks =
    params.people.length > 0 ? params.people.map((p) => `[[${p.name}]]`).join("、") : "暂无";
  const factLines = params.facts
    .map((f) => {
      const firstAnchor = f.anchors[0];
      const meta = [firstAnchor?.speaker, firstAnchor?.timestamp].filter(Boolean).join(" ");
      return `- **${f.title}**：${f.statement}${meta ? `（${meta}）` : ""}`;
    })
    .join("\n");
  const capabilityFacts = params.facts.filter(
    (f) =>
      f.category === "capability_boundary" ||
      f.category === "missing_param" ||
      /能力|边界|风险|阻塞|参数|研发|浑水|能见度|清理|声呐/.test(
        `${f.subject} ${f.predicate} ${f.title} ${f.statement}`,
      ),
  );
  const capLines = capabilityFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n");

  const frontmatter = `---
title: ${params.project.code ? `${params.project.code} ` : ""}项目背景与能力边界
project_id: ${params.project.id}
project_code: ${params.project.code}
stage: ${JSON.stringify(params.stage)}
tags: ${JSON.stringify(["项目背景", "能力边界", ...(params.project.code ? [params.project.code] : [])])}
---`;

  const headerBlock = `# ${params.project.name}${codeLabel}— 项目背景与能力边界

> 业主单位：${params.project.ownerOrg || "待补充"} · 渠道代理：${params.project.channelOrg ?? "待补充"} · 涉及人员：${peopleLinks}`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.project.id,
    notePath: params.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "01:overview",
        heading: "最新真相摘要",
        content: `${params.summary}\n\n- **当前阶段**：${params.stage || "待确认"}`,
      },
      {
        blockId: "01:facts",
        heading: "已核实事实要点",
        content: factLines || "- 暂无已核实事实",
      },
      {
        blockId: "01:capabilities",
        heading: "能力边界与风险提示",
        content: capLines || "- 暂无新增能力边界或缺失参数记录",
      },
    ],
  });
}

function renderBlockedProgressMarkdown(params: {
  project: ProjectRow;
  notePath: string;
  stage: string;
  facts: ValidatedFactChange[];
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
  const codeLabel = params.project.code ? `（${params.project.code}）` : "";
  const budgetFacts = params.facts.filter((f) =>
    /预算|报价|上限|总价|金额|底价/.test(`${f.subject} ${f.predicate} ${f.title}`),
  );
  const requestFacts = params.facts.filter(
    (f) =>
      f.category === "confirmed_action" ||
      /回复|请求|推进|阶段|节点|截止|下周|周[一二三四五六日天]/.test(
        `${f.subject} ${f.predicate} ${f.title} ${f.statement}`,
      ),
  );

  const budgetContent =
    budgetFacts.length > 0
      ? budgetFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n")
      : `- **当前参考预算**：${params.project.estimatedAmount || "待补充"}`;

  const requestContent =
    requestFacts.length > 0
      ? requestFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n")
      : "- 暂无已核实请求或推进节点";

  const frontmatter = `---
title: ${params.project.code ? `${params.project.code} ` : ""}项目进展与快照
project_id: ${params.project.id}
project_code: ${params.project.code}
stage: ${JSON.stringify(params.stage)}
tags: ${JSON.stringify(["项目进展", "快照", ...(params.project.code ? [params.project.code] : [])])}
---`;

  const headerBlock = `# ${params.project.name}${codeLabel}— 项目进展与快照`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.project.id,
    notePath: params.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "02:stage",
        heading: "当前状态",
        content: `- **阶段**：${params.stage || "现场信息核实中"}`,
      },
      {
        blockId: "02:budget",
        heading: "预算口径",
        content: budgetContent,
      },
      {
        blockId: "02:requests",
        heading: "客户请求与推进事项",
        content: requestContent,
      },
    ],
  });
}

function renderBlockedPeopleOverviewMarkdown(params: {
  project: ProjectRow;
  notePath: string;
  members: Array<{
    name: string;
    org: string;
    roleType: string;
    relationLabel: string;
    redlines: string[];
  }>;
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
  const codeLabel = params.project.code ? `（${params.project.code}）` : "";
  const memberLines =
    params.members.length > 0
      ? params.members
          .map(
            (m) =>
              `- [[${m.name}]]（${m.org || "待补充"} · \`${m.roleType}\`）— ${m.relationLabel}`,
          )
          .join("\n")
      : "- 暂无已确认项目关联成员";

  const redlineLines = params.members
    .flatMap((m) => m.redlines.map((r) => `- [[${m.name}]]：${r}`))
    .join("\n");

  const frontmatter = `---
title: ${params.project.code ? `${params.project.code} ` : ""}涉及人员与口径红线
project_id: ${params.project.id}
project_code: ${params.project.code}
tags: ${JSON.stringify(["人物关系", "口径红线", ...(params.project.code ? [params.project.code] : [])])}
---`;

  const headerBlock = `# ${params.project.name}${codeLabel}— 涉及人员与口径红线`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.project.id,
    notePath: params.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "03:members",
        heading: "项目关联成员",
        content: memberLines,
      },
      {
        blockId: "03:redlines",
        heading: "沟通红线摘要",
        content: redlineLines || "- 遵循默认分口径红线规范",
      },
    ],
  });
}

function renderBlockedFactsMarkdown(params: {
  project: ProjectRow;
  notePath: string;
  facts: ValidatedFactChange[];
  materials: MaterialRow[];
  linkedPeople?: Set<string>;
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
  const codeLabel = params.project.code ? `（${params.project.code}）` : "";
  const factBlocks = params.facts
    .map((f) => {
      const anchorLines = f.anchors
        .map((a) => {
          const ref = `[锚点: ${a.materialId}#L${a.lineStart ?? 1}]`;
          return `  - ${ref} ${a.speaker ? a.speaker : ""}${a.timestamp ? ` (${a.timestamp})` : ""}：「${a.quote}」`;
        })
        .join("\n");
      const peopleText =
        f.relatedPeople.length > 0
          ? `（涉及：${f.relatedPeople.map((p) => (params.linkedPeople && !params.linkedPeople.has(p) ? p : `[[${p}]]`)).join(" ")}）`
          : "";
      return `- **${f.title}**：${f.statement}${peopleText}\n${anchorLines}`;
    })
    .join("\n");

  const materialLines = params.materials
    .map(
      (m) =>
        `- \`${m.id}\` **${m.title}**（${m.type}｜${m.sourceAuthor}｜${m.recordedAt}｜${m.content.length}字）`,
    )
    .join("\n");

  const frontmatter = `---
title: ${params.project.code ? `${params.project.code} ` : ""}对话历史与事实索引
project_id: ${params.project.id}
project_code: ${params.project.code}
tags: ${JSON.stringify(["对话历史", "事实索引", "溯源", ...(params.project.code ? [params.project.code] : [])])}
---`;

  const headerBlock = `# ${params.project.name}${codeLabel}— 对话历史与事实索引`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.project.id,
    notePath: params.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "04:facts",
        heading: "确定性关键事实（↔ 精确锚定原始对话）",
        content: factBlocks || "- 暂无事实记录",
      },
      {
        blockId: "04:materials",
        heading: "已同步原始材料目录",
        content: materialLines || "- 暂无原始材料",
      },
    ],
  });
}

function renderBlockedPersonMarkdown(params: {
  projectId: string;
  person: ValidatedPersonChange;
  linkedProjects: PersonProjectLink[];
  allowOverwriteLockedBlockIds?: Set<string>;
}): { markdown: string; blocks: RenderedBlockOutcome[] } {
  const { person, linkedProjects } = params;
  const quoteLines = person.anchors
    .map(
      (a) =>
        `- [${a.materialId}#L${a.lineStart ?? 1}]${a.timestamp ? ` ${a.timestamp}` : ""}：「${a.quote}」`,
    )
    .join("\n");

  const frontmatter = `---
name: ${JSON.stringify(person.name)}
slug: ${person.slug}
org: ${JSON.stringify(person.org)}
role: ${person.roleType}
unread: true
redline_alert: ${person.redlines.length > 0}
projects: ${JSON.stringify(linkedProjects.map((p) => p.projectCode || p.projectId))}
tags: ${JSON.stringify(["人物档案", person.roleType, ...linkedProjects.map((p) => p.projectCode || p.projectId)])}
---`;

  const headerBlock = `# ${person.name}

- **单位**：${person.org || "待补充"}
- **角色**：\`${person.roleType}\`
- **常用称呼**：${person.aliases.join("、") || person.name}
- **状态标记**：🔵 有新信息待查阅${person.redlines.length > 0 ? " · 🔴 存在红线告警" : ""}
- **最新动态摘要**：${person.unreadSummary}`;

  return renderMarkdownFromControlledBlocks({
    projectId: params.projectId,
    notePath: person.notePath,
    frontmatter,
    headerBlock,
    allowOverwriteLockedBlockIds: params.allowOverwriteLockedBlockIds,
    generatedBlocks: [
      {
        blockId: "person:stance",
        heading: "立场判断",
        content: person.stance || "待补充",
      },
      {
        blockId: "person:concerns",
        heading: "核心关切",
        content:
          person.coreConcerns.length > 0
            ? person.coreConcerns.map((c) => `- ${c}`).join("\n")
            : "- 暂无",
      },
      {
        blockId: "person:projects",
        heading: "关联项目",
        content: linkedProjects
          .map(
            (lp) =>
              `- [[${lp.projectCode || lp.projectName}]] ${lp.projectName} — ${lp.relationLabel}`,
          )
          .join("\n"),
      },
      {
        blockId: "person:quotes",
        heading: "近期原话出处",
        content: quoteLines || "- 暂无原话引用",
      },
    ],
  });
}

function persistTaskPlanItems(
  taskId: string,
  incomingItems: ArchivePlanItemRow[],
): ArchivePlanItemRow[] {
  const existingRows = db
    .select()
    .from(archivePlanItems)
    .where(eq(archivePlanItems.taskId, taskId))
    .all();
  const preservedPublished = existingRows.filter(
    (r) => r.status === "published" || r.status === "link_only",
  );
  const preservedProposalHashes = new Set(preservedPublished.map((r) => r.proposalHash));

  sqlite.transaction(() => {
    for (const row of existingRows) {
      if (row.status !== "published" && row.status !== "link_only") {
        db.delete(archivePlanItems).where(eq(archivePlanItems.id, row.id)).run();
      }
    }
    for (const item of incomingItems) {
      if (preservedProposalHashes.has(item.proposalHash) && item.status === "no_op") {
        continue;
      }
      const dup = db
        .select({ id: archivePlanItems.id })
        .from(archivePlanItems)
        .where(eq(archivePlanItems.id, item.id))
        .get();
      if (dup) {
        db.update(archivePlanItems).set(item).where(eq(archivePlanItems.id, item.id)).run();
      } else {
        db.insert(archivePlanItems).values(item).run();
      }
    }
  })();

  return db
    .select()
    .from(archivePlanItems)
    .where(eq(archivePlanItems.taskId, taskId))
    .orderBy(asc(archivePlanItems.createdAt))
    .all();
}

export function computeTaskGroupCounts(taskId: string): ArchiveGroupCounts {
  const rows = db.select().from(archivePlanItems).where(eq(archivePlanItems.taskId, taskId)).all();
  return {
    publishedCount: rows.filter((r) => r.status === "published" || r.status === "auto_approved")
      .length,
    pendingCount: rows.filter((r) => r.status === "pending_confirmation").length,
    failedCount: rows.filter((r) => r.status === "failed").length,
    linkOnlyCount: rows.filter((r) => r.status === "link_only").length,
    noOpCount: rows.filter((r) => r.status === "no_op").length,
  };
}

export function validateAndPlanPublishCandidate(params: {
  project: ProjectRow;
  taskId: string;
  materialId: string;
  materialIds?: string[];
  modelName: string;
  extraction: ArchiveExtractionOutput;
  baseRevisionId: string | null;
  confirmation?: ConfirmationResolution;
  forcePublishCandidate?: boolean;
}):
  | {
      ok: true;
      mode: "publish";
      candidate: PublishCandidatePayload;
      impactPlan: ArchiveImpactPlan;
    }
  | {
      ok: true;
      mode: "link-only";
      impactPlan: ArchiveImpactPlan;
      linkUpdates: Array<{
        existingFactId: string;
        anchors: AnchoredEvidenceLocation[];
        sources: FactSourceRecord[];
      }>;
      personEvidenceUpdates: Array<{
        personId: string;
        anchors: AnchoredEvidenceLocation[];
      }>;
      assistantSummary: string;
      pendingConfirmation?: PendingConfirmation | null;
      waitingReason?: string | null;
    }
  | {
      ok: true;
      mode: "no-op";
      impactPlan: ArchiveImpactPlan;
      assistantSummary: string;
    }
  | {
      ok: false;
      status: "waiting" | "conflict" | "rejected";
      errors: string[];
      impactPlan?: ArchiveImpactPlan;
      pendingConfirmation?: PendingConfirmation | null;
    } {
  const { project, taskId, materialId, modelName, extraction, baseRevisionId, confirmation } =
    params;
  const targetMaterialIds =
    params.materialIds && params.materialIds.length > 0 ? params.materialIds : [materialId];

  const materials = db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, project.id))
    .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
    .all();
  const materialMap = new Map(materials.map((m) => [m.id, m]));

  for (const mid of targetMaterialIds) {
    if (!materialMap.has(mid)) {
      return {
        ok: false,
        status: "rejected",
        errors: [`原件不存在或不属于当前项目：${mid}`],
      };
    }
    const rawRow = db
      .select()
      .from(rawMaterials)
      .where(and(eq(rawMaterials.materialId, mid), eq(rawMaterials.projectId, project.id)))
      .get();
    if (rawRow && !rawRow.isHistoricalExtract) {
      const rawDiskPath = path.resolve(getVaultDir(), rawRow.rawPath);
      if (!fs.existsSync(rawDiskPath)) {
        return {
          ok: false,
          status: "rejected",
          errors: [`原件物理文件缺失，阻断发布：${rawRow.rawPath}`],
        };
      }
    }
  }

  const grouped = planGroupedArchiveExtraction({
    taskId,
    project,
    materials,
    targetMaterialIds,
    extraction,
    baseRevisionId,
    confirmation,
  });

  const savedPlanItems = persistTaskPlanItems(taskId, grouped.planItems);
  const groupCounts = computeTaskGroupCounts(taskId);
  const pendingRows = savedPlanItems.filter((r) => r.status === "pending_confirmation");
  const autoRows = savedPlanItems.filter((r) => r.status === "auto_approved");

  if (
    grouped.autoFacts.length === 0 &&
    grouped.autoPeople.length === 0 &&
    grouped.linkOnlyPairs.length === 0
  ) {
    if (pendingRows.length > 0) {
      return {
        ok: false,
        status: "waiting",
        errors: [grouped.pendingConfirmation?.prompt ?? "存在待确认提案，等待人工裁决"],
        impactPlan: grouped.impactPlan,
        pendingConfirmation: grouped.pendingConfirmation,
      };
    }

    if (grouped.hardErrors.length > 0) {
      return {
        ok: false,
        status: "rejected",
        errors: grouped.hardErrors,
        impactPlan: grouped.impactPlan,
      };
    }

    if (
      !params.forcePublishCandidate &&
      (groupCounts.noOpCount > 0 ||
        savedPlanItems.some((r) => r.status === "published" || r.status === "rejected"))
    ) {
      return {
        ok: true,
        mode: "no-op",
        impactPlan: grouped.impactPlan,
        assistantSummary:
          confirmation?.action === "split"
            ? "已完成跨项目噪声剥离，独立本项目事实保持已发布版本。"
            : "本次内容与当前已归档事实及出处完全一致，已记决策日志（no-op），未产生新版本或未读提醒。",
      };
    }

    return {
      ok: false,
      status: "waiting",
      errors: ["未提取到带逐字证据的确定性事实，已挂起等待确认"],
      impactPlan: grouped.impactPlan,
    };
  }

  const errors: string[] = [];
  const now = Date.now();
  const validatedFacts: ValidatedFactChange[] = [];
  const actions: KnowledgeVault["actionRoadmap"]["actions"] = [];

  const existingFacts = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, project.id))
    .all();
  const existingFactList: ValidatedFactChange[] = existingFacts.map((f) => ({
    id: f.id,
    category: f.category,
    subject: f.subject,
    predicate: f.predicate,
    value: f.value,
    status: f.status,
    title: f.title,
    statement: f.statement,
    severity: f.severity,
    relatedPeople: f.relatedPeople,
    anchors: f.evidenceJson,
    sources: f.sourcesJson ?? [],
    validFrom: f.validFrom ?? null,
    validUntil: f.validUntil ?? null,
    supersedesFactId: f.supersedesFactId ?? null,
    supersededByFactId: f.supersededByFactId ?? null,
  }));

  const buildSources = (
    anchors: AnchoredEvidenceLocation[],
    includeConfirm: boolean,
  ): FactSourceRecord[] => {
    const list: FactSourceRecord[] = anchors.map((a) => ({
      kind: "material",
      sourceId: a.materialId,
      label: a.materialTitle,
      recordedAt: now,
    }));
    if (includeConfirm && confirmation) {
      list.push({
        kind: "user_confirmation",
        sourceId: taskId,
        label: confirmation.reason || `用户确认裁决（${confirmation.action}）`,
        recordedAt: now,
        operator: confirmation.operator || "local-user",
      });
    }
    return list;
  };

  for (const rawFact of grouped.autoFacts) {
    const evCheck = extractStrictAnchoredEvidence(rawFact.evidence, materialMap, project.id);
    if (!evCheck.ok) {
      errors.push(...evCheck.errors);
      continue;
    }
    const factKey = `${project.id}:${rawFact.subject}:${rawFact.predicate}:${rawFact.value}`;
    const factId = `fact-${sha256Hex(factKey).slice(0, 10)}`;
    if (rawFact.category === "confirmed_action") {
      actions.push(
        actionFromFact({ ...rawFact, evidence: evCheck.anchors.map(actionEvidence) }, factId),
      );
    }
    const firstAnchor = evCheck.anchors[0];
    const validFrom = rawFact.validFrom || firstAnchor?.timestamp || null;
    const supersedesFactId = grouped.supersededFactMap.get(factKey) ?? null;
    validatedFacts.push({
      id: factId,
      category: rawFact.category,
      subject: rawFact.subject,
      predicate: rawFact.predicate,
      value: rawFact.value,
      status: rawFact.status,
      title: rawFact.title,
      statement: rawFact.statement,
      severity: rawFact.severity,
      relatedPeople: rawFact.relatedPeople,
      anchors: evCheck.anchors,
      sources: buildSources(evCheck.anchors, Boolean(confirmation)),
      validFrom,
      validUntil: null,
      supersedesFactId,
      supersededByFactId: null,
    });
  }

  const validatedPeople: ValidatedPersonChange[] = [];
  const existingPeopleAll = db.select().from(peopleProfiles).all();

  for (const rawPerson of grouped.autoPeople) {
    const evCheck = extractStrictAnchoredEvidence(rawPerson.evidence, materialMap, project.id);
    if (!evCheck.ok) {
      errors.push(...evCheck.errors);
      continue;
    }
    const resChoice = grouped.personResolutionMap.get(rawPerson.name);
    const linkedExisting =
      resChoice?.mode === "link" && resChoice.targetPersonId
        ? existingPeopleAll.find((p) => p.id === resChoice.targetPersonId)
        : resChoice?.mode === "create"
          ? undefined
          : existingPeopleAll.find(
              (p) =>
                p.linkedProjects.some((lp) => lp.projectId === project.id) &&
                (p.name === rawPerson.name || p.aliases.includes(rawPerson.name)),
            );
    const baseSlug =
      linkedExisting?.slug ??
      `${resolveSlugForPerson(rawPerson.name)}-${sha256Hex(`${project.id}:${rawPerson.name}`).slice(0, 6)}`;
    const personId = linkedExisting?.id ?? `person-${baseSlug}`;
    const notePath = linkedExisting?.notePath ?? `people/${baseSlug}.md`;
    const firstQuote = evCheck.anchors[0];
    const unreadSummary = firstQuote
      ? `${firstQuote.timestamp ? `${firstQuote.timestamp} ` : ""}「${firstQuote.quote.slice(0, 60)}」`
      : `项目「${project.name}」有新动态`;

    validatedPeople.push({
      id: personId,
      slug: baseSlug,
      name: rawPerson.name,
      aliases: [...new Set([rawPerson.name, ...rawPerson.aliases])],
      org: rawPerson.org || project.ownerOrg || project.name,
      roleType: rawPerson.roleType,
      relationLabel: rawPerson.relationLabel || "现场负责人",
      stance: rawPerson.stance || "提供现场实测信息",
      coreConcerns: rawPerson.coreConcerns,
      redlines: rawPerson.redlines,
      mustNotMention: rawPerson.mustNotMention,
      notePath,
      anchors: evCheck.anchors,
      unreadSummary,
    });
  }

  if (extraction.drafts.length > 0) {
    const audit = verifyDraftsAgainstPolicy({
      drafts: extraction.drafts,
    });
    if (!audit.passed) {
      errors.push(...audit.allViolations);
    }
    const existingPeople = db.select().from(peopleProfiles).all();
    const allForbidden = new Map<string, Set<string>>();
    for (const p of [...existingPeople, ...validatedPeople]) {
      if (p.mustNotMention.length === 0) continue;
      for (const key of [p.name, ...p.aliases]) {
        const set = allForbidden.get(key) ?? new Set<string>();
        for (const term of p.mustNotMention) {
          if (term.trim()) set.add(term.trim());
        }
        allForbidden.set(key, set);
      }
    }
    for (const draft of extraction.drafts) {
      for (const [personName, terms] of allForbidden.entries()) {
        if (draft.recipient.includes(personName) || draft.audienceType === "owner") {
          for (const term of terms) {
            if (draft.content.includes(term)) {
              errors.push(`草稿「${draft.title}」命中人物「${personName}」口径禁词：${term}`);
            }
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      status: "rejected",
      errors,
      impactPlan: grouped.impactPlan,
    };
  }

  const linkUpdates = grouped.linkOnlyPairs.map((pair) => {
    const evCheck = extractStrictAnchoredEvidence(
      pair.extractedFact.evidence,
      materialMap,
      project.id,
    );
    return {
      existingFactId: pair.existingFactId,
      anchors: evCheck.anchors,
      sources: buildSources(evCheck.anchors, Boolean(confirmation)),
    };
  });

  if (
    !params.forcePublishCandidate &&
    validatedFacts.length === 0 &&
    validatedPeople.length === 0 &&
    linkUpdates.length > 0
  ) {
    return {
      ok: true,
      mode: "link-only",
      impactPlan: grouped.impactPlan,
      linkUpdates,
      personEvidenceUpdates: [],
      assistantSummary:
        pendingRows.length > 0
          ? `已为 ${linkUpdates.length} 条已知事实补充新的原句出处（link-only），其余 ${pendingRows.length} 项待确认。`
          : `已为 ${linkUpdates.length} 条已知事实补充新的原句出处（link-only），正文与文件哈希保持不变。`,
      pendingConfirmation: pendingRows.length > 0 ? grouped.pendingConfirmation : null,
      waitingReason:
        pendingRows.length > 0
          ? (grouped.firstWaitingReason ??
            grouped.pendingConfirmation?.kind ??
            "confirmation_required")
          : null,
    };
  }

  const supersededIds = new Set(
    validatedFacts.map((f) => f.supersedesFactId).filter((id): id is string => Boolean(id)),
  );
  const mergedFactsMap = new Map<string, ValidatedFactChange>();
  for (const f of existingFactList) {
    if (supersededIds.has(f.id)) continue;
    if (f.supersededByFactId) continue;
    mergedFactsMap.set(f.id, f);
  }
  for (const f of validatedFacts) {
    mergedFactsMap.set(f.id, f);
  }
  const mergedFacts = [...mergedFactsMap.values()];

  const folder = projectStorageFolder(project);
  const enabled = attentionEnabled(project.id);
  const notes = db.select().from(vaultNotes).where(eq(vaultNotes.projectId, project.id)).all();
  const canonicalPaths = canonicalProjectNotePaths(project);
  const bgPath =
    (enabled && notes.find((n) => n.moduleKey === "background")?.path) ||
    assertSafeVaultRelativePath(canonicalPaths.bg01);
  const progressPath = assertSafeVaultRelativePath(canonicalPaths.progress02);
  const peopleOverviewPath = assertSafeVaultRelativePath(canonicalPaths.people03);
  const factsPath = assertSafeVaultRelativePath(canonicalPaths.facts04);

  const projectSummary =
    (pendingRows.length === 0 ? extraction.projectSummary?.trim() : "") ||
    validatedFacts.map((f) => f.statement).join("；") ||
    existingFactList
      .map((f) => f.statement)
      .slice(-3)
      .join("；");
  const projectStage = extraction.projectStage?.trim() || project.currentStage || "现场信息核实中";

  const existingProgress = db
    .select({ path: vaultNotes.path })
    .from(vaultNotes)
    .where(eq(vaultNotes.path, progressPath))
    .get();
  const existingPeopleOverview = db
    .select({ path: vaultNotes.path })
    .from(vaultNotes)
    .where(eq(vaultNotes.path, peopleOverviewPath))
    .get();

  const approvedTargetPaths = new Set<string>();
  for (const f of grouped.autoFacts) {
    const t = inferFactTargetNotesAndBlocks(project, f);
    for (const np of t.notePaths) approvedTargetPaths.add(np);
  }
  if (validatedPeople.length > 0) {
    approvedTargetPaths.add(peopleOverviewPath);
  }
  if (
    existingProgress &&
    extraction.projectStage?.trim() &&
    extraction.projectStage.trim() !== project.currentStage
  ) {
    approvedTargetPaths.add(progressPath);
  }

  const resolvedIds = new Set<string>();
  if (enabled) {
    const missing =
      db
        .select()
        .from(agentRuns)
        .where(and(eq(agentRuns.projectId, project.id), eq(agentRuns.status, "completed")))
        .orderBy(desc(agentRuns.createdAt))
        .get()?.vaultSnapshot?.techBoundary.missingParameters ?? [];
    for (const f of validatedFacts) {
      if (!f.predicate.startsWith("业务原话/") || !f.predicate.endsWith("水深范围")) continue;
      const label = f.predicate.slice(5);
      const matches = missing.filter(
        (m) =>
          m.precision !== "exact" &&
          !/精确|工况/.test(m.whyCritical) &&
          (m.site
            ? `${m.site}水深范围` === label &&
              ["水深范围", "水深"].includes(m.paramName) &&
              (m.precision === "range" || m.paramName === "水深范围")
            : m.paramName === label),
      );
      if (matches.length === 1) {
        resolvedIds.add(matches[0].id);
        f.supersedesFactId = matches[0].id;
      }
    }
  }
  const candidateFiles: CandidateFileEntry[] = [];

  const pushCandidateFile = (spec: {
    logicalPath: string;
    category: VaultFolderCategory;
    moduleKey: VaultNoteModuleKey;
    title: string;
    projectId: string | null;
    personId: string | null;
    content: string;
    blocks?: RenderedBlockOutcome[];
    tags: string[];
  }) => {
    const safeLogical = assertSafeVaultRelativePath(spec.logicalPath);
    if (safeLogical.startsWith("_rules/") || safeLogical.includes("/raw/")) {
      errors.push(`禁止发布流程改写只读规则或原件路径：${safeLogical}`);
      return;
    }
    const existingNote = db.select().from(vaultNotes).where(eq(vaultNotes.path, safeLogical)).get();
    if (
      existingNote?.manualOverride &&
      !grouped.allowManualOverridePaths.has(safeLogical) &&
      (!spec.blocks || !spec.blocks.some((b) => b.isManualLocked))
    ) {
      errors.push(`目标笔记存在人工保护，禁止静默覆盖：${safeLogical}`);
      return;
    }
    const contentBuf = Buffer.from(spec.content, "utf8");
    const contentHash = sha256Hex(contentBuf);
    if (!params.forcePublishCandidate && existingNote && existingNote.contentHash === contentHash) {
      return;
    }
    const noteId =
      existingNote?.noteId ??
      stableNoteIdForPath(safeLogical, spec.category, spec.projectId, spec.personId);
    const baseVersion = existingNote?.version ?? 0;
    const baseHash = existingNote?.contentHash ?? null;

    candidateFiles.push({
      meta: {
        noteId,
        logicalPath: safeLogical,
        relFilePath: safeLogical,
        sha256: contentHash,
        byteSize: contentBuf.byteLength,
        category: spec.category,
        moduleKey: spec.moduleKey,
        title: spec.title,
        projectId: spec.projectId,
        personId: spec.personId,
        baseVersion,
        nextVersion: baseVersion + 1,
        baseHash,
      },
      content: spec.content,
      blocks: spec.blocks,
      tags: spec.tags,
      wikilinks: extractWikilinksLocal(spec.content),
    });
  };

  if (enabled) {
    for (const [moduleKey, title] of [
      ["progress", "02-项目进展与快照"],
      ["people", "03-涉及人员"],
    ] as const) {
      const old = notes.find((n) => n.moduleKey === moduleKey);
      const lines = validatedFacts
        .filter((f) =>
          moduleKey === "progress"
            ? /业务原话\/(查坝范围|清理范围|原估)/.test(f.predicate)
            : f.relatedPeople.length && f.predicate.startsWith("业务原话/"),
        )
        .map(
          (f) => (moduleKey === "people" ? `${f.relatedPeople.join("、")} · ` : "") + f.statement,
        );
      const original = old?.content ?? `# ${title}\n`;
      const additions = lines.filter((line) => !original.includes(line));
      if (old && (!additions.length || old.manualOverride)) continue;
      pushCandidateFile({
        logicalPath: old?.path ?? `${folder}/${title}.md`,
        category: "projects",
        moduleKey,
        title,
        projectId: project.id,
        personId: null,
        content: original + additions.map((l) => `\n- ${l}`).join(""),
        tags: [title],
      });
    }
  }
  const existingBg = db
    .select({ path: vaultNotes.path })
    .from(vaultNotes)
    .where(eq(vaultNotes.path, bgPath))
    .get();
  if (enabled || !existingBg || approvedTargetPaths.has(bgPath) || params.forcePublishCandidate) {
    const renderedBg = renderBlockedBackgroundMarkdown({
      project,
      notePath: bgPath,
      summary: projectSummary,
      stage: projectStage,
      facts: mergedFacts.filter((f) => !resolvedIds.has(f.id)),
      people: validatedPeople,
      allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
    });
    pushCandidateFile({
      logicalPath: bgPath,
      category: "projects",
      moduleKey: "background",
      title: "01-项目背景与能力边界",
      projectId: project.id,
      personId: null,
      content:
        renderedBg.markdown +
        (enabled
          ? (notes
              .find((n) => n.path === bgPath)
              ?.content.split("\n")
              .filter((line) => line.includes(" · 参数编号 "))
              .map((line) => `\n${line}`)
              .join("") ?? "")
          : ""),
      blocks: renderedBg.blocks,
      tags: ["项目背景", "能力边界", ...(project.code ? [project.code] : [])],
    });
  }

  if (!enabled && approvedTargetPaths.has(progressPath)) {
    const renderedProg = renderBlockedProgressMarkdown({
      project,
      notePath: progressPath,
      stage: projectStage,
      facts: mergedFacts,
      allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
    });
    pushCandidateFile({
      logicalPath: progressPath,
      category: "projects",
      moduleKey: "progress",
      title: "02-项目进展与快照",
      projectId: project.id,
      personId: null,
      content: renderedProg.markdown,
      blocks: renderedProg.blocks,
      tags: ["项目进展", "快照", ...(project.code ? [project.code] : [])],
    });
  }

  if (!enabled && approvedTargetPaths.has(peopleOverviewPath) && validatedPeople.length > 0) {
    const existingMems = db
      .select()
      .from(personProjectMemberships)
      .where(eq(personProjectMemberships.projectId, project.id))
      .all();
    const memberMap = new Map<
      string,
      { name: string; org: string; roleType: string; relationLabel: string; redlines: string[] }
    >();
    for (const m of existingMems) {
      const prof = existingPeopleAll.find((p) => p.id === m.personId);
      if (prof) {
        memberMap.set(prof.id, {
          name: prof.name,
          org: prof.org,
          roleType: m.roleType,
          relationLabel: m.relationLabel,
          redlines: prof.redlines,
        });
      }
    }
    for (const vp of validatedPeople) {
      memberMap.set(vp.id, {
        name: vp.name,
        org: vp.org,
        roleType: vp.roleType,
        relationLabel: vp.relationLabel,
        redlines: vp.redlines,
      });
    }
    const hasAnyRedlines =
      [...memberMap.values()].some((m) => m.redlines.length > 0) ||
      validatedPeople.some((vp) => vp.mustNotMention.length > 0);
    if (existingPeopleOverview || memberMap.size >= 2 || hasAnyRedlines) {
      const renderedPeople = renderBlockedPeopleOverviewMarkdown({
        project,
        notePath: peopleOverviewPath,
        members: [...memberMap.values()],
        allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
      });
      pushCandidateFile({
        logicalPath: peopleOverviewPath,
        category: "projects",
        moduleKey: "people",
        title: "03-涉及人员与口径红线",
        projectId: project.id,
        personId: null,
        content: renderedPeople.markdown,
        blocks: renderedPeople.blocks,
        tags: ["人物关系", "口径红线", ...(project.code ? [project.code] : [])],
      });
    }
  }

  if (validatedFacts.length > 0 || params.forcePublishCandidate) {
    const renderedFacts = renderBlockedFactsMarkdown({
      linkedPeople: enabled
        ? new Set([
            ...validatedPeople.map((p) => p.name),
            ...existingPeopleAll
              .filter((p) => p.linkedProjects.some((l) => l.projectId === project.id))
              .map((p) => p.name),
          ])
        : undefined,
      project,
      notePath: factsPath,
      facts: mergedFacts,
      materials,
      allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
    });
    pushCandidateFile({
      logicalPath: factsPath,
      category: "projects",
      moduleKey: "facts",
      title: "04-对话历史与事实索引",
      projectId: project.id,
      personId: null,
      content: renderedFacts.markdown,
      blocks: renderedFacts.blocks,
      tags: ["对话历史", "事实索引", "溯源", ...(project.code ? [project.code] : [])],
    });
  }

  for (const person of validatedPeople) {
    const existingPerson = existingPeopleAll.find((p) => p.id === person.id);
    const linkedProjects: PersonProjectLink[] = [
      ...(existingPerson?.linkedProjects.filter((lp) => lp.projectId !== project.id) ?? []),
      {
        projectId: project.id,
        projectCode: project.code || project.id,
        projectName: project.name,
        relationLabel: person.relationLabel,
        isCrossProject: false,
      },
    ];
    const renderedPerson = renderBlockedPersonMarkdown({
      projectId: project.id,
      person,
      linkedProjects,
      allowOverwriteLockedBlockIds: grouped.allowOverwriteLockedBlockIds,
    });
    pushCandidateFile({
      logicalPath: person.notePath,
      category: "people",
      moduleKey: "person",
      title: person.name,
      projectId: project.id,
      personId: person.id,
      content: renderedPerson.markdown,
      blocks: renderedPerson.blocks,
      tags: ["人物档案", person.roleType, ...(project.code ? [project.code] : [])],
    });
  }

  if (errors.length > 0) {
    return {
      ok: false,
      status: "rejected",
      errors,
      impactPlan: grouped.impactPlan,
    };
  }

  const validTargets = new Set<string>([
    project.code,
    project.name,
    project.id,
    ...validatedPeople.map((p) => p.name),
    ...existingPeopleAll.map((p) => p.name),
  ]);
  const approvedPersonNames = new Set<string>([
    ...validatedPeople.map((p) => p.name),
    ...existingPeopleAll.map((p) => p.name),
  ]);
  for (const vf of validatedFacts) {
    vf.relatedPeople = vf.relatedPeople.filter((rp) => approvedPersonNames.has(rp));
  }
  for (const cf of candidateFiles) {
    for (const wl of cf.wikilinks) {
      if (!validTargets.has(wl)) {
        errors.push(`发现未解析的双向链接 [[${wl}]] 于 ${cf.meta.logicalPath}`);
      }
    }
  }
  if (errors.length > 0) {
    return {
      ok: false,
      status: "rejected",
      errors,
      impactPlan: grouped.impactPlan,
    };
  }

  const factSummaryLine = validatedFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n");
  const peopleSummaryLine = validatedPeople
    .map((p) => `- 🔵 [[${p.name}]]：${p.unreadSummary}`)
    .join("\n");
  const pendingSummaryLine =
    pendingRows.length > 0
      ? `\n**已挂起待确认项（${pendingRows.length} 项）**\n${pendingRows
          .map((p) => `- ⏳ **${p.title}**：${p.summary}`)
          .join("\n")}`
      : "";

  const assistantSummary = [
    pendingRows.length > 0
      ? `已完成项目「${project.name}${project.code ? ` ${project.code}` : ""}」独立组自动发布，其余 ${pendingRows.length} 项保留待确认：`
      : `已完成项目「${project.name}${project.code ? ` ${project.code}` : ""}」的后台核实与发布：`,
    "",
    validatedFacts.length > 0 ? `**新增已核实事实**\n${factSummaryLine}` : "",
    validatedPeople.length > 0 ? `\n**人物动态更新**\n${peopleSummaryLine}` : "",
    actions.length ? `请去「待办」核对 ${actions.length} 件事的负责人、对接人和截止时间。` : "",
    pendingSummaryLine,
  ]
    .filter(Boolean)
    .join("\n");

  const partialPublishPending: PartialPublishPendingMeta | null =
    pendingRows.length > 0 && grouped.pendingConfirmation
      ? {
          waitingReason: grouped.firstWaitingReason ?? grouped.pendingConfirmation.kind,
          pendingConfirmation: grouped.pendingConfirmation,
          groupCounts,
          publishedPlanItemIds: autoRows.map((r) => r.id),
          pendingPlanItemIds: pendingRows.map((r) => r.id),
        }
      : null;

  return {
    ok: true,
    mode: "publish",
    impactPlan: grouped.impactPlan,
    candidate: {
      actions,
      projectId: project.id,
      taskId,
      materialId,
      parentRevisionId: baseRevisionId,
      projectSummary,
      projectStage,
      modelName,
      facts: validatedFacts,
      people: validatedPeople,
      linkUpdates,
      files: candidateFiles,
      assistantSummary,
      decision: grouped.impactPlan.overallDecision,
      impactPlan: grouped.impactPlan,
      groupCounts,
      publishedPlanItemIds: autoRows.map((r) => r.id),
      partialPublishPending,
      allowManualOverridePaths: [...grouped.allowManualOverridePaths],
      confirmationOperator: confirmation?.operator,
      confirmationAction: confirmation?.action,
      confirmationReason: confirmation?.reason,
    },
  };
}

export function validateAndBuildPublishCandidate(params: {
  project: ProjectRow;
  taskId: string;
  materialId: string;
  materialIds?: string[];
  modelName: string;
  extraction: ArchiveExtractionOutput;
  baseRevisionId: string | null;
  confirmation?: ConfirmationResolution;
}):
  | {
      ok: true;
      candidate: PublishCandidatePayload;
      impactPlan: ArchiveImpactPlan;
    }
  | {
      ok: false;
      status: "waiting" | "conflict" | "rejected";
      errors: string[];
      impactPlan?: ArchiveImpactPlan;
      pendingConfirmation?: PendingConfirmation | null;
    } {
  const planned = validateAndPlanPublishCandidate({
    ...params,
    forcePublishCandidate: true,
  });
  if (!planned.ok) {
    return planned;
  }
  if (planned.mode === "publish") {
    return {
      ok: true,
      candidate: planned.candidate,
      impactPlan: planned.impactPlan,
    };
  }
  return {
    ok: false,
    status: "waiting",
    errors: [planned.assistantSummary],
    impactPlan: planned.impactPlan,
  };
}

function verifyDirAgainstManifest(dirPath: string, manifest: PublishManifestFile[]): boolean {
  if (!fs.existsSync(dirPath)) return false;
  const manifestDiskPath = path.join(dirPath, "manifest.json");
  if (!fs.existsSync(manifestDiskPath)) return false;
  for (const entry of manifest) {
    const filePath = path.resolve(dirPath, entry.relFilePath);
    assertNoSymlinkEscape(dirPath, filePath);
    if (!fs.existsSync(filePath)) return false;
    const bytes = fs.readFileSync(filePath);
    if (bytes.byteLength !== entry.byteSize) return false;
    if (sha256Hex(bytes) !== entry.sha256) return false;
  }
  return true;
}

function copyDirToBackup(
  releaseDir: string,
  backupDir: string,
  manifest: PublishManifestFile[],
): void {
  const tmpBackup = `${backupDir}.tmp-${crypto.randomUUID().slice(0, 8)}`;
  fs.mkdirSync(tmpBackup, { recursive: true });
  for (const entry of manifest) {
    const src = path.resolve(releaseDir, entry.relFilePath);
    const dst = path.resolve(tmpBackup, entry.relFilePath);
    writeFileDurableSync(dst, fs.readFileSync(src));
  }
  const srcManifest = path.join(releaseDir, "manifest.json");
  if (fs.existsSync(srcManifest)) {
    writeFileDurableSync(path.join(tmpBackup, "manifest.json"), fs.readFileSync(srcManifest));
  }
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(backupDir), { recursive: true });
  fs.renameSync(tmpBackup, backupDir);
  fsyncDirSync(path.dirname(backupDir));
}

function appendJobEventTx(
  taskId: string,
  eventType: string,
  payload: Record<string, unknown>,
  now: number,
): { seq: number; inserted: boolean } {
  if (eventType === "succeeded") {
    const existingSucceeded = db
      .select()
      .from(archiveJobEvents)
      .where(and(eq(archiveJobEvents.taskId, taskId), eq(archiveJobEvents.eventType, "succeeded")))
      .get();
    if (existingSucceeded) {
      return { seq: existingSucceeded.seq, inserted: false };
    }
  }
  const latest = db
    .select({ seq: archiveJobEvents.seq })
    .from(archiveJobEvents)
    .where(eq(archiveJobEvents.taskId, taskId))
    .orderBy(desc(archiveJobEvents.seq))
    .limit(1)
    .get();
  const nextSeq = (latest?.seq ?? 0) + 1;
  db.insert(archiveJobEvents)
    .values({
      taskId,
      seq: nextSeq,
      eventType: eventType as "succeeded",
      payload,
      createdAt: now,
    })
    .run();
  return { seq: nextSeq, inserted: true };
}

export function recordArchiveDecision(params: {
  taskId: string;
  projectId: string;
  baseRevisionId?: string | null;
  decision: ArchiveDecisionKind;
  reason: string;
  targets?: Array<Record<string, unknown>>;
  operator?: string | null;
  userAction?: string | null;
}): void {
  const targets = params.targets ?? [];
  const id = `dec-${sha256Hex(`${params.taskId}:${params.decision}:${params.reason}:${JSON.stringify(targets)}`).slice(0, 14)}`;
  const existing = db
    .select({ id: archiveJobDecisions.id })
    .from(archiveJobDecisions)
    .where(eq(archiveJobDecisions.id, id))
    .get();
  if (existing) return;
  db.insert(archiveJobDecisions)
    .values({
      id,
      taskId: params.taskId,
      projectId: params.projectId,
      baseRevisionId: params.baseRevisionId ?? null,
      decision: params.decision,
      reason: params.reason,
      targetsJson: targets,
      operator: params.operator ?? null,
      userAction: params.userAction ?? null,
      createdAt: Date.now(),
    })
    .run();
}

function mergeAnchors(
  existing: AnchoredEvidenceLocation[],
  incoming: AnchoredEvidenceLocation[],
): AnchoredEvidenceLocation[] {
  const out = [...existing];
  for (const inc of incoming) {
    const dup = out.some(
      (e) =>
        e.materialId === inc.materialId &&
        e.quote.trim() === inc.quote.trim() &&
        (e.startOffset ?? -1) === (inc.startOffset ?? -1),
    );
    if (!dup) out.push(inc);
  }
  return out;
}

function mergeFactSources(
  existing: FactSourceRecord[],
  incoming: FactSourceRecord[],
): FactSourceRecord[] {
  const out = [...existing];
  for (const inc of incoming) {
    const dup = out.some((s) => s.kind === inc.kind && s.sourceId === inc.sourceId);
    if (!dup) out.push(inc);
  }
  return out;
}

export function commitStagedRevision(revisionId: string): {
  ok: boolean;
  conflict?: boolean;
  status?: number;
  error?: string;
  revisionId: string;
  summary?: ArchiveJobResultSummary;
} {
  const rev = db
    .select()
    .from(vaultPublishRevisions)
    .where(eq(vaultPublishRevisions.id, revisionId))
    .get();
  if (!rev) {
    return { ok: false, status: 404, error: `版本不存在：${revisionId}`, revisionId };
  }
  if (rev.status === "committed" || rev.status === "notified") {
    const job = rev.taskId
      ? db.select().from(archiveJobs).where(eq(archiveJobs.id, rev.taskId)).get()
      : null;
    return { ok: true, revisionId, summary: job?.resultSummary ?? undefined };
  }

  const vaultRoot = path.resolve(getVaultDir());
  const releaseAbs = path.resolve(vaultRoot, rev.releaseDir);
  if (!verifyDirAgainstManifest(releaseAbs, rev.manifestJson)) {
    db.update(vaultPublishRevisions)
      .set({ status: "frozen" })
      .where(eq(vaultPublishRevisions.id, revisionId))
      .run();
    return { ok: false, status: 500, error: "已发布文件校验失败，版本已冻结", revisionId };
  }

  const candidate = rev.candidatePayloadJson as unknown as PublishCandidatePayload;
  const now = Date.now();

  const txResult = sqlite.transaction(() => {
    const pointer = db
      .select()
      .from(projectPublishPointers)
      .where(eq(projectPublishPointers.projectId, candidate.projectId))
      .get();
    const currentPtr = pointer?.currentRevisionId ?? null;
    if (currentPtr !== candidate.parentRevisionId) {
      db.update(vaultPublishRevisions)
        .set({ status: "conflict" })
        .where(eq(vaultPublishRevisions.id, revisionId))
        .run();
      return {
        ok: false as const,
        conflict: true,
        status: 409,
        error: `发布版本基线冲突：期望 ${candidate.parentRevisionId ?? "none"}，当前为 ${currentPtr ?? "none"}`,
      };
    }

    const allowedOverrideSet = new Set(candidate.allowManualOverridePaths ?? []);
    for (const fileEntry of rev.manifestJson) {
      const existingNote = db
        .select()
        .from(vaultNotes)
        .where(eq(vaultNotes.path, fileEntry.logicalPath))
        .get();
      const actualVersion = existingNote?.version ?? 0;
      const actualHash = existingNote?.contentHash ?? null;
      if (
        actualVersion !== fileEntry.baseVersion ||
        (fileEntry.baseHash !== null && actualHash !== fileEntry.baseHash)
      ) {
        db.update(vaultPublishRevisions)
          .set({ status: "conflict" })
          .where(eq(vaultPublishRevisions.id, revisionId))
          .run();
        return {
          ok: false as const,
          conflict: true,
          status: 409,
          error: `文档基线冲突：${fileEntry.logicalPath} 期望 v${fileEntry.baseVersion}，当前为 v${actualVersion}`,
        };
      }
      const candidateFile = candidate.files.find(
        (cf) => cf.meta.logicalPath === fileEntry.logicalPath,
      );
      const hasPreservedGranularLocks = Boolean(
        candidateFile?.blocks?.some((b) => b.isManualLocked),
      );
      if (
        existingNote?.manualOverride &&
        !allowedOverrideSet.has(fileEntry.logicalPath) &&
        !hasPreservedGranularLocks
      ) {
        db.update(vaultPublishRevisions)
          .set({ status: "conflict" })
          .where(eq(vaultPublishRevisions.id, revisionId))
          .run();
        return {
          ok: false as const,
          conflict: true,
          status: 409,
          error: `目标文档存在人工保护：${fileEntry.logicalPath}`,
        };
      }
    }

    const project = db.select().from(projects).where(eq(projects.id, candidate.projectId)).get();
    if (!project) {
      return { ok: false as const, status: 404, error: "项目不存在" };
    }

    const businessFactIds: string[] = [];
    for (const fact of candidate.facts) {
      const existingFact = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.id, fact.id))
        .get();
      const nextSources = fact.sources ?? [];
      if (!existingFact) {
        if (fact.predicate.startsWith("业务原话/")) businessFactIds.push(fact.id);
        db.insert(structuredFacts)
          .values({
            id: fact.id,
            projectId: candidate.projectId,
            revisionId,
            category: fact.category,
            subject: fact.subject,
            predicate: fact.predicate,
            value: fact.value,
            status: fact.status,
            title: fact.title,
            statement: fact.statement,
            severity: fact.severity,
            relatedPeople: fact.relatedPeople,
            evidenceJson: fact.anchors,
            sourcesJson: nextSources,
            validFrom: fact.validFrom ?? null,
            validUntil: fact.validUntil ?? null,
            supersedesFactId: fact.supersedesFactId ?? null,
            supersededByFactId: fact.supersededByFactId ?? null,
            createdAt: now,
          })
          .run();
      } else {
        db.update(structuredFacts)
          .set({
            revisionId,
            status: fact.status,
            title: fact.title,
            statement: fact.statement,
            severity: fact.severity,
            relatedPeople: [...new Set([...existingFact.relatedPeople, ...fact.relatedPeople])],
            evidenceJson: mergeAnchors(existingFact.evidenceJson, fact.anchors),
            sourcesJson: mergeFactSources(existingFact.sourcesJson ?? [], nextSources),
            validFrom: fact.validFrom ?? existingFact.validFrom ?? null,
            validUntil: fact.validUntil ?? existingFact.validUntil ?? null,
            supersedesFactId: fact.supersedesFactId ?? existingFact.supersedesFactId ?? null,
          })
          .where(eq(structuredFacts.id, fact.id))
          .run();
      }
      if (fact.supersedesFactId && fact.supersedesFactId !== fact.id) {
        db.update(structuredFacts)
          .set({
            supersededByFactId: fact.id,
            validUntil: fact.validFrom ?? String(now),
          })
          .where(
            and(
              eq(structuredFacts.projectId, candidate.projectId),
              eq(structuredFacts.id, fact.supersedesFactId),
            ),
          )
          .run();
      }
    }

    for (const lu of candidate.linkUpdates ?? []) {
      const existingLinkedFact = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.id, lu.existingFactId))
        .get();
      if (!existingLinkedFact) continue;
      db.update(structuredFacts)
        .set({
          evidenceJson: mergeAnchors(existingLinkedFact.evidenceJson, lu.anchors),
          sourcesJson: mergeFactSources(existingLinkedFact.sourcesJson ?? [], lu.sources),
        })
        .where(eq(structuredFacts.id, existingLinkedFact.id))
        .run();
    }

    const affectedPeople: ChatPersonAlertChange[] = [];
    for (const person of candidate.people) {
      const existingPerson = db
        .select()
        .from(peopleProfiles)
        .where(eq(peopleProfiles.id, person.id))
        .get();
      const linkedProjects: PersonProjectLink[] = [
        ...(existingPerson?.linkedProjects.filter((lp) => lp.projectId !== candidate.projectId) ??
          []),
        {
          projectId: candidate.projectId,
          projectCode: project.code || project.id,
          projectName: project.name,
          relationLabel: person.relationLabel,
          isCrossProject: false,
        },
      ];

      if (!existingPerson) {
        db.insert(peopleProfiles)
          .values({
            id: person.id,
            slug: person.slug,
            name: person.name,
            aliases: person.aliases,
            org: person.org,
            roleType: person.roleType,
            stance: person.stance,
            coreConcerns: person.coreConcerns,
            redlines: person.redlines,
            mustNotMention: person.mustNotMention,
            linkedProjects,
            notePath: person.notePath,
            hasUnreadUpdate: true,
            hasRedlineAlert: person.redlines.length > 0,
            unreadSummary: person.unreadSummary,
            updatedAt: now,
          })
          .run();
      } else {
        db.update(peopleProfiles)
          .set({
            aliases: [...new Set([...existingPerson.aliases, ...person.aliases])],
            org: person.org || existingPerson.org,
            stance: person.stance || existingPerson.stance,
            coreConcerns: [...new Set([...existingPerson.coreConcerns, ...person.coreConcerns])],
            redlines: [...new Set([...existingPerson.redlines, ...person.redlines])],
            mustNotMention: [
              ...new Set([...existingPerson.mustNotMention, ...person.mustNotMention]),
            ],
            linkedProjects,
            hasUnreadUpdate: true,
            hasRedlineAlert: existingPerson.hasRedlineAlert || person.redlines.length > 0,
            unreadSummary: person.unreadSummary,
            updatedAt: now,
          })
          .where(eq(peopleProfiles.id, person.id))
          .run();
      }

      const membershipId = `mem-${person.id}-${candidate.projectId}`;
      const existingMem = db
        .select()
        .from(personProjectMemberships)
        .where(eq(personProjectMemberships.id, membershipId))
        .get();
      if (!existingMem) {
        db.insert(personProjectMemberships)
          .values({
            id: membershipId,
            personId: person.id,
            projectId: candidate.projectId,
            roleType: person.roleType,
            relationLabel: person.relationLabel,
            revisionId,
            hasUnreadUpdate: true,
            unreadSummary: person.unreadSummary,
            hasRedlineAlert: person.redlines.length > 0,
            evidenceJson: person.anchors,
            updatedAt: now,
          })
          .run();
      } else {
        db.update(personProjectMemberships)
          .set({
            roleType: person.roleType,
            relationLabel: person.relationLabel,
            revisionId,
            hasUnreadUpdate: true,
            unreadSummary: person.unreadSummary,
            hasRedlineAlert: existingMem.hasRedlineAlert || person.redlines.length > 0,
            evidenceJson: person.anchors,
            updatedAt: now,
          })
          .where(eq(personProjectMemberships.id, membershipId))
          .run();
      }

      affectedPeople.push({
        personId: person.id,
        name: person.name,
        hasUnreadUpdate: true,
        hasRedlineAlert: person.redlines.length > 0,
        summary: person.unreadSummary,
      });
    }

    const updatedNotes: ChatNoteChange[] = [];
    for (const fileEntry of candidate.files) {
      const releaseRelPath = path.posix.join(rev.releaseDir, fileEntry.meta.relFilePath);
      const existingNote = db
        .select()
        .from(vaultNotes)
        .where(eq(vaultNotes.path, fileEntry.meta.logicalPath))
        .get();
      if (!existingNote) {
        db.insert(vaultNotes)
          .values({
            path: fileEntry.meta.logicalPath,
            noteId: fileEntry.meta.noteId,
            projectId: fileEntry.meta.projectId,
            personId: fileEntry.meta.personId,
            category: fileEntry.meta.category,
            moduleKey: fileEntry.meta.moduleKey,
            title: fileEntry.meta.title,
            content: fileEntry.content,
            contentHash: fileEntry.meta.sha256,
            publishedRevisionId: revisionId,
            releaseFilePath: releaseRelPath,
            frozen: false,
            tags: fileEntry.tags,
            wikilinks: fileEntry.wikilinks,
            manualOverride: false,
            version: fileEntry.meta.nextVersion,
            updatedAt: now,
          })
          .run();
        updatedNotes.push({
          notePath: fileEntry.meta.logicalPath,
          action: "created",
          summary: `发布 ${fileEntry.meta.title} (${revisionId})`,
        });
      } else {
        db.update(vaultNotes)
          .set({
            noteId: fileEntry.meta.noteId,
            projectId: fileEntry.meta.projectId,
            personId: fileEntry.meta.personId,
            category: fileEntry.meta.category,
            moduleKey: fileEntry.meta.moduleKey,
            title: fileEntry.meta.title,
            content: fileEntry.content,
            contentHash: fileEntry.meta.sha256,
            publishedRevisionId: revisionId,
            releaseFilePath: releaseRelPath,
            frozen: false,
            tags: fileEntry.tags,
            wikilinks: fileEntry.wikilinks,
            manualOverride: allowedOverrideSet.has(fileEntry.meta.logicalPath)
              ? false
              : existingNote.manualOverride,
            version: fileEntry.meta.nextVersion,
            updatedAt: now,
          })
          .where(eq(vaultNotes.path, fileEntry.meta.logicalPath))
          .run();
        updatedNotes.push({
          notePath: fileEntry.meta.logicalPath,
          action: "updated",
          summary: `更新 ${fileEntry.meta.title} (${revisionId})`,
        });
      }

      if (fileEntry.blocks && fileEntry.blocks.length > 0) {
        persistNoteBlocksInTx({
          projectId: candidate.projectId,
          notePath: fileEntry.meta.logicalPath,
          revisionId,
          blocks: fileEntry.blocks,
          now,
        });
      }

      db.insert(vaultRevisions)
        .values({
          id: `vrev-${crypto.randomUUID().slice(0, 10)}`,
          revisionId,
          notePath: fileEntry.meta.logicalPath,
          projectId: fileEntry.meta.projectId,
          source: "agent_ingest",
          summary: `原子发布 ${revisionId}`,
          contentHash: fileEntry.meta.sha256,
          beforeExcerpt: existingNote ? existingNote.content.slice(0, 260) : "",
          afterExcerpt: fileEntry.content.slice(0, 260),
          createdAt: now,
        })
        .run();
    }

    if (!pointer) {
      db.insert(projectPublishPointers)
        .values({
          projectId: candidate.projectId,
          currentRevisionId: revisionId,
          updatedAt: now,
        })
        .run();
    } else {
      db.update(projectPublishPointers)
        .set({
          currentRevisionId: revisionId,
          updatedAt: now,
        })
        .where(eq(projectPublishPointers.projectId, candidate.projectId))
        .run();
    }

    db.update(projects)
      .set({
        currentStage: candidate.projectStage,
        updatedAt: now,
      })
      .where(eq(projects.id, candidate.projectId))
      .run();

    const allProjectFacts = db
      .select()
      .from(structuredFacts)
      .where(eq(structuredFacts.projectId, candidate.projectId))
      .all();
    const compatVault: KnowledgeVault = {
      truthReconciliation: {
        summary: candidate.projectSummary,
        projectStage: candidate.projectStage,
        budgetStatus: project.estimatedAmount || "待补充",
        timelineOverview: "已接入首条实测事实",
        conflicts: [],
        crossProjectNoise: [],
      },
      stakeholderProtocol: {
        stakeholders: candidate.people.map((p) => ({
          id: p.id,
          name: p.name,
          org: p.org,
          roleType: p.roleType,
          stance: p.stance,
          coreConcerns: p.coreConcerns,
          evidence: p.anchors.map((a) => ({
            materialId: a.materialId,
            materialTitle: a.materialTitle,
            quote: a.quote,
            speaker: a.speaker,
            timestamp: a.timestamp,
          })),
        })),
        communicationRedlines: [],
      },
      techBoundary: {
        asrCorrections: [],
        capabilityItems: [],
        missingParameters: [],
      },
      actionRoadmap: mergeActions(candidate.projectId, candidate.actions ?? []),
      isolatedDrafts: { drafts: [] },
    };

    if (attentionEnabled(candidate.projectId)) {
      const prior = db
        .select()
        .from(agentRuns)
        .where(and(eq(agentRuns.projectId, candidate.projectId), eq(agentRuns.status, "completed")))
        .orderBy(desc(agentRuns.createdAt))
        .get()?.vaultSnapshot;
      if (prior) {
        compatVault.techBoundary = prior.techBoundary;
        compatVault.isolatedDrafts = prior.isolatedDrafts;
        compatVault.stakeholderProtocol = {
          ...prior.stakeholderProtocol,
          stakeholders: [
            ...prior.stakeholderProtocol.stakeholders.filter(
              (s) => !candidate.people.some((p) => p.id === s.id),
            ),
            ...compatVault.stakeholderProtocol.stakeholders,
          ],
        };
        compatVault.truthReconciliation = {
          ...prior.truthReconciliation,
          projectStage: candidate.projectStage,
        };
      }
      invalidateDrafts(
        compatVault,
        candidate.facts.filter((f) => businessFactIds.includes(f.id)).map((f) => f.predicate),
      );
      const missing = compatVault.techBoundary.missingParameters;
      for (const f of candidate.facts) {
        if (f.category === "missing_param" && !missing.some((m) => m.id === f.id))
          missing.push({
            id: f.id,
            paramName: f.title,
            blockingStep: "研发评估",
            whyCritical: f.statement,
            askWhom: f.relatedPeople[0] ?? "待确认",
            evidence: f.anchors.map(actionEvidence),
          });
        if (
          f.predicate === "业务原话/原估" &&
          !prior?.truthReconciliation.budgetStatus.includes("上限")
        )
          compatVault.truthReconciliation.budgetStatus = `原估 ${f.value}`;
        if (f.supersedesFactId && f.predicate.endsWith("水深范围")) {
          const index = missing.findIndex((m) => m.id === f.supersedesFactId);
          if (index >= 0) missing.splice(index, 1);
        }
      }
      applyScopeChanges(
        compatVault.actionRoadmap,
        candidate.facts.map((f) => ({ ...f, evidence: f.anchors.map(actionEvidence) })),
      );
    }
    const runId = `run-${revisionId}`;
    const existingRun = db.select().from(agentRuns).where(eq(agentRuns.id, runId)).get();
    if (!existingRun) {
      db.insert(agentRuns)
        .values({
          id: runId,
          projectId: candidate.projectId,
          status: "completed",
          triggerReason: `后台归档任务 ${candidate.taskId}`,
          modelName: candidate.modelName,
          traceEvents: [],
          diffSummary: [
            {
              cardType: "truth_reconciliation",
              cardTitle: "项目背景与事实索引",
              changeType: "added",
              summary: `发布 ${allProjectFacts.length} 条核实事实`,
              details: candidate.facts.map((f) => f.statement),
            },
          ],
          vaultSnapshot: compatVault,
          policyViolationsIntercepted: 0,
          durationMs: 0,
          createdAt: now,
        })
        .run();
    }

    if (attentionEnabled(candidate.projectId)) {
      db.update(knowledgeCards)
        .set({ payload: compatVault.isolatedDrafts, runId, updatedAt: now })
        .where(
          and(
            eq(knowledgeCards.projectId, candidate.projectId),
            eq(knowledgeCards.cardType, "isolated_drafts"),
          ),
        )
        .run();
      const payload = compatVault.techBoundary;
      const change = {
        runId,
        payload,
        updatedAt: now,
        changeStatus: "updated" as const,
        changeSummary: "同步参数",
      };
      db.insert(knowledgeCards)
        .values({
          id: `${candidate.projectId}:tech_boundary`,
          projectId: candidate.projectId,
          cardType: "tech_boundary",
          title: "技术边界",
          ...change,
        })
        .onConflictDoUpdate({ target: knowledgeCards.id, set: change })
        .run();
    }
    if (
      candidate.actions?.length ||
      (attentionEnabled(candidate.projectId) && compatVault.actionRoadmap.actions.length)
    ) {
      const payload = compatVault.actionRoadmap;
      const change = {
        runId,
        payload,
        updatedAt: now,
        changeStatus: "updated" as const,
        changeSummary: "归档销售待办",
      };
      db.insert(knowledgeCards)
        .values({
          id: `${candidate.projectId}:action_roadmap`,
          projectId: candidate.projectId,
          cardType: "action_roadmap",
          title: "分阶段推进路线卡",
          ...change,
        })
        .onConflictDoUpdate({ target: knowledgeCards.id, set: change })
        .run();
    }

    db.delete(knowledgeCards)
      .where(
        and(
          eq(knowledgeCards.projectId, candidate.projectId),
          eq(knowledgeCards.cardType, "truth_reconciliation"),
        ),
      )
      .run();
    db.insert(knowledgeCards)
      .values({
        id: `${candidate.projectId}:truth_reconciliation`,
        projectId: candidate.projectId,
        runId,
        cardType: "truth_reconciliation",
        title: "项目背景与核实事实",
        payload: compatVault.truthReconciliation as unknown as Record<string, unknown>,
        changeStatus: "updated",
        changeSummary: candidate.projectSummary,
        updatedAt: now,
      })
      .run();

    if ((candidate.publishedPlanItemIds ?? []).length > 0) {
      db.update(archivePlanItems)
        .set({
          status: "published",
          publishedRevisionId: revisionId,
          updatedAt: now,
        })
        .where(inArray(archivePlanItems.id, candidate.publishedPlanItemIds ?? []))
        .run();
    }
    db.update(archivePlanItems)
      .set({
        publishedRevisionId: revisionId,
        updatedAt: now,
      })
      .where(
        and(
          eq(archivePlanItems.taskId, candidate.taskId),
          eq(archivePlanItems.status, "link_only"),
        ),
      )
      .run();

    const partial = candidate.partialPublishPending ?? null;
    if (partial && partial.pendingPlanItemIds.length > 0) {
      db.update(archivePlanItems)
        .set({
          baseRevisionId: revisionId,
          updatedAt: now,
        })
        .where(inArray(archivePlanItems.id, partial.pendingPlanItemIds))
        .run();
    }

    const groupCounts = computeTaskGroupCounts(candidate.taskId);

    const jobRow = db.select().from(archiveJobs).where(eq(archiveJobs.id, candidate.taskId)).get();
    let assistantMessageId = jobRow?.assistantMessageId ?? null;
    if (!assistantMessageId) {
      assistantMessageId = `msg-a-${crypto.randomUUID().slice(0, 8)}`;
      db.insert(chatMessages)
        .values({
          id: assistantMessageId,
          conversationId: jobRow?.conversationId,
          projectId: candidate.projectId,
          role: "assistant",
          mode: "ingest",
          content: candidate.assistantSummary,
          attachments: [],
          traceEvents: [],
          updatedNotes,
          affectedPeople,
          runId: candidate.taskId,
          createdAt: now,
        })
        .run();
    }

    const prevSummary = jobRow?.resultSummary ?? null;
    const mergedFactIds = [
      ...new Set([...(prevSummary?.factIds ?? []), ...candidate.facts.map((f) => f.id)]),
    ];
    const mergedPersonIds = [
      ...new Set([...(prevSummary?.personIds ?? []), ...candidate.people.map((p) => p.id)]),
    ];

    const resultSummary: ArchiveJobResultSummary = {
      materialId: candidate.materialId,
      revisionId,
      factIds: mergedFactIds,
      personIds: mergedPersonIds,
      updatedNotes,
      affectedPeople,
      assistantMessageId,
      summaryText: candidate.assistantSummary,
      decision: candidate.decision ?? "update",
      groupCounts,
    };

    if (candidate.impactPlan) {
      recordArchiveDecision({
        taskId: candidate.taskId,
        projectId: candidate.projectId,
        baseRevisionId: candidate.parentRevisionId,
        decision: candidate.impactPlan.overallDecision,
        reason: partial
          ? `分组自动发布 ${revisionId}，保留 ${partial.pendingPlanItemIds.length} 项待确认`
          : `发布版本 ${revisionId}`,
        targets: candidate.impactPlan.targets as unknown as Array<Record<string, unknown>>,
        operator: candidate.confirmationOperator ?? null,
        userAction: candidate.confirmationAction ?? null,
      });
    }

    if (partial) {
      appendJobEventTx(
        candidate.taskId,
        "vault_updated",
        {
          taskId: candidate.taskId,
          status: "waiting",
          materialId: candidate.materialId,
          revisionId,
          factIds: resultSummary.factIds,
          personIds: resultSummary.personIds,
          updatedNotes,
          affectedPeople,
          groupCounts,
          assistantMessageId,
        },
        now,
      );
      appendJobEventTx(
        candidate.taskId,
        "waiting",
        {
          taskId: candidate.taskId,
          status: "waiting",
          materialId: candidate.materialId,
          revisionId,
          waitingReason: partial.waitingReason,
          groupCounts,
          message: `独立项已自动发布（${revisionId}），其余 ${partial.pendingPlanItemIds.length} 项待确认`,
        },
        now,
      );

      db.update(archiveJobs)
        .set({
          status: "waiting",
          stageDetail: `独立项已自动发布（${revisionId}），其余 ${partial.pendingPlanItemIds.length} 项待确认`,
          checkpointStage: "validating",
          baseRevisionId: revisionId,
          publishedRevisionId: revisionId,
          waitingReason: partial.waitingReason,
          pendingConfirmationJson: partial.pendingConfirmation,
          impactPlanJson: candidate.impactPlan
            ? { ...candidate.impactPlan, businessFactIds }
            : null,
          assistantMessageId,
          resultSummary,
          errorMessage: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRunAt: null,
          updatedAt: now,
          completedAt: null,
        })
        .where(eq(archiveJobs.id, candidate.taskId))
        .run();
    } else {
      const succeededPayload = {
        taskId: candidate.taskId,
        status: "succeeded",
        materialId: candidate.materialId,
        revisionId,
        decision: resultSummary.decision,
        factIds: resultSummary.factIds,
        personIds: resultSummary.personIds,
        updatedNotes,
        affectedPeople,
        groupCounts,
        assistantMessageId,
      };
      appendJobEventTx(candidate.taskId, "succeeded", succeededPayload, now);

      db.update(archiveJobs)
        .set({
          status: "succeeded",
          stageDetail: `已发布版本 ${revisionId}`,
          checkpointStage: "succeeded",
          waitingReason: null,
          pendingConfirmationJson: null,
          impactPlanJson: candidate.impactPlan
            ? { ...candidate.impactPlan, businessFactIds }
            : null,
          publishedRevisionId: revisionId,
          assistantMessageId,
          resultSummary,
          errorMessage: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRunAt: null,
          updatedAt: now,
          completedAt: now,
        })
        .where(eq(archiveJobs.id, candidate.taskId))
        .run();
    }

    db.update(vaultPublishRevisions)
      .set({
        status: "committed",
        committedAt: now,
      })
      .where(eq(vaultPublishRevisions.id, revisionId))
      .run();

    return { ok: true as const, summary: resultSummary };
  })();

  if (!txResult.ok) {
    return {
      ok: false,
      conflict: txResult.conflict,
      status: txResult.status,
      error: txResult.error,
      revisionId,
    };
  }

  try {
    indexProjectDerivedData(candidate.projectId, revisionId);
  } catch {}

  return {
    ok: true,
    revisionId,
    summary: txResult.summary,
  };
}

export function applyLinkOnlyDecision(params: {
  taskId: string;
  projectId: string;
  materialId: string;
  impactPlan: ArchiveImpactPlan;
  linkUpdates: Array<{
    existingFactId: string;
    anchors: AnchoredEvidenceLocation[];
    sources: FactSourceRecord[];
  }>;
  personEvidenceUpdates: Array<{
    personId: string;
    anchors: AnchoredEvidenceLocation[];
  }>;
  assistantSummary: string;
  operator?: string | null;
  pendingConfirmation?: PendingConfirmation | null;
  waitingReason?: string | null;
}): ArchiveJobResultSummary {
  const now = Date.now();
  const summary = sqlite.transaction(() => {
    const linkedFactIds: string[] = [];
    for (const lu of params.linkUpdates) {
      const existing = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.id, lu.existingFactId))
        .get();
      if (!existing) continue;
      db.update(structuredFacts)
        .set({
          evidenceJson: mergeAnchors(existing.evidenceJson, lu.anchors),
          sourcesJson: mergeFactSources(existing.sourcesJson ?? [], lu.sources),
        })
        .where(eq(structuredFacts.id, existing.id))
        .run();
      if (existing.category === "confirmed_action") {
        linkActionEvidence(
          params.projectId,
          existing.id,
          mergeAnchors(existing.evidenceJson, lu.anchors),
        );
      }
      linkedFactIds.push(existing.id);
    }
    const linkedPersonIds: string[] = [];
    for (const pu of params.personEvidenceUpdates) {
      const membershipId = `mem-${pu.personId}-${params.projectId}`;
      const mem = db
        .select()
        .from(personProjectMemberships)
        .where(eq(personProjectMemberships.id, membershipId))
        .get();
      if (!mem) continue;
      db.update(personProjectMemberships)
        .set({
          evidenceJson: mergeAnchors(mem.evidenceJson, pu.anchors),
          updatedAt: now,
        })
        .where(eq(personProjectMemberships.id, membershipId))
        .run();
      linkedPersonIds.push(pu.personId);
    }
    const currentRevId = getProjectCurrentRevisionId(params.projectId);
    db.update(archivePlanItems)
      .set({
        publishedRevisionId: currentRevId,
        updatedAt: now,
      })
      .where(
        and(eq(archivePlanItems.taskId, params.taskId), eq(archivePlanItems.status, "link_only")),
      )
      .run();
    const groupCounts = computeTaskGroupCounts(params.taskId);

    recordArchiveDecision({
      taskId: params.taskId,
      projectId: params.projectId,
      baseRevisionId: params.impactPlan.baseRevisionId,
      decision: "link-only",
      reason: params.assistantSummary,
      targets: params.impactPlan.targets as unknown as Array<Record<string, unknown>>,
      operator: params.operator ?? null,
    });
    const jobRow = db.select().from(archiveJobs).where(eq(archiveJobs.id, params.taskId)).get();
    let assistantMessageId = jobRow?.assistantMessageId ?? null;
    if (!assistantMessageId) {
      assistantMessageId = `msg-a-${crypto.randomUUID().slice(0, 8)}`;
      db.insert(chatMessages)
        .values({
          id: assistantMessageId,
          conversationId: jobRow?.conversationId,
          projectId: params.projectId,
          role: "assistant",
          mode: "ingest",
          content: params.assistantSummary,
          attachments: [],
          traceEvents: [],
          updatedNotes: [],
          affectedPeople: [],
          citationsJson: [],
          runId: params.taskId,
          createdAt: now,
        })
        .run();
    }
    const resultSummary: ArchiveJobResultSummary = {
      materialId: params.materialId,
      revisionId: currentRevId ?? "link-only",
      factIds: linkedFactIds,
      personIds: linkedPersonIds,
      updatedNotes: [],
      affectedPeople: [],
      assistantMessageId,
      summaryText: params.assistantSummary,
      decision: "link-only",
      groupCounts,
    };

    const hasRemainingPending = Boolean(params.pendingConfirmation) || groupCounts.pendingCount > 0;
    if (hasRemainingPending) {
      const effectiveWaitingReason =
        params.waitingReason ??
        params.pendingConfirmation?.kind ??
        jobRow?.waitingReason ??
        "confirmation_required";
      const effectivePending =
        params.pendingConfirmation ?? jobRow?.pendingConfirmationJson ?? null;
      appendJobEventTx(
        params.taskId,
        "waiting",
        {
          taskId: params.taskId,
          status: "waiting",
          decision: "link-only",
          materialId: params.materialId,
          revisionId: currentRevId,
          waitingReason: effectiveWaitingReason,
          factIds: linkedFactIds,
          personIds: linkedPersonIds,
          groupCounts,
          assistantMessageId,
          message: params.assistantSummary,
        },
        now,
      );
      db.update(archiveJobs)
        .set({
          status: "waiting",
          stageDetail: params.assistantSummary,
          checkpointStage: "validating",
          baseRevisionId: currentRevId,
          waitingReason: effectiveWaitingReason,
          pendingConfirmationJson: effectivePending,
          impactPlanJson: params.impactPlan,
          assistantMessageId,
          resultSummary,
          errorMessage: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRunAt: null,
          updatedAt: now,
          completedAt: null,
        })
        .where(eq(archiveJobs.id, params.taskId))
        .run();
    } else {
      appendJobEventTx(
        params.taskId,
        "succeeded",
        {
          taskId: params.taskId,
          status: "succeeded",
          decision: "link-only",
          materialId: params.materialId,
          revisionId: currentRevId,
          factIds: linkedFactIds,
          personIds: linkedPersonIds,
          groupCounts,
          assistantMessageId,
        },
        now,
      );
      db.update(archiveJobs)
        .set({
          status: "succeeded",
          stageDetail: "已补链出处，正文未变更（link-only）",
          checkpointStage: "succeeded",
          waitingReason: null,
          pendingConfirmationJson: null,
          impactPlanJson: params.impactPlan,
          assistantMessageId,
          resultSummary,
          errorMessage: null,
          leaseOwner: null,
          leaseExpiresAt: null,
          nextRunAt: null,
          updatedAt: now,
          completedAt: now,
        })
        .where(eq(archiveJobs.id, params.taskId))
        .run();
    }
    return resultSummary;
  })();
  try {
    indexProjectDerivedData(params.projectId, getProjectCurrentRevisionId(params.projectId));
  } catch {}
  return summary;
}

export function applyNoOpDecision(params: {
  taskId: string;
  projectId: string;
  materialId: string;
  impactPlan: ArchiveImpactPlan;
  assistantSummary: string;
  operator?: string | null;
}): ArchiveJobResultSummary {
  const now = Date.now();
  return sqlite.transaction(() => {
    recordArchiveDecision({
      taskId: params.taskId,
      projectId: params.projectId,
      baseRevisionId: params.impactPlan.baseRevisionId,
      decision: "no-op",
      reason: params.assistantSummary,
      targets: params.impactPlan.targets as unknown as Array<Record<string, unknown>>,
      operator: params.operator ?? null,
    });
    const currentRevId = getProjectCurrentRevisionId(params.projectId);
    const jobRow = db.select().from(archiveJobs).where(eq(archiveJobs.id, params.taskId)).get();
    const prevSummary = jobRow?.resultSummary ?? null;
    const groupCounts = computeTaskGroupCounts(params.taskId);
    let assistantMessageId = jobRow?.assistantMessageId ?? null;
    if (!assistantMessageId) {
      assistantMessageId = `msg-a-${crypto.randomUUID().slice(0, 8)}`;
      db.insert(chatMessages)
        .values({
          id: assistantMessageId,
          conversationId: jobRow?.conversationId,
          projectId: params.projectId,
          role: "assistant",
          mode: "ingest",
          content: params.assistantSummary,
          attachments: [],
          traceEvents: [],
          updatedNotes: [],
          affectedPeople: [],
          citationsJson: [],
          runId: params.taskId,
          createdAt: now,
        })
        .run();
    }
    const preservedRevId = jobRow?.publishedRevisionId ?? currentRevId ?? "no-op";
    const resultSummary: ArchiveJobResultSummary = {
      materialId: params.materialId,
      revisionId: preservedRevId,
      factIds: prevSummary?.factIds ?? [],
      personIds: prevSummary?.personIds ?? [],
      updatedNotes: prevSummary?.updatedNotes ?? [],
      affectedPeople: prevSummary?.affectedPeople ?? [],
      assistantMessageId,
      summaryText: params.assistantSummary,
      decision: prevSummary?.decision === "update" ? "update" : "no-op",
      groupCounts,
    };
    appendJobEventTx(
      params.taskId,
      "succeeded",
      {
        taskId: params.taskId,
        status: "succeeded",
        decision: resultSummary.decision,
        materialId: params.materialId,
        revisionId: jobRow?.publishedRevisionId ?? currentRevId,
        factIds: resultSummary.factIds,
        personIds: resultSummary.personIds,
        groupCounts,
        assistantMessageId,
      },
      now,
    );
    db.update(archiveJobs)
      .set({
        status: "succeeded",
        stageDetail: jobRow?.publishedRevisionId
          ? `已完成确认收尾（保留版本 ${jobRow.publishedRevisionId}）`
          : "内容与现状完全一致，跳过发布（no-op）",
        checkpointStage: "succeeded",
        waitingReason: null,
        pendingConfirmationJson: null,
        impactPlanJson: params.impactPlan,
        assistantMessageId,
        resultSummary,
        errorMessage: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        nextRunAt: null,
        updatedAt: now,
        completedAt: now,
      })
      .where(eq(archiveJobs.id, params.taskId))
      .run();
    return resultSummary;
  })();
}

export function notifyCommittedRevision(revisionId: string): void {
  const rev = db
    .select()
    .from(vaultPublishRevisions)
    .where(eq(vaultPublishRevisions.id, revisionId))
    .get();
  if (!rev || rev.status === "notified") return;
  if (rev.status !== "committed") return;

  if (rev.taskId) {
    const events = db
      .select()
      .from(archiveJobEvents)
      .where(
        and(
          eq(archiveJobEvents.taskId, rev.taskId),
          inArray(archiveJobEvents.eventType, ["vault_updated", "waiting", "succeeded"]),
        ),
      )
      .orderBy(asc(archiveJobEvents.seq))
      .all();
    for (const event of events) {
      if (event.payload.revisionId === revisionId) emitPublishedEvent(event);
    }
  }

  db.update(vaultPublishRevisions)
    .set({
      status: "notified",
      notifiedAt: Date.now(),
    })
    .where(eq(vaultPublishRevisions.id, revisionId))
    .run();
}

export function publishArchiveCandidate(
  candidate: PublishCandidatePayload,
  options?: { crashPoint?: PublishCrashPoint },
): {
  ok: boolean;
  conflict?: boolean;
  status?: number;
  error?: string;
  revisionId: string;
  summary?: ArchiveJobResultSummary;
} {
  const revisionId = `rev-${crypto.randomUUID().slice(0, 10)}`;
  const vaultRoot = path.resolve(getVaultDir());
  const stageRel = path.posix.join("_staging", revisionId);
  const releaseRel = path.posix.join("_releases", candidate.projectId, revisionId);
  const backupRel = path.posix.join("_backups", candidate.projectId, revisionId);
  const stageAbs = path.resolve(vaultRoot, stageRel);
  const releaseAbs = path.resolve(vaultRoot, releaseRel);
  const backupAbs = path.resolve(vaultRoot, backupRel);

  const manifest = candidate.files.map((f) => f.meta);
  const now = Date.now();

  db.insert(vaultPublishRevisions)
    .values({
      id: revisionId,
      projectId: candidate.projectId,
      taskId: candidate.taskId,
      parentRevisionId: candidate.parentRevisionId,
      status: "preparing",
      stageDir: stageRel,
      releaseDir: releaseRel,
      manifestJson: manifest,
      candidatePayloadJson: candidate as unknown as Record<string, unknown>,
      createdAt: now,
      committedAt: null,
      notifiedAt: null,
    })
    .run();

  fs.mkdirSync(stageAbs, { recursive: true });
  for (const fileEntry of candidate.files) {
    const fileAbs = path.resolve(stageAbs, fileEntry.meta.relFilePath);
    assertNoSymlinkEscape(stageAbs, fileAbs);
    writeFileDurableSync(fileAbs, fileEntry.content, 0o444);
  }
  const manifestContent = JSON.stringify(
    {
      revisionId,
      projectId: candidate.projectId,
      taskId: candidate.taskId,
      createdAt: now,
      files: manifest,
    },
    null,
    2,
  );
  writeFileDurableSync(path.join(stageAbs, "manifest.json"), manifestContent, 0o444);
  fsyncDirSync(stageAbs);

  if (!verifyDirAgainstManifest(stageAbs, manifest)) {
    fs.rmSync(stageAbs, { recursive: true, force: true });
    db.update(vaultPublishRevisions)
      .set({ status: "aborted" })
      .where(eq(vaultPublishRevisions.id, revisionId))
      .run();
    return { ok: false, status: 500, error: "暂存版本文件校验失败", revisionId };
  }

  if (options?.crashPoint === "before_rename") {
    throw new SimulatedPublishCrashError("before_rename", revisionId);
  }

  fs.mkdirSync(path.dirname(releaseAbs), { recursive: true });
  fs.renameSync(stageAbs, releaseAbs);
  fsyncDirSync(path.dirname(releaseAbs));
  copyDirToBackup(releaseAbs, backupAbs, manifest);

  db.update(vaultPublishRevisions)
    .set({ status: "staged" })
    .where(eq(vaultPublishRevisions.id, revisionId))
    .run();

  if (options?.crashPoint === "after_rename_before_commit") {
    throw new SimulatedPublishCrashError("after_rename_before_commit", revisionId);
  }

  const commitRes = commitStagedRevision(revisionId);
  if (!commitRes.ok) {
    return commitRes;
  }

  if (options?.crashPoint === "after_commit_before_notify") {
    throw new SimulatedPublishCrashError("after_commit_before_notify", revisionId);
  }

  notifyCommittedRevision(revisionId);
  return commitRes;
}

export function recoverPendingPublications(): {
  resumed: string[];
  notified: string[];
  cleaned: string[];
  frozen: string[];
} {
  const resumed: string[] = [];
  const notified: string[] = [];
  const cleaned: string[] = [];
  const frozen: string[] = [];
  const vaultRoot = path.resolve(getVaultDir());

  const pending = db
    .select()
    .from(vaultPublishRevisions)
    .where(inArray(vaultPublishRevisions.status, ["preparing", "staged", "committed"]))
    .orderBy(asc(vaultPublishRevisions.createdAt))
    .all();

  for (const rev of pending) {
    const stageAbs = path.resolve(vaultRoot, rev.stageDir);
    const releaseAbs = path.resolve(vaultRoot, rev.releaseDir);
    const backupAbs = path.resolve(vaultRoot, "_backups", rev.projectId, rev.id);

    if (rev.status === "committed") {
      notifyCommittedRevision(rev.id);
      notified.push(rev.id);
      continue;
    }

    if (rev.status === "preparing") {
      if (fs.existsSync(releaseAbs) && verifyDirAgainstManifest(releaseAbs, rev.manifestJson)) {
        copyDirToBackup(releaseAbs, backupAbs, rev.manifestJson);
        db.update(vaultPublishRevisions)
          .set({ status: "staged" })
          .where(eq(vaultPublishRevisions.id, rev.id))
          .run();
      } else if (fs.existsSync(stageAbs) && verifyDirAgainstManifest(stageAbs, rev.manifestJson)) {
        fs.mkdirSync(path.dirname(releaseAbs), { recursive: true });
        fs.renameSync(stageAbs, releaseAbs);
        fsyncDirSync(path.dirname(releaseAbs));
        copyDirToBackup(releaseAbs, backupAbs, rev.manifestJson);
        db.update(vaultPublishRevisions)
          .set({ status: "staged" })
          .where(eq(vaultPublishRevisions.id, rev.id))
          .run();
      } else {
        if (fs.existsSync(stageAbs)) {
          fs.rmSync(stageAbs, { recursive: true, force: true });
        }
        db.update(vaultPublishRevisions)
          .set({ status: "aborted" })
          .where(eq(vaultPublishRevisions.id, rev.id))
          .run();
        cleaned.push(rev.id);
        continue;
      }
    }

    if (verifyDirAgainstManifest(releaseAbs, rev.manifestJson)) {
      const commitRes = commitStagedRevision(rev.id);
      if (commitRes.ok) {
        notifyCommittedRevision(rev.id);
        resumed.push(rev.id);
      }
    } else {
      db.update(vaultPublishRevisions)
        .set({ status: "frozen" })
        .where(eq(vaultPublishRevisions.id, rev.id))
        .run();
      frozen.push(rev.id);
    }
  }

  const stagingRoot = path.join(vaultRoot, "_staging");
  if (fs.existsSync(stagingRoot)) {
    const activePreparing = new Set(
      db
        .select({ id: vaultPublishRevisions.id })
        .from(vaultPublishRevisions)
        .where(eq(vaultPublishRevisions.status, "preparing"))
        .all()
        .map((r) => r.id),
    );
    for (const entry of fs.readdirSync(stagingRoot, { withFileTypes: true })) {
      if (!activePreparing.has(entry.name)) {
        fs.rmSync(path.join(stagingRoot, entry.name), { recursive: true, force: true });
        cleaned.push(`orphan:${entry.name}`);
      }
    }
  }

  return { resumed, notified, cleaned, frozen };
}

export function readVerifiedPublishedNoteContent(note: VaultNoteRow): string {
  if (!note.releaseFilePath || !note.contentHash) {
    return note.content;
  }
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, note.releaseFilePath);
  assertNoSymlinkEscape(vaultRoot, fullPath);

  if (note.frozen) {
    throw new VaultIntegrityError(
      `文档版本已冻结，需从一致备份恢复：${note.path}`,
      note.path,
      note.publishedRevisionId ?? null,
    );
  }

  if (!fs.existsSync(fullPath)) {
    freezeRevisionForCorruptNote(note);
    throw new VaultIntegrityError(
      `已发布文件缺失，已冻结版本：${note.path}`,
      note.path,
      note.publishedRevisionId ?? null,
    );
  }

  const rawBytes = fs.readFileSync(fullPath);
  const actualHash = sha256Hex(rawBytes);
  if (actualHash !== note.contentHash) {
    freezeRevisionForCorruptNote(note);
    throw new VaultIntegrityError(
      `已发布文件校验和不一致，已冻结版本：${note.path}`,
      note.path,
      note.publishedRevisionId ?? null,
    );
  }

  return note.manualOverride ? note.content : rawBytes.toString("utf8");
}

function freezeRevisionForCorruptNote(note: VaultNoteRow): void {
  db.update(vaultNotes).set({ frozen: true }).where(eq(vaultNotes.path, note.path)).run();
  if (note.publishedRevisionId) {
    db.update(vaultPublishRevisions)
      .set({ status: "frozen" })
      .where(eq(vaultPublishRevisions.id, note.publishedRevisionId))
      .run();
    db.update(vaultNotes)
      .set({ frozen: true })
      .where(eq(vaultNotes.publishedRevisionId, note.publishedRevisionId))
      .run();
  }
}

export function restoreFrozenRevision(revisionId: string): {
  ok: boolean;
  error?: string;
  revisionId: string;
} {
  const rev = db
    .select()
    .from(vaultPublishRevisions)
    .where(eq(vaultPublishRevisions.id, revisionId))
    .get();
  if (!rev) {
    return { ok: false, error: `版本不存在：${revisionId}`, revisionId };
  }
  const vaultRoot = path.resolve(getVaultDir());
  const backupAbs = path.resolve(vaultRoot, "_backups", rev.projectId, rev.id);
  const releaseAbs = path.resolve(vaultRoot, rev.releaseDir);

  if (!verifyDirAgainstManifest(backupAbs, rev.manifestJson)) {
    return { ok: false, error: "备份校验失败，无法恢复冻结版本", revisionId };
  }

  const restoreTmp = `${releaseAbs}.restore-${crypto.randomUUID().slice(0, 8)}`;
  fs.mkdirSync(restoreTmp, { recursive: true });
  for (const entry of rev.manifestJson) {
    const src = path.resolve(backupAbs, entry.relFilePath);
    const dst = path.resolve(restoreTmp, entry.relFilePath);
    writeFileDurableSync(dst, fs.readFileSync(src), 0o444);
  }
  const manifestSrc = path.join(backupAbs, "manifest.json");
  if (fs.existsSync(manifestSrc)) {
    writeFileDurableSync(
      path.join(restoreTmp, "manifest.json"),
      fs.readFileSync(manifestSrc),
      0o444,
    );
  }

  if (fs.existsSync(releaseAbs)) {
    makeTreeWritable(releaseAbs);
    fs.rmSync(releaseAbs, { recursive: true, force: true });
  }
  fs.mkdirSync(path.dirname(releaseAbs), { recursive: true });
  fs.renameSync(restoreTmp, releaseAbs);
  fsyncDirSync(path.dirname(releaseAbs));

  if (!verifyDirAgainstManifest(releaseAbs, rev.manifestJson)) {
    return { ok: false, error: "恢复后复核失败", revisionId };
  }

  db.update(vaultNotes)
    .set({ frozen: false })
    .where(eq(vaultNotes.publishedRevisionId, revisionId))
    .run();
  db.update(vaultPublishRevisions)
    .set({ status: "notified" })
    .where(eq(vaultPublishRevisions.id, revisionId))
    .run();

  return { ok: true, revisionId };
}

function makeTreeWritable(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      makeTreeWritable(full);
    } else {
      try {
        fs.chmodSync(full, 0o644);
      } catch {}
    }
  }
}

export function getProjectCurrentRevisionId(projectId: string): string | null {
  const ptr = db
    .select()
    .from(projectPublishPointers)
    .where(eq(projectPublishPointers.projectId, projectId))
    .get();
  return ptr?.currentRevisionId ?? null;
}

export function getRevisionManifest(revisionId: string): VaultPublishRevisionRow | null {
  return (
    db.select().from(vaultPublishRevisions).where(eq(vaultPublishRevisions.id, revisionId)).get() ??
    null
  );
}

export function listStructuredFactsForProject(projectId: string): DeterministicFactItem[] {
  const rows = db
    .select()
    .from(structuredFacts)
    .where(eq(structuredFacts.projectId, projectId))
    .orderBy(asc(structuredFacts.createdAt))
    .all();

  return rows.map((r) => ({
    id: r.id,
    category: r.category,
    subject: r.subject,
    predicate: r.predicate,
    value: r.value,
    status: r.status,
    revisionId: r.revisionId,
    title: r.title,
    statement: r.statement,
    severity: r.severity,
    relatedPeople: r.relatedPeople,
    anchors: r.evidenceJson,
    sources: r.sourcesJson ?? [],
    validFrom: r.validFrom ?? null,
    validUntil: r.validUntil ?? null,
    supersedesFactId: r.supersedesFactId ?? null,
    supersededByFactId: r.supersededByFactId ?? null,
  }));
}

export function reviseBlock(note: VaultNoteRow, content: string, summary: string) {
  const id = crypto.randomUUID();
  const contentHash = sha256Hex(content);
  const now = Date.now();
  readVerifiedPublishedNoteContent(note);
  db.update(vaultNotes)
    .set({
      content,
      contentHash,
      version: note.version + 1,
      updatedAt: now,
      releaseFilePath: null,
      publishedRevisionId: null,
    })
    .where(eq(vaultNotes.path, note.path))
    .run();
  db.insert(vaultRevisions)
    .values({
      id,
      notePath: note.path,
      projectId: note.projectId,
      source: "user_edit",
      summary,
      contentHash,
      beforeExcerpt: note.content,
      afterExcerpt: content,
      excerptOnly: false,
      createdAt: now,
    })
    .run();
  if (note.projectId) indexProjectDerivedData(note.projectId);
  return id;
}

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
      const previous = snapshot.truthReconciliation.budgetStatus;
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

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  AnchoredEvidenceLocation,
  ArchiveExtractionOutput,
  ArchiveJobResultSummary,
  ChatNoteChange,
  ChatPersonAlertChange,
  DeterministicFactItem,
  EvidenceQuote,
  KnowledgeVault,
  PersonProjectLink,
  PublishManifestFile,
  VaultFolderCategory,
  VaultNoteModuleKey,
} from "@cangting/shared";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { verifyDraftsAgainstPolicy } from "../agent/cangting-skill.js";
import { db, getVaultDir, sqlite } from "../db/index.js";
import {
  type MaterialRow,
  type ProjectRow,
  type VaultNoteRow,
  type VaultPublishRevisionRow,
  agentRuns,
  archiveJobEvents,
  archiveJobs,
  chatMessages,
  knowledgeCards,
  peopleProfiles,
  personProjectMemberships,
  projectPublishPointers,
  projects,
  rawMaterials,
  sourceMaterials,
  structuredFacts,
  vaultNotes,
  vaultPublishRevisions,
  vaultRevisions,
} from "../db/schema.js";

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
    const mat = materialMap.get(ev.materialId);
    if (!mat) {
      errors.push(`引用材料不存在或跨项目越权：${ev.materialId}`);
      continue;
    }
    if (mat.projectId !== projectId) {
      errors.push(`禁止跨项目引用材料：${ev.materialId}`);
      continue;
    }
    const needle = ev.quote.trim();
    if (!needle) {
      errors.push(`引用原句不能为空：${ev.materialId}`);
      continue;
    }
    const idx = mat.content.indexOf(needle);
    if (idx === -1) {
      errors.push(`原句逐字匹配失败：「${needle}」未出现在 ${ev.materialId}`);
      continue;
    }
    if (ev.timestamp?.trim() && !mat.content.includes(ev.timestamp.trim())) {
      errors.push(`时间戳「${ev.timestamp}」未出现在原件 ${ev.materialId}`);
      continue;
    }
    anchors.push({
      materialId: mat.id,
      materialTitle: ev.materialTitle || mat.title,
      quote: needle,
      speaker: ev.speaker,
      timestamp: ev.timestamp,
      matched: true,
      startOffset: idx,
      endOffset: idx + needle.length,
      lineStart: lineNumberAtOffset(mat.content, idx),
    });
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
}

interface CandidateFileEntry {
  meta: PublishManifestFile;
  content: string;
  tags: string[];
  wikilinks: string[];
}

export interface PublishCandidatePayload {
  projectId: string;
  taskId: string;
  materialId: string;
  parentRevisionId: string | null;
  projectSummary: string;
  projectStage: string;
  modelName: string;
  facts: ValidatedFactChange[];
  people: ValidatedPersonChange[];
  files: CandidateFileEntry[];
  assistantSummary: string;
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

function renderMinimalBackgroundMarkdown(params: {
  project: ProjectRow;
  summary: string;
  stage: string;
  facts: ValidatedFactChange[];
  people: ValidatedPersonChange[];
}): string {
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

  return `---
title: ${params.project.code ? `${params.project.code} ` : ""}项目背景与能力边界
project_id: ${params.project.id}
project_code: ${params.project.code}
stage: ${JSON.stringify(params.stage)}
tags: ${JSON.stringify(["项目背景", "能力边界", ...(params.project.code ? [params.project.code] : [])])}
---

# ${params.project.name}${codeLabel}— 项目背景与能力边界

> 业主单位：${params.project.ownerOrg || "待补充"} · 渠道代理：${params.project.channelOrg ?? "待补充"} · 涉及人员：${peopleLinks}

## 最新真相摘要
${params.summary}

- **当前阶段**：${params.stage || "待确认"}

## 已核实事实要点
${factLines || "- 暂无已核实事实"}
`;
}

function renderMinimalFactsMarkdown(params: {
  project: ProjectRow;
  facts: ValidatedFactChange[];
  materials: MaterialRow[];
}): string {
  const codeLabel = params.project.code ? `（${params.project.code}）` : "";
  const factBlocks = params.facts
    .map((f) => {
      const anchorLines = f.anchors
        .map((a) => {
          const ref = `[锚点: ${a.materialId}#L${a.lineStart ?? 1}]`;
          return `  - ${ref} ${a.speaker ? a.speaker : ""}${a.timestamp ? ` (${a.timestamp})` : ""}：「${a.quote}」`;
        })
        .join("\n");
      const peopleLine =
        f.relatedPeople.length > 0
          ? `\n- 关联人物：${f.relatedPeople.map((p) => `[[${p}]]`).join(" ")}`
          : "";
      return `### ${f.title}\n- ${f.statement}${peopleLine}\n${anchorLines}`;
    })
    .join("\n\n");

  const materialLines = params.materials
    .map(
      (m) =>
        `- \`${m.id}\` **${m.title}**（${m.type}｜${m.sourceAuthor}｜${m.recordedAt}｜${m.content.length}字）`,
    )
    .join("\n");

  return `---
title: ${params.project.code ? `${params.project.code} ` : ""}对话历史与事实索引
project_id: ${params.project.id}
project_code: ${params.project.code}
tags: ${JSON.stringify(["对话历史", "事实索引", "溯源", ...(params.project.code ? [params.project.code] : [])])}
---

# ${params.project.name}${codeLabel}— 对话历史与事实索引

## 确定性关键事实（↔ 精确锚定原始对话）
${factBlocks || "- 暂无事实记录"}

## 已同步原始材料目录
${materialLines || "- 暂无原始材料"}
`;
}

function renderMinimalPersonMarkdown(params: {
  person: ValidatedPersonChange;
  linkedProjects: PersonProjectLink[];
}): string {
  const { person, linkedProjects } = params;
  const quoteLines = person.anchors
    .map(
      (a) =>
        `- [${a.materialId}#L${a.lineStart ?? 1}]${a.timestamp ? ` ${a.timestamp}` : ""}：「${a.quote}」`,
    )
    .join("\n");

  return `---
name: ${JSON.stringify(person.name)}
slug: ${person.slug}
org: ${JSON.stringify(person.org)}
role: ${person.roleType}
unread: true
redline_alert: ${person.redlines.length > 0}
projects: ${JSON.stringify(linkedProjects.map((p) => p.projectCode || p.projectId))}
tags: ${JSON.stringify(["人物档案", person.roleType, ...linkedProjects.map((p) => p.projectCode || p.projectId)])}
---

# ${person.name}

- **所属单位**：${person.org || "待补充"}
- **角色类型**：\`${person.roleType}\`
- **常用称呼**：${person.aliases.join("、") || person.name}
- **状态标记**：🔵 有新信息待查阅${person.redlines.length > 0 ? " · 🔴 存在红线告警" : ""}
- **最新动态摘要**：${person.unreadSummary}

## 立场判断
${person.stance || "待补充"}

## 核心关切
${person.coreConcerns.length > 0 ? person.coreConcerns.map((c) => `- ${c}`).join("\n") : "- 暂无"}

## 关联项目
${linkedProjects
  .map((lp) => `- [[${lp.projectCode || lp.projectName}]] ${lp.projectName} — ${lp.relationLabel}`)
  .join("\n")}

## 近期原话出处
${quoteLines || "- 暂无原话引用"}
`;
}

export function validateAndBuildPublishCandidate(params: {
  project: ProjectRow;
  taskId: string;
  materialId: string;
  modelName: string;
  extraction: ArchiveExtractionOutput;
  baseRevisionId: string | null;
}):
  | { ok: true; candidate: PublishCandidatePayload }
  | { ok: false; status: "waiting" | "conflict" | "rejected"; errors: string[] } {
  const { project, taskId, materialId, modelName, extraction, baseRevisionId } = params;

  if (extraction.confidence === "low") {
    return {
      ok: false,
      status: "waiting",
      errors: [extraction.reason || "提取置信度偏低，已挂起等待确认"],
    };
  }

  if (extraction.facts.length === 0) {
    return {
      ok: false,
      status: "waiting",
      errors: ["未提取到带逐字证据的确定性事实，已挂起等待确认"],
    };
  }

  const materials = db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, project.id))
    .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
    .all();
  const materialMap = new Map(materials.map((m) => [m.id, m]));

  if (!materialMap.has(materialId)) {
    return {
      ok: false,
      status: "rejected",
      errors: [`原件不存在或不属于当前项目：${materialId}`],
    };
  }

  const rawRow = db
    .select()
    .from(rawMaterials)
    .where(and(eq(rawMaterials.materialId, materialId), eq(rawMaterials.projectId, project.id)))
    .get();
  if (rawRow) {
    const rawDiskPath = path.resolve(getVaultDir(), rawRow.rawPath);
    if (!fs.existsSync(rawDiskPath)) {
      return {
        ok: false,
        status: "rejected",
        errors: [`原件物理文件缺失，阻断发布：${rawRow.rawPath}`],
      };
    }
  }

  const errors: string[] = [];
  const validatedFacts: ValidatedFactChange[] = [];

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
  }));

  for (const rawFact of extraction.facts) {
    const evCheck = extractStrictAnchoredEvidence(rawFact.evidence, materialMap, project.id);
    if (!evCheck.ok) {
      errors.push(...evCheck.errors);
      continue;
    }
    const factKey = `${project.id}:${rawFact.subject}:${rawFact.predicate}:${rawFact.value}`;
    const factId = `fact-${sha256Hex(factKey).slice(0, 10)}`;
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
    });
  }

  const validatedPeople: ValidatedPersonChange[] = [];
  const existingPeopleAll = db.select().from(peopleProfiles).all();

  for (const rawPerson of extraction.people) {
    const evCheck = extractStrictAnchoredEvidence(rawPerson.evidence, materialMap, project.id);
    if (!evCheck.ok) {
      errors.push(...evCheck.errors);
      continue;
    }
    const existingForProject = existingPeopleAll.find(
      (p) =>
        p.linkedProjects.some((lp) => lp.projectId === project.id) &&
        (p.name === rawPerson.name || p.aliases.includes(rawPerson.name)),
    );
    const baseSlug =
      existingForProject?.slug ??
      `${resolveSlugForPerson(rawPerson.name)}-${sha256Hex(`${project.id}:${rawPerson.name}`).slice(0, 6)}`;
    const personId = existingForProject?.id ?? `person-${baseSlug}`;
    const notePath = existingForProject?.notePath ?? `people/${baseSlug}.md`;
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
    };
  }

  const mergedFactsMap = new Map<string, ValidatedFactChange>();
  for (const f of existingFactList) mergedFactsMap.set(f.id, f);
  for (const f of validatedFacts) mergedFactsMap.set(f.id, f);
  const mergedFacts = [...mergedFactsMap.values()];

  const folder = projectStorageFolder(project);
  const bgPath = assertSafeVaultRelativePath(`${folder}/01-项目背景与能力边界.md`);
  const factsPath = assertSafeVaultRelativePath(`${folder}/04-对话历史与事实索引.md`);

  const projectSummary =
    extraction.projectSummary?.trim() || validatedFacts.map((f) => f.statement).join("；");
  const projectStage = extraction.projectStage?.trim() || project.currentStage || "现场信息核实中";

  const candidateFiles: CandidateFileEntry[] = [];

  const pushCandidateFile = (spec: {
    logicalPath: string;
    category: VaultFolderCategory;
    moduleKey: VaultNoteModuleKey;
    title: string;
    projectId: string | null;
    personId: string | null;
    content: string;
    tags: string[];
  }) => {
    const safeLogical = assertSafeVaultRelativePath(spec.logicalPath);
    if (safeLogical.startsWith("_rules/") || safeLogical.includes("/raw/")) {
      errors.push(`禁止发布流程改写只读规则或原件路径：${safeLogical}`);
      return;
    }
    const existingNote = db.select().from(vaultNotes).where(eq(vaultNotes.path, safeLogical)).get();
    if (existingNote?.manualOverride) {
      errors.push(`目标笔记存在人工保护，禁止静默覆盖：${safeLogical}`);
      return;
    }
    const contentBuf = Buffer.from(spec.content, "utf8");
    const contentHash = sha256Hex(contentBuf);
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
      tags: spec.tags,
      wikilinks: extractWikilinksLocal(spec.content),
    });
  };

  pushCandidateFile({
    logicalPath: bgPath,
    category: "projects",
    moduleKey: "background",
    title: "01-项目背景与能力边界",
    projectId: project.id,
    personId: null,
    content: renderMinimalBackgroundMarkdown({
      project,
      summary: projectSummary,
      stage: projectStage,
      facts: mergedFacts,
      people: validatedPeople,
    }),
    tags: ["项目背景", "能力边界", ...(project.code ? [project.code] : [])],
  });

  pushCandidateFile({
    logicalPath: factsPath,
    category: "projects",
    moduleKey: "facts",
    title: "04-对话历史与事实索引",
    projectId: project.id,
    personId: null,
    content: renderMinimalFactsMarkdown({
      project,
      facts: mergedFacts,
      materials,
    }),
    tags: ["对话历史", "事实索引", "溯源", ...(project.code ? [project.code] : [])],
  });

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
    pushCandidateFile({
      logicalPath: person.notePath,
      category: "people",
      moduleKey: "person",
      title: person.name,
      projectId: project.id,
      personId: person.id,
      content: renderMinimalPersonMarkdown({ person, linkedProjects }),
      tags: ["人物档案", person.roleType, ...(project.code ? [project.code] : [])],
    });
  }

  if (errors.length > 0) {
    return {
      ok: false,
      status: "rejected",
      errors,
    };
  }

  const validTargets = new Set<string>([
    project.code,
    project.name,
    project.id,
    ...validatedPeople.map((p) => p.name),
    ...existingPeopleAll.map((p) => p.name),
  ]);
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
    };
  }

  const factSummaryLine = validatedFacts.map((f) => `- **${f.title}**：${f.statement}`).join("\n");
  const peopleSummaryLine = validatedPeople
    .map((p) => `- 🔵 [[${p.name}]]：${p.unreadSummary}`)
    .join("\n");

  const assistantSummary = [
    `已完成项目「${project.name}${project.code ? ` ${project.code}` : ""}」的后台核实与发布：`,
    "",
    "**新增已核实事实**",
    factSummaryLine,
    validatedPeople.length > 0 ? `\n**人物动态更新**\n${peopleSummaryLine}` : "",
    "",
    "点击下方快捷标签可直达项目背景、事实索引原文定位或人物档案。",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    ok: true,
    candidate: {
      projectId: project.id,
      taskId,
      materialId,
      parentRevisionId: baseRevisionId,
      projectSummary,
      projectStage,
      modelName,
      facts: validatedFacts,
      people: validatedPeople,
      files: candidateFiles,
      assistantSummary,
    },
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
      if (existingNote?.manualOverride) {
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

    for (const fact of candidate.facts) {
      const existingFact = db
        .select()
        .from(structuredFacts)
        .where(eq(structuredFacts.id, fact.id))
        .get();
      if (!existingFact) {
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
            relatedPeople: fact.relatedPeople,
            evidenceJson: fact.anchors,
          })
          .where(eq(structuredFacts.id, fact.id))
          .run();
      }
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
      actionRoadmap: { actions: [] },
      isolatedDrafts: { drafts: [] },
    };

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

    const jobRow = db.select().from(archiveJobs).where(eq(archiveJobs.id, candidate.taskId)).get();
    let assistantMessageId = jobRow?.assistantMessageId ?? null;
    if (!assistantMessageId) {
      assistantMessageId = `msg-a-${crypto.randomUUID().slice(0, 8)}`;
      db.insert(chatMessages)
        .values({
          id: assistantMessageId,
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

    const resultSummary: ArchiveJobResultSummary = {
      materialId: candidate.materialId,
      revisionId,
      factIds: candidate.facts.map((f) => f.id),
      personIds: candidate.people.map((p) => p.id),
      updatedNotes,
      affectedPeople,
      assistantMessageId,
      summaryText: candidate.assistantSummary,
    };

    const succeededPayload = {
      taskId: candidate.taskId,
      status: "succeeded",
      materialId: candidate.materialId,
      revisionId,
      factIds: resultSummary.factIds,
      personIds: resultSummary.personIds,
      updatedNotes,
      affectedPeople,
      assistantMessageId,
    };
    appendJobEventTx(candidate.taskId, "succeeded", succeededPayload, now);

    db.update(archiveJobs)
      .set({
        status: "succeeded",
        stageDetail: `已发布版本 ${revisionId}`,
        publishedRevisionId: revisionId,
        assistantMessageId,
        resultSummary,
        errorMessage: null,
        leaseOwner: null,
        leaseExpiresAt: null,
        updatedAt: now,
        completedAt: now,
      })
      .where(eq(archiveJobs.id, candidate.taskId))
      .run();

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

  return {
    ok: true,
    revisionId,
    summary: txResult.summary,
  };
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
    const succeededEv = db
      .select()
      .from(archiveJobEvents)
      .where(
        and(eq(archiveJobEvents.taskId, rev.taskId), eq(archiveJobEvents.eventType, "succeeded")),
      )
      .get();
    if (succeededEv) {
      emitPublishedEvent({
        taskId: succeededEv.taskId,
        seq: succeededEv.seq,
        eventType: succeededEv.eventType,
        payload: succeededEv.payload,
        createdAt: succeededEv.createdAt,
      });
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

  return rawBytes.toString("utf8");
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
  }));
}

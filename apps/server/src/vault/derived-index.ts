import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  HarnessEvidenceItem,
  MaterialCoordinateMap,
  MaterialSegmentItem,
  VaultSearchHit,
} from "@cangting/shared";
import type Database from "better-sqlite3";
import { and, asc, eq, inArray } from "drizzle-orm";

import { type BoundTurnScope, getHarnessFeatureFlag } from "../agent/harness-flags.js";
import { db, getVaultDir, sqlite } from "../db/index.js";
import {
  materialSegments,
  peopleProfiles,
  projects,
  rawMaterials,
  sourceMaterials,
  structuredFacts,
  vaultNotes,
} from "../db/schema.js";
import { CANGTING_HANDBOOK } from "./cangting-policy.js";
import { extractMaterialSegments, mapNormalizedSpanToRaw } from "./file-parser.js";
import { getProjectCurrentRevisionId } from "./publish/queries.js";
import { assertNoSymlinkEscape, isReservedInternalVaultPath, sha256Hex } from "./storage/files.js";

export interface Fts5CapabilityReport {
  fts5Available: boolean;
  trigramAvailable: boolean;
  minTrigramChars: number;
  threeCharSampleMatched: boolean;
  twoCharSampleMatched: boolean;
  shortTermStrategy: string;
}

export interface ScopedSearchResult {
  hits: VaultSearchHit[];
  lookupTrace: string[];
  matchedAliases: Array<{ entityKind: string; entityId: string; alias: string }>;
  matchedFactIds: string[];
  matchedMaterialHashes: string[];
}

export interface RebuildDerivedIndexReport {
  ok: boolean;
  switched: boolean;
  generation: number;
  noteCount: number;
  materialCount: number;
  factCount: number;
  personCount: number;
  aliasCount: number;
  shortTermCount: number;
  backlinkCount: number;
  orphanWikilinks: Array<{ sourcePath: string; targetKey: string }>;
  brokenCitations: Array<{ factId: string; materialId: string; projectId: string }>;
  crossProjectLeaks: Array<{ factId: string; factProjectId: string; materialProjectId: string }>;
  sampleChecksPassed: number;
  sampleChecksTotal: number;
  digest: string;
  error?: string;
}

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, "");
}

function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === "\n") line += 1;
  }
  return line;
}

function buildSnippet(content: string, matchLineIndex: number): string {
  const lines = content.split("\n");
  const start = Math.max(0, matchLineIndex - 1);
  const end = Math.min(lines.length, matchLineIndex + 2);
  return lines.slice(start, end).join("\n").trim().slice(0, 320);
}

function extractWikilinks(markdown: string): string[] {
  const links = new Set<string>();
  const regex = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
  for (const match of markdown.matchAll(regex)) {
    const target = match[1]?.trim();
    if (target) links.add(target);
  }
  return [...links];
}

function extractShortTermsFromText(text: string): string[] {
  const terms = new Set<string>();
  const codeRegex = /\b[A-Za-z]{2,8}-\d{2,6}\b/g;
  for (const m of text.matchAll(codeRegex)) {
    const val = normalizeToken(m[0]);
    if (val) terms.add(val);
  }
  const numUnitRegex = /\d+(?:\.\d+)?\s*(?:米|万元|万|m|cm|mm|度|天|小时|号墩)/gi;
  for (const m of text.matchAll(numUnitRegex)) {
    const compact = normalizeToken(m[0]);
    if (compact) terms.add(compact);
    const numOnly = m[0].match(/\d+(?:\.\d+)?/)?.[0];
    if (numOnly) terms.add(numOnly);
  }
  const zhChunks = text.match(/[\u4e00-\u9fa5]{2,}/g) ?? [];
  for (const chunk of zhChunks) {
    if (chunk.length <= 2) {
      terms.add(chunk);
    } else {
      const maxLen = Math.min(chunk.length, 80);
      for (let i = 0; i < maxLen - 1; i++) {
        terms.add(chunk.slice(i, i + 2));
      }
      if (chunk.length <= 4) {
        terms.add(chunk);
      }
    }
  }
  const enWords = text.match(/[A-Za-z][A-Za-z0-9_-]{1,20}/g) ?? [];
  for (const w of enWords) {
    terms.add(w.toLowerCase());
  }
  for (const g of CANGTING_HANDBOOK.glossary) {
    const variants = [g.term, ...g.asrVariants];
    if (variants.some((v) => v && text.includes(v))) {
      for (const v of variants) {
        if (v) terms.add(normalizeToken(v));
      }
    }
  }
  return [...terms].slice(0, 600);
}

function expandGlossaryAndTokens(rawQuery: string): string[] {
  const cleaned = rawQuery.replace(/\[\[|\]\]/g, " ").trim();
  if (!cleaned) return [];
  const rawTokens = cleaned
    .split(/[\s,，、；;]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  const expanded = new Set<string>(rawTokens);
  for (const token of rawTokens) {
    for (const g of CANGTING_HANDBOOK.glossary) {
      const variants = [g.term, ...g.asrVariants];
      if (variants.some((v) => v.includes(token) || token.includes(v))) {
        for (const v of variants) {
          if (v) expanded.add(v);
        }
      }
    }
  }
  return [...expanded];
}

function toFtsPhrase(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

export function evaluateFts5TrigramCapabilities(
  targetSqlite: Database.Database = sqlite,
): Fts5CapabilityReport {
  const tmpName = `fts_probe_${crypto.randomBytes(4).toString("hex")}`;
  try {
    targetSqlite.exec(
      `CREATE VIRTUAL TABLE temp.${tmpName} USING fts5(title, body, tokenize='trigram')`,
    );
    targetSqlite
      .prepare(`INSERT INTO temp.${tmpName} VALUES (?, ?)`)
      .run("青岚泵站", "进水口实测水深12米，现场负责人陈工确认。");
    const threeHit = targetSqlite
      .prepare(`SELECT count(*) AS c FROM temp.${tmpName} WHERE ${tmpName} MATCH ?`)
      .get(toFtsPhrase("进水口")) as { c: number };
    const twoHit = targetSqlite
      .prepare(`SELECT count(*) AS c FROM temp.${tmpName} WHERE ${tmpName} MATCH ?`)
      .get(toFtsPhrase("陈工")) as { c: number };
    targetSqlite.exec(`DROP TABLE temp.${tmpName}`);
    return {
      fts5Available: true,
      trigramAvailable: true,
      minTrigramChars: 3,
      threeCharSampleMatched: threeHit.c > 0,
      twoCharSampleMatched: twoHit.c > 0,
      shortTermStrategy: "scoped_short_term_and_alias_index",
    };
  } catch {
    try {
      targetSqlite.exec(`DROP TABLE IF EXISTS temp.${tmpName}`);
    } catch {}
    return {
      fts5Available: false,
      trigramAvailable: false,
      minTrigramChars: 3,
      threeCharSampleMatched: false,
      twoCharSampleMatched: false,
      shortTermStrategy: "scoped_short_term_and_alias_index",
    };
  }
}

function readNoteContentForIndex(
  vaultDir: string,
  note: {
    path: string;
    content: string;
    contentHash: string | null;
    releaseFilePath: string | null;
    frozen: number | boolean;
  },
): string | null {
  if (note.frozen) return null;
  if (!note.releaseFilePath || !note.contentHash) {
    return note.content;
  }
  const vaultRoot = path.resolve(vaultDir);
  const fullPath = path.resolve(vaultRoot, note.releaseFilePath);
  try {
    assertNoSymlinkEscape(vaultRoot, fullPath);
    if (!fs.existsSync(fullPath)) return null;
    const rawBytes = fs.readFileSync(fullPath);
    if (sha256Hex(rawBytes) !== note.contentHash) return null;
    return rawBytes.toString("utf8");
  } catch {
    return null;
  }
}

interface IndexTargetTables {
  aliases: string;
  shortTerms: string;
  backlinks: string;
  fts: string;
}

const LIVE_TABLES: IndexTargetTables = {
  aliases: "vault_entity_aliases",
  shortTerms: "vault_short_terms",
  backlinks: "vault_backlinks",
  fts: "vault_search_fts",
};

function populateProjectIndexOn(
  targetSqlite: Database.Database,
  vaultDir: string,
  tables: IndexTargetTables,
  projectId: string,
  sourceRevisionId?: string | null,
): {
  noteCount: number;
  materialCount: number;
  factCount: number;
  personCount: number;
  aliasCount: number;
  shortTermCount: number;
  backlinkCount: number;
  orphanWikilinks: Array<{ sourcePath: string; targetKey: string }>;
  brokenCitations: Array<{ factId: string; materialId: string; projectId: string }>;
  crossProjectLeaks: Array<{ factId: string; factProjectId: string; materialProjectId: string }>;
  hashParts: string[];
  sampleQueries: Array<{ term: string; expectedTargetId: string; kind: string }>;
} {
  const now = Date.now();
  const project = targetSqlite.prepare("SELECT * FROM projects WHERE id = ?").get(projectId) as
    | { id: string; code: string; name: string; owner_org: string; channel_org: string | null }
    | undefined;
  if (!project) {
    return {
      noteCount: 0,
      materialCount: 0,
      factCount: 0,
      personCount: 0,
      aliasCount: 0,
      shortTermCount: 0,
      backlinkCount: 0,
      orphanWikilinks: [],
      brokenCitations: [],
      crossProjectLeaks: [],
      hashParts: [],
      sampleQueries: [],
    };
  }

  const insertAlias = targetSqlite.prepare(
    `INSERT OR REPLACE INTO ${tables.aliases} (id, project_id, entity_kind, entity_id, alias, normalized_alias, source_revision_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertShort = targetSqlite.prepare(
    `INSERT INTO ${tables.shortTerms} (project_id, term, target_kind, target_id, title, line_start, snippet, weight, source_revision_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertBacklink = targetSqlite.prepare(
    `INSERT INTO ${tables.backlinks} (project_id, source_path, target_key, resolved_target_id, is_orphan, source_revision_id) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const insertFts = targetSqlite.prepare(
    `INSERT INTO ${tables.fts} (doc_id, project_id, target_kind, target_id, source_revision_id, title, body) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );

  let aliasCount = 0;
  let shortTermCount = 0;
  let backlinkCount = 0;
  const hashParts: string[] = [];
  const sampleQueries: Array<{ term: string; expectedTargetId: string; kind: string }> = [];
  const orphanWikilinks: Array<{ sourcePath: string; targetKey: string }> = [];
  const brokenCitations: Array<{ factId: string; materialId: string; projectId: string }> = [];
  const crossProjectLeaks: Array<{
    factId: string;
    factProjectId: string;
    materialProjectId: string;
  }> = [];

  const registerAlias = (
    entityKind: "project" | "person" | "term",
    entityId: string,
    alias: string,
  ) => {
    const trimmed = alias.trim();
    if (!trimmed) return;
    const norm = normalizeToken(trimmed);
    const id = `al-${sha256Hex(`${projectId}:${entityKind}:${entityId}:${norm}`).slice(0, 14)}`;
    insertAlias.run(
      id,
      projectId,
      entityKind,
      entityId,
      trimmed,
      norm,
      sourceRevisionId ?? null,
      now,
    );
    aliasCount += 1;
  };

  registerAlias("project", project.id, project.id);
  registerAlias("project", project.id, project.code);
  registerAlias("project", project.id, project.name);
  if (project.owner_org) registerAlias("project", project.id, project.owner_org);

  const memberRows = targetSqlite
    .prepare(
      `SELECT p.id, p.slug, p.name, p.aliases, p.org, p.stance, p.core_concerns, p.redlines, p.note_path
       FROM person_project_memberships m
       JOIN people_profiles p ON p.id = m.person_id
       WHERE m.project_id = ?`,
    )
    .all(projectId) as Array<{
    id: string;
    slug: string;
    name: string;
    aliases: string;
    org: string;
    stance: string;
    core_concerns: string;
    redlines: string;
    note_path: string;
  }>;

  const peopleById = new Map<string, (typeof memberRows)[number]>();
  for (const row of memberRows) {
    peopleById.set(row.id, row);
  }
  const allPeople = targetSqlite.prepare("SELECT * FROM people_profiles").all() as Array<{
    id: string;
    slug: string;
    name: string;
    aliases: string;
    org: string;
    stance: string;
    core_concerns: string;
    redlines: string;
    note_path: string;
    linked_projects: string;
  }>;
  for (const p of allPeople) {
    if (peopleById.has(p.id)) continue;
    try {
      const links = JSON.parse(p.linked_projects) as Array<{
        projectId: string;
        projectCode: string;
      }>;
      if (links.some((lp) => lp.projectId === projectId || lp.projectCode === project.code)) {
        peopleById.set(p.id, p);
      }
    } catch {}
  }

  const validTargets = new Map<string, string>();
  validTargets.set(project.id, project.id);
  if (project.code) validTargets.set(project.code, project.id);
  validTargets.set(project.name, project.id);

  const projectPeople = [...peopleById.values()];
  for (const person of projectPeople) {
    let aliases: string[] = [];
    let concerns: string[] = [];
    let redlines: string[] = [];
    try {
      aliases = JSON.parse(person.aliases) as string[];
    } catch {}
    try {
      concerns = JSON.parse(person.core_concerns) as string[];
    } catch {}
    try {
      redlines = JSON.parse(person.redlines) as string[];
    } catch {}

    validTargets.set(person.name, person.id);
    validTargets.set(person.slug, person.id);
    registerAlias("person", person.id, person.name);
    for (const a of aliases) {
      registerAlias("person", person.id, a);
      validTargets.set(a, person.id);
    }

    const body = `${person.name} ${aliases.join(" ")} ${person.org} ${person.stance} ${concerns.join(" ")} ${redlines.join(" ")}`;
    insertFts.run(
      `person:${projectId}:${person.id}`,
      projectId,
      "person",
      person.id,
      sourceRevisionId ?? null,
      `${person.name}（${person.org}）`,
      body,
    );
    const snippet = `${person.stance}｜关注点：${concerns.slice(0, 2).join("；")}`.slice(0, 260);
    for (const term of extractShortTermsFromText(body)) {
      insertShort.run(
        projectId,
        term,
        "person",
        person.id,
        `${person.name}（${person.org}）`,
        1,
        snippet,
        term === normalizeToken(person.name) ? 10 : 4,
        sourceRevisionId ?? null,
      );
      shortTermCount += 1;
    }
    if (sampleQueries.length < 3) {
      sampleQueries.push({ term: person.name, expectedTargetId: person.id, kind: "person" });
    }
    hashParts.push(`person:${person.id}:${sha256Hex(body).slice(0, 12)}`);
  }

  const materials = targetSqlite
    .prepare("SELECT * FROM source_materials WHERE project_id = ?")
    .all(projectId) as Array<{
    id: string;
    project_id: string;
    title: string;
    content: string;
  }>;
  const allMaterialsLookup = targetSqlite
    .prepare("SELECT id, project_id FROM source_materials")
    .all() as Array<{ id: string; project_id: string }>;
  const matProjectMap = new Map(allMaterialsLookup.map((m) => [m.id, m.project_id]));

  for (const mat of materials) {
    insertFts.run(
      `material:${projectId}:${mat.id}`,
      projectId,
      "material",
      mat.id,
      sourceRevisionId ?? null,
      mat.title,
      mat.content,
    );
    const lines = mat.content.split("\n");
    for (const term of extractShortTermsFromText(`${mat.title}\n${mat.content}`)) {
      const firstPos = mat.content.toLowerCase().indexOf(term);
      const lineIdx = firstPos >= 0 ? lineNumberAtOffset(mat.content, firstPos) - 1 : 0;
      const snippet = lines
        .slice(Math.max(0, lineIdx - 1), lineIdx + 2)
        .join("\n")
        .slice(0, 260);
      insertShort.run(
        projectId,
        term,
        "material",
        mat.id,
        mat.title,
        Math.max(1, lineIdx + 1),
        snippet,
        mat.title.toLowerCase().includes(term) ? 6 : 3,
        sourceRevisionId ?? null,
      );
      shortTermCount += 1;
    }
    hashParts.push(`mat:${mat.id}:${sha256Hex(mat.content).slice(0, 12)}`);
  }

  const facts = targetSqlite
    .prepare("SELECT * FROM structured_facts WHERE project_id = ?")
    .all(projectId) as Array<{
    id: string;
    project_id: string;
    revision_id: string;
    subject: string;
    predicate: string;
    value: string;
    title: string;
    statement: string;
    evidence_json: string;
    superseded_by_fact_id: string | null;
  }>;

  for (const fact of facts) {
    const body = `${fact.subject} ${fact.predicate} ${fact.value} ${fact.title} ${fact.statement}`;
    insertFts.run(
      `fact:${projectId}:${fact.id}`,
      projectId,
      "fact",
      fact.id,
      fact.revision_id,
      fact.title,
      body,
    );
    for (const term of extractShortTermsFromText(body)) {
      insertShort.run(
        projectId,
        term,
        "fact",
        fact.id,
        fact.title,
        1,
        fact.statement.slice(0, 260),
        fact.title.toLowerCase().includes(term) ? 7 : 3,
        fact.revision_id,
      );
      shortTermCount += 1;
    }
    try {
      const anchors = JSON.parse(fact.evidence_json) as Array<{ materialId: string }>;
      for (const anchor of anchors) {
        const ownerProj = matProjectMap.get(anchor.materialId);
        if (!ownerProj) {
          brokenCitations.push({
            factId: fact.id,
            materialId: anchor.materialId,
            projectId,
          });
        } else if (ownerProj !== projectId) {
          crossProjectLeaks.push({
            factId: fact.id,
            factProjectId: projectId,
            materialProjectId: ownerProj,
          });
        }
      }
    } catch {}
    hashParts.push(`fact:${fact.id}:${sha256Hex(body).slice(0, 12)}`);
  }

  const noteRows = targetSqlite.prepare("SELECT * FROM vault_notes").all() as Array<{
    path: string;
    project_id: string | null;
    person_id: string | null;
    category: string;
    title: string;
    content: string;
    content_hash: string | null;
    published_revision_id: string | null;
    release_file_path: string | null;
    frozen: number;
  }>;

  let noteCount = 0;
  for (const note of noteRows) {
    if (isReservedInternalVaultPath(note.path)) continue;
    if (note.category === "projects" && note.project_id !== projectId) continue;
    if (note.category === "people" && (!note.person_id || !peopleById.has(note.person_id)))
      continue;
    if (note.category === "rules" && note.project_id !== null && note.project_id !== projectId) {
      continue;
    }

    const verifiedContent = readNoteContentForIndex(vaultDir, {
      path: note.path,
      content: note.content,
      contentHash: note.content_hash,
      releaseFilePath: note.release_file_path,
      frozen: note.frozen,
    });
    if (verifiedContent === null) continue;
    noteCount += 1;

    insertFts.run(
      `note:${projectId}:${note.path}`,
      projectId,
      "note",
      note.path,
      note.published_revision_id ?? sourceRevisionId ?? null,
      note.title,
      verifiedContent,
    );

    const lines = verifiedContent.split("\n");
    for (const term of extractShortTermsFromText(`${note.title}\n${verifiedContent}`)) {
      const pos = verifiedContent.toLowerCase().indexOf(term);
      const lineIdx = pos >= 0 ? lineNumberAtOffset(verifiedContent, pos) - 1 : 0;
      const snippet = lines
        .slice(Math.max(0, lineIdx - 1), lineIdx + 2)
        .join("\n")
        .slice(0, 260);
      insertShort.run(
        projectId,
        term,
        "note",
        note.path,
        note.title,
        Math.max(1, lineIdx + 1),
        snippet,
        note.title.toLowerCase().includes(term) ? 6 : 3,
        note.published_revision_id ?? sourceRevisionId ?? null,
      );
      shortTermCount += 1;
    }

    if (sampleQueries.length < 5 && note.title.length >= 2) {
      const probe = note.title.replace(/^0[1-4]-/, "").slice(0, 3);
      if (probe.length >= 2) {
        sampleQueries.push({ term: probe, expectedTargetId: note.path, kind: "note" });
      }
    }

    const links = extractWikilinks(verifiedContent);
    for (const targetKey of links) {
      const resolvedId = validTargets.get(targetKey) ?? null;
      const isOrphan = resolvedId === null ? 1 : 0;
      insertBacklink.run(
        projectId,
        note.path,
        targetKey,
        resolvedId,
        isOrphan,
        note.published_revision_id ?? sourceRevisionId ?? null,
      );
      backlinkCount += 1;
      if (isOrphan === 1) {
        orphanWikilinks.push({ sourcePath: note.path, targetKey });
      }
    }

    hashParts.push(`note:${note.path}:${sha256Hex(verifiedContent).slice(0, 12)}`);
  }

  return {
    noteCount,
    materialCount: materials.length,
    factCount: facts.length,
    personCount: projectPeople.length,
    aliasCount,
    shortTermCount,
    backlinkCount,
    orphanWikilinks,
    brokenCitations,
    crossProjectLeaks,
    hashParts,
    sampleQueries,
  };
}

export function indexProjectDerivedData(
  projectId: string,
  sourceRevisionId?: string | null,
  targetSqlite: Database.Database = sqlite,
  vaultDir: string = getVaultDir(),
): void {
  targetSqlite.transaction(() => {
    targetSqlite.prepare("DELETE FROM vault_entity_aliases WHERE project_id = ?").run(projectId);
    targetSqlite.prepare("DELETE FROM vault_short_terms WHERE project_id = ?").run(projectId);
    targetSqlite.prepare("DELETE FROM vault_backlinks WHERE project_id = ?").run(projectId);
    targetSqlite.prepare("DELETE FROM vault_search_fts WHERE project_id = ?").run(projectId);
    populateProjectIndexOn(targetSqlite, vaultDir, LIVE_TABLES, projectId, sourceRevisionId);
    populateProjectMaterialSegmentsOn(targetSqlite, projectId, sourceRevisionId ?? null);
  })();
}

function createShadowTables(targetSqlite: Database.Database): IndexTargetTables {
  const shadow: IndexTargetTables = {
    aliases: "vault_entity_aliases_shadow",
    shortTerms: "vault_short_terms_shadow",
    backlinks: "vault_backlinks_shadow",
    fts: "vault_search_fts_shadow",
  };
  targetSqlite.exec(`
    DROP TABLE IF EXISTS ${shadow.aliases};
    DROP TABLE IF EXISTS ${shadow.shortTerms};
    DROP TABLE IF EXISTS ${shadow.backlinks};
    DROP TABLE IF EXISTS ${shadow.fts};

    CREATE TABLE ${shadow.aliases} (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      entity_kind TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      alias TEXT NOT NULL,
      normalized_alias TEXT NOT NULL,
      source_revision_id TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX vault_entity_aliases_shadow_proj_norm_idx
      ON ${shadow.aliases}(project_id, normalized_alias);

    CREATE TABLE ${shadow.shortTerms} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      term TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_id TEXT NOT NULL,
      title TEXT NOT NULL,
      line_start INTEGER NOT NULL DEFAULT 1,
      snippet TEXT NOT NULL,
      weight INTEGER NOT NULL DEFAULT 1,
      source_revision_id TEXT
    );
    CREATE INDEX vault_short_terms_shadow_proj_term_idx
      ON ${shadow.shortTerms}(project_id, term);
    CREATE INDEX vault_short_terms_shadow_term_kind_idx
      ON ${shadow.shortTerms}(term, target_kind);

    CREATE TABLE ${shadow.backlinks} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT,
      source_path TEXT NOT NULL,
      target_key TEXT NOT NULL,
      resolved_target_id TEXT,
      is_orphan INTEGER NOT NULL DEFAULT 0,
      source_revision_id TEXT
    );

    CREATE VIRTUAL TABLE ${shadow.fts} USING fts5(
      doc_id UNINDEXED,
      project_id UNINDEXED,
      target_kind UNINDEXED,
      target_id UNINDEXED,
      source_revision_id UNINDEXED,
      title,
      body,
      tokenize='trigram'
    );
  `);
  return shadow;
}

function dropShadowTables(targetSqlite: Database.Database): void {
  targetSqlite.exec(`
    DROP TABLE IF EXISTS vault_entity_aliases_shadow;
    DROP TABLE IF EXISTS vault_short_terms_shadow;
    DROP TABLE IF EXISTS vault_backlinks_shadow;
    DROP TABLE IF EXISTS vault_search_fts_shadow;
  `);
}

export function rebuildDerivedIndexes(options?: {
  sqliteDb?: Database.Database;
  vaultDir?: string;
  injectVerifyFailure?: boolean;
}): RebuildDerivedIndexReport {
  const targetSqlite = options?.sqliteDb ?? sqlite;
  const vaultDir = options?.vaultDir ?? getVaultDir();
  const shadow = createShadowTables(targetSqlite);

  const projectRows = targetSqlite.prepare("SELECT id FROM projects").all() as Array<{
    id: string;
  }>;
  let noteCount = 0;
  let materialCount = 0;
  let factCount = 0;
  let personCount = 0;
  let aliasCount = 0;
  let shortTermCount = 0;
  let backlinkCount = 0;
  const orphanWikilinks: Array<{ sourcePath: string; targetKey: string }> = [];
  const brokenCitations: Array<{ factId: string; materialId: string; projectId: string }> = [];
  const crossProjectLeaks: Array<{
    factId: string;
    factProjectId: string;
    materialProjectId: string;
  }> = [];
  const allHashParts: string[] = [];
  const samples: Array<{
    projectId: string;
    term: string;
    expectedTargetId: string;
    kind: string;
  }> = [];

  for (const proj of projectRows) {
    const ptr = targetSqlite
      .prepare("SELECT current_revision_id FROM project_publish_pointers WHERE project_id = ?")
      .get(proj.id) as { current_revision_id: string } | undefined;
    const stats = populateProjectIndexOn(
      targetSqlite,
      vaultDir,
      shadow,
      proj.id,
      ptr?.current_revision_id ?? null,
    );
    noteCount += stats.noteCount;
    materialCount += stats.materialCount;
    factCount += stats.factCount;
    personCount += stats.personCount;
    aliasCount += stats.aliasCount;
    shortTermCount += stats.shortTermCount;
    backlinkCount += stats.backlinkCount;
    orphanWikilinks.push(...stats.orphanWikilinks);
    brokenCitations.push(...stats.brokenCitations);
    crossProjectLeaks.push(...stats.crossProjectLeaks);
    allHashParts.push(...stats.hashParts);
    for (const s of stats.sampleQueries) {
      if (samples.length < 10) {
        samples.push({ projectId: proj.id, ...s });
      }
    }
  }

  let sampleChecksPassed = 0;
  for (const sample of samples) {
    if (sample.term.length >= 3) {
      const ftsRow = targetSqlite
        .prepare(
          `SELECT target_id FROM ${shadow.fts} WHERE project_id = ? AND target_kind = ? AND ${shadow.fts} MATCH ? LIMIT 10`,
        )
        .all(sample.projectId, sample.kind, toFtsPhrase(sample.term)) as Array<{
        target_id: string;
      }>;
      if (ftsRow.some((r) => r.target_id === sample.expectedTargetId)) {
        sampleChecksPassed += 1;
        continue;
      }
    }
    const shortRow = targetSqlite
      .prepare(
        `SELECT target_id FROM ${shadow.shortTerms} WHERE project_id = ? AND target_kind = ? AND term = ? LIMIT 10`,
      )
      .all(sample.projectId, sample.kind, normalizeToken(sample.term)) as Array<{
      target_id: string;
    }>;
    if (shortRow.some((r) => r.target_id === sample.expectedTargetId)) {
      sampleChecksPassed += 1;
    }
  }

  const prevMetaRow = targetSqlite
    .prepare("SELECT value_json FROM vault_index_meta WHERE key = 'active_generation'")
    .get() as { value_json: string } | undefined;
  let nextGen = 1;
  if (prevMetaRow) {
    try {
      const parsed = JSON.parse(prevMetaRow.value_json) as { generation?: number };
      nextGen = (parsed.generation ?? 0) + 1;
    } catch {}
  }

  const digest = sha256Hex(allHashParts.sort().join("|"));
  const failedReasons: string[] = [];
  if (options?.injectVerifyFailure) {
    failedReasons.push("注入核验失败，放弃切换影子索引");
  }
  if (crossProjectLeaks.length > 0) {
    failedReasons.push(`检测到 ${crossProjectLeaks.length} 条跨项目引用泄露`);
  }
  if (brokenCitations.length > 0) {
    failedReasons.push(`检测到 ${brokenCitations.length} 条断链引用`);
  }
  if (samples.length > 0 && sampleChecksPassed < samples.length) {
    failedReasons.push(`抽样命中校验未通过（${sampleChecksPassed}/${samples.length}）`);
  }

  if (failedReasons.length > 0) {
    dropShadowTables(targetSqlite);
    return {
      ok: false,
      switched: false,
      generation: Math.max(0, nextGen - 1),
      noteCount,
      materialCount,
      factCount,
      personCount,
      aliasCount,
      shortTermCount,
      backlinkCount,
      orphanWikilinks,
      brokenCitations,
      crossProjectLeaks,
      sampleChecksPassed,
      sampleChecksTotal: samples.length,
      digest,
      error: failedReasons.join("；"),
    };
  }

  targetSqlite.transaction(() => {
    targetSqlite.exec(`
      DROP TABLE IF EXISTS vault_entity_aliases;
      DROP TABLE IF EXISTS vault_short_terms;
      DROP TABLE IF EXISTS vault_backlinks;
      DROP TABLE IF EXISTS vault_search_fts;

      ALTER TABLE ${shadow.aliases} RENAME TO vault_entity_aliases;
      ALTER TABLE ${shadow.shortTerms} RENAME TO vault_short_terms;
      ALTER TABLE ${shadow.backlinks} RENAME TO vault_backlinks;
      ALTER TABLE ${shadow.fts} RENAME TO vault_search_fts;

      DROP INDEX IF EXISTS vault_entity_aliases_shadow_proj_norm_idx;
      DROP INDEX IF EXISTS vault_short_terms_shadow_proj_term_idx;
      DROP INDEX IF EXISTS vault_short_terms_shadow_term_kind_idx;
      CREATE INDEX IF NOT EXISTS vault_entity_aliases_proj_norm_idx
        ON vault_entity_aliases(project_id, normalized_alias);
      CREATE INDEX IF NOT EXISTS vault_short_terms_proj_term_idx
        ON vault_short_terms(project_id, term);
      CREATE INDEX IF NOT EXISTS vault_short_terms_term_kind_idx
        ON vault_short_terms(term, target_kind);
    `);
    targetSqlite
      .prepare(
        "INSERT OR REPLACE INTO vault_index_meta (key, value_json, updated_at) VALUES ('active_generation', ?, ?)",
      )
      .run(
        JSON.stringify({
          generation: nextGen,
          digest,
          noteCount,
          materialCount,
          factCount,
          personCount,
          aliasCount,
          shortTermCount,
          backlinkCount,
        }),
        Date.now(),
      );
    for (const proj of projectRows) {
      const ptr = targetSqlite
        .prepare("SELECT current_revision_id FROM project_publish_pointers WHERE project_id = ?")
        .get(proj.id) as { current_revision_id: string } | undefined;
      populateProjectMaterialSegmentsOn(targetSqlite, proj.id, ptr?.current_revision_id ?? null);
    }
  })();

  return {
    ok: true,
    switched: true,
    generation: nextGen,
    noteCount,
    materialCount,
    factCount,
    personCount,
    aliasCount,
    shortTermCount,
    backlinkCount,
    orphanWikilinks,
    brokenCitations,
    crossProjectLeaks,
    sampleChecksPassed,
    sampleChecksTotal: samples.length,
    digest,
  };
}

function ensureProjectIndexedIfEmpty(projectId?: string): void {
  const countRow = projectId
    ? (sqlite
        .prepare("SELECT count(*) AS c FROM vault_short_terms WHERE project_id = ?")
        .get(projectId) as { c: number })
    : (sqlite.prepare("SELECT count(*) AS c FROM vault_short_terms").get() as { c: number });
  if (countRow.c > 0) return;
  if (projectId) {
    const proj = db.select().from(projects).where(eq(projects.id, projectId)).get();
    if (!proj) return;
    const hasContent =
      db
        .select({ id: sourceMaterials.id })
        .from(sourceMaterials)
        .where(eq(sourceMaterials.projectId, projectId))
        .all().length > 0 ||
      db
        .select({ path: vaultNotes.path })
        .from(vaultNotes)
        .where(eq(vaultNotes.projectId, projectId))
        .all().length > 0 ||
      db
        .select({ id: structuredFacts.id })
        .from(structuredFacts)
        .where(eq(structuredFacts.projectId, projectId))
        .all().length > 0;
    if (hasContent) {
      indexProjectDerivedData(projectId);
    }
    return;
  }
  const allProjects = db.select({ id: projects.id }).from(projects).all();
  for (const p of allProjects) {
    indexProjectDerivedData(p.id);
  }
}

export function queryScopedVaultIndex(params: {
  query: string;
  projectId?: string;
  category?: "all" | "notes" | "materials" | "people";
  limit?: number;
  contentHash?: string;
}): ScopedSearchResult {
  const terms = expandGlossaryAndTokens(params.query);
  const category = params.category ?? "all";
  const limit = params.limit ?? 15;
  const lookupTrace: string[] = [];
  const matchedAliases: Array<{ entityKind: string; entityId: string; alias: string }> = [];
  const matchedFactIds = new Set<string>();
  const matchedMaterialHashes = new Set<string>();
  const scoreMap = new Map<
    string,
    {
      kind: "note" | "material" | "person";
      targetId: string;
      projectId: string | null;
      title: string;
      lineStart: number;
      snippet: string;
      score: number;
    }
  >();

  if (terms.length === 0 && !params.contentHash) {
    return { hits: [], lookupTrace, matchedAliases, matchedFactIds: [], matchedMaterialHashes: [] };
  }

  ensureProjectIndexedIfEmpty(params.projectId);

  const upsertHit = (entry: {
    kind: "note" | "material" | "person";
    targetId: string;
    projectId: string | null;
    title: string;
    lineStart: number;
    snippet: string;
    score: number;
  }) => {
    const key = `${entry.kind}:${entry.targetId}`;
    const prev = scoreMap.get(key);
    if (!prev) {
      scoreMap.set(key, entry);
      return;
    }
    prev.score += entry.score;
    if (entry.snippet.length > prev.snippet.length) {
      prev.snippet = entry.snippet;
      prev.lineStart = entry.lineStart;
    }
  };

  lookupTrace.push("step1:project_code_and_alias");
  const normTerms = [...new Set(terms.map(normalizeToken).filter(Boolean))];
  for (const nt of normTerms) {
    const projRows = params.projectId
      ? (sqlite
          .prepare(
            "SELECT entity_kind, entity_id, alias, project_id FROM vault_entity_aliases WHERE project_id = ? AND entity_kind = 'project' AND normalized_alias LIKE ?",
          )
          .all(params.projectId, `%${nt}%`) as Array<{
          entity_kind: string;
          entity_id: string;
          alias: string;
          project_id: string;
        }>)
      : (sqlite
          .prepare(
            "SELECT entity_kind, entity_id, alias, project_id FROM vault_entity_aliases WHERE entity_kind = 'project' AND normalized_alias LIKE ?",
          )
          .all(`%${nt}%`) as Array<{
          entity_kind: string;
          entity_id: string;
          alias: string;
          project_id: string;
        }>);
    for (const r of projRows) {
      matchedAliases.push({ entityKind: r.entity_kind, entityId: r.entity_id, alias: r.alias });
    }
  }

  lookupTrace.push("step2:entity_and_membership_aliases");
  for (const nt of normTerms) {
    const entRows = params.projectId
      ? (sqlite
          .prepare(
            "SELECT entity_kind, entity_id, alias, project_id FROM vault_entity_aliases WHERE project_id = ? AND entity_kind = 'person' AND normalized_alias LIKE ?",
          )
          .all(params.projectId, `%${nt}%`) as Array<{
          entity_kind: string;
          entity_id: string;
          alias: string;
          project_id: string;
        }>)
      : (sqlite
          .prepare(
            "SELECT entity_kind, entity_id, alias, project_id FROM vault_entity_aliases WHERE entity_kind = 'person' AND normalized_alias LIKE ?",
          )
          .all(`%${nt}%`) as Array<{
          entity_kind: string;
          entity_id: string;
          alias: string;
          project_id: string;
        }>);
    for (const r of entRows) {
      matchedAliases.push({ entityKind: r.entity_kind, entityId: r.entity_id, alias: r.alias });
      if (category === "all" || category === "people") {
        const person = db
          .select()
          .from(peopleProfiles)
          .where(eq(peopleProfiles.id, r.entity_id))
          .get();
        if (person) {
          upsertHit({
            kind: "person",
            targetId: person.notePath,
            projectId: r.project_id,
            title: `${person.name}（${person.org}）`,
            lineStart: 1,
            snippet: `${person.stance}｜关注点：${person.coreConcerns.slice(0, 2).join("；")}`,
            score: 10,
          });
        }
      }
    }
  }

  lookupTrace.push("step3:raw_hash_and_existing_fact_refs");
  if (params.contentHash && params.projectId) {
    const rawMatch = db
      .select()
      .from(rawMaterials)
      .where(
        and(
          eq(rawMaterials.projectId, params.projectId),
          eq(rawMaterials.contentHash, params.contentHash),
        ),
      )
      .all();
    for (const rm of rawMatch) {
      matchedMaterialHashes.add(rm.materialId);
    }
  }

  const factRows = params.projectId
    ? db.select().from(structuredFacts).where(eq(structuredFacts.projectId, params.projectId)).all()
    : db.select().from(structuredFacts).all();
  for (const fact of factRows) {
    const blob =
      `${fact.subject} ${fact.predicate} ${fact.value} ${fact.title} ${fact.statement}`.toLowerCase();
    if (normTerms.some((nt) => blob.includes(nt))) {
      matchedFactIds.add(fact.id);
    }
  }

  lookupTrace.push("step4:scoped_fts5_trigram_and_short_terms");
  const allowedKinds =
    category === "notes"
      ? ["note"]
      : category === "materials"
        ? ["material"]
        : category === "people"
          ? ["person"]
          : ["note", "material", "person"];

  for (const rawTerm of terms) {
    const nt = normalizeToken(rawTerm);
    if (!nt) continue;

    if (rawTerm.length >= 3) {
      const ftsSql = params.projectId
        ? "SELECT project_id, target_kind, target_id, title, body FROM vault_search_fts WHERE project_id = ? AND vault_search_fts MATCH ? LIMIT 30"
        : "SELECT project_id, target_kind, target_id, title, body FROM vault_search_fts WHERE vault_search_fts MATCH ? LIMIT 30";
      try {
        const rows = (
          params.projectId
            ? sqlite.prepare(ftsSql).all(params.projectId, toFtsPhrase(rawTerm))
            : sqlite.prepare(ftsSql).all(toFtsPhrase(rawTerm))
        ) as Array<{
          project_id: string;
          target_kind: string;
          target_id: string;
          title: string;
          body: string;
        }>;
        for (const row of rows) {
          if (!allowedKinds.includes(row.target_kind)) continue;
          const pos = row.body.toLowerCase().indexOf(rawTerm.toLowerCase());
          const lineIdx = pos >= 0 ? lineNumberAtOffset(row.body, pos) - 1 : 0;
          const resolvedId =
            row.target_kind === "person"
              ? (db
                  .select({ notePath: peopleProfiles.notePath })
                  .from(peopleProfiles)
                  .where(eq(peopleProfiles.id, row.target_id))
                  .get()?.notePath ?? row.target_id)
              : row.target_id;
          upsertHit({
            kind: row.target_kind as "note" | "material" | "person",
            targetId: resolvedId,
            projectId: row.project_id,
            title: row.title,
            lineStart: Math.max(1, lineIdx + 1),
            snippet: buildSnippet(row.body, lineIdx),
            score: row.title.toLowerCase().includes(rawTerm.toLowerCase()) ? 8 : 5,
          });
        }
      } catch {}
    }

    const shortSql = params.projectId
      ? "SELECT project_id, target_kind, target_id, title, line_start, snippet, weight FROM vault_short_terms WHERE project_id = ? AND term = ? LIMIT 40"
      : "SELECT project_id, target_kind, target_id, title, line_start, snippet, weight FROM vault_short_terms WHERE term = ? LIMIT 40";
    const shortRows = (
      params.projectId
        ? sqlite.prepare(shortSql).all(params.projectId, nt)
        : sqlite.prepare(shortSql).all(nt)
    ) as Array<{
      project_id: string;
      target_kind: string;
      target_id: string;
      title: string;
      line_start: number;
      snippet: string;
      weight: number;
    }>;
    for (const row of shortRows) {
      if (!allowedKinds.includes(row.target_kind)) continue;
      const resolvedId =
        row.target_kind === "person"
          ? (db
              .select({ notePath: peopleProfiles.notePath })
              .from(peopleProfiles)
              .where(eq(peopleProfiles.id, row.target_id))
              .get()?.notePath ?? row.target_id)
          : row.target_id;
      upsertHit({
        kind: row.target_kind as "note" | "material" | "person",
        targetId: resolvedId,
        projectId: row.project_id,
        title: row.title,
        lineStart: Math.max(1, row.line_start),
        snippet: row.snippet,
        score: row.weight,
      });
    }
  }

  lookupTrace.push("step5:hydrate_authorized_snippets");
  const hits: VaultSearchHit[] = [...scoreMap.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((item) => ({
      kind: item.kind,
      id: `${item.kind}:${item.targetId}`,
      pathOrMaterialId: item.targetId,
      projectId: item.projectId,
      title: item.title,
      lineStart: item.lineStart,
      snippet: item.snippet,
      score: item.score,
    }));

  return {
    hits,
    lookupTrace,
    matchedAliases,
    matchedFactIds: [...matchedFactIds],
    matchedMaterialHashes: [...matchedMaterialHashes],
  };
}

function ensureMaterialSegmentsTableOn(targetSqlite: Database.Database): void {
  targetSqlite.exec(`
    CREATE TABLE IF NOT EXISTS material_segments (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      material_id TEXT NOT NULL REFERENCES source_materials(id) ON DELETE CASCADE,
      content_hash TEXT NOT NULL,
      parse_version INTEGER NOT NULL DEFAULT 1,
      ordinal INTEGER NOT NULL,
      raw_speaker_label TEXT,
      speaker_status TEXT NOT NULL DEFAULT 'narration',
      resolved_person_id TEXT,
      occurred_at_text TEXT,
      occurred_at_ms INTEGER,
      timezone_text TEXT,
      line_start INTEGER NOT NULL,
      line_end INTEGER NOT NULL,
      start_offset INTEGER NOT NULL,
      end_offset INTEGER NOT NULL,
      raw_start_offset INTEGER,
      raw_end_offset INTEGER,
      paragraph_index INTEGER,
      sheet_name TEXT,
      cell_ref TEXT,
      text TEXT NOT NULL,
      normalized_terms TEXT NOT NULL DEFAULT '',
      source_revision_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS material_segments_mat_ver_ord_idx
      ON material_segments(material_id, parse_version, ordinal);
    CREATE INDEX IF NOT EXISTS material_segments_proj_mat_idx
      ON material_segments(project_id, material_id, ordinal);
  `);
}

function resolveProjectPersonAliasMapOn(
  targetSqlite: Database.Database,
  projectId: string,
): {
  uniqueAliasToPersonId: Map<string, string>;
  ambiguousAliases: Set<string>;
  personIdToNames: Map<string, string[]>;
} {
  const project = targetSqlite
    .prepare("SELECT id, code FROM projects WHERE id = ?")
    .get(projectId) as { id: string; code: string } | undefined;
  const allPeople = targetSqlite
    .prepare("SELECT id, name, aliases, linked_projects FROM people_profiles")
    .all() as Array<{ id: string; name: string; aliases: string; linked_projects: string }>;
  const memberIds = new Set(
    (
      targetSqlite
        .prepare("SELECT person_id FROM person_project_memberships WHERE project_id = ?")
        .all(projectId) as Array<{ person_id: string }>
    ).map((r) => r.person_id),
  );

  const aliasCandidates = new Map<string, Set<string>>();
  const personIdToNames = new Map<string, string[]>();

  for (const person of allPeople) {
    let linked = memberIds.has(person.id);
    if (!linked) {
      try {
        const links = JSON.parse(person.linked_projects) as Array<{
          projectId: string;
          projectCode: string;
        }>;
        linked = links.some(
          (lp) => lp.projectId === projectId || (project?.code && lp.projectCode === project.code),
        );
      } catch {}
    }
    if (!linked) continue;
    let aliases: string[] = [];
    try {
      aliases = JSON.parse(person.aliases) as string[];
    } catch {}
    const names = [...new Set([person.name, ...aliases].map((s) => s.trim()).filter(Boolean))];
    personIdToNames.set(person.id, names);
    for (const label of names) {
      const norm = normalizeToken(label);
      if (!norm) continue;
      const set = aliasCandidates.get(norm) ?? new Set<string>();
      set.add(person.id);
      aliasCandidates.set(norm, set);
    }
  }

  const uniqueAliasToPersonId = new Map<string, string>();
  const ambiguousAliases = new Set<string>();
  for (const [norm, ids] of aliasCandidates.entries()) {
    if (ids.size === 1) {
      const firstId = [...ids][0];
      if (firstId) uniqueAliasToPersonId.set(norm, firstId);
    } else if (ids.size > 1) {
      ambiguousAliases.add(norm);
    }
  }

  return { uniqueAliasToPersonId, ambiguousAliases, personIdToNames };
}

export function populateProjectMaterialSegmentsOn(
  targetSqlite: Database.Database,
  projectId: string,
  sourceRevisionId: string | null = null,
): number {
  ensureMaterialSegmentsTableOn(targetSqlite);
  targetSqlite.prepare("DELETE FROM material_segments WHERE project_id = ?").run(projectId);

  const materials = targetSqlite
    .prepare(
      "SELECT id, project_id, title, content FROM source_materials WHERE project_id = ? ORDER BY sort_order ASC, updated_at ASC",
    )
    .all(projectId) as Array<{
    id: string;
    project_id: string;
    title: string;
    content: string;
  }>;

  const rawRows = targetSqlite
    .prepare(
      "SELECT material_id, content_hash, parse_version, coordinate_map FROM raw_materials WHERE project_id = ?",
    )
    .all(projectId) as Array<{
    material_id: string;
    content_hash: string;
    parse_version: number;
    coordinate_map: string;
  }>;
  const rawMap = new Map(rawRows.map((r) => [r.material_id, r]));
  const { uniqueAliasToPersonId, ambiguousAliases, personIdToNames } =
    resolveProjectPersonAliasMapOn(targetSqlite, projectId);

  const insertStmt = targetSqlite.prepare(`
    INSERT OR REPLACE INTO material_segments (
      id, project_id, material_id, content_hash, parse_version, ordinal,
      raw_speaker_label, speaker_status, resolved_person_id,
      occurred_at_text, occurred_at_ms, timezone_text,
      line_start, line_end, start_offset, end_offset,
      raw_start_offset, raw_end_offset, paragraph_index, sheet_name, cell_ref,
      text, normalized_terms, source_revision_id, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const now = Date.now();
  let inserted = 0;

  for (const mat of materials) {
    const raw = rawMap.get(mat.id);
    const contentHash = raw?.content_hash ?? sha256Hex(mat.content);
    const parseVersion = raw?.parse_version ?? 1;
    let coordMap: MaterialCoordinateMap | undefined;
    if (raw?.coordinate_map) {
      try {
        coordMap = JSON.parse(raw.coordinate_map) as MaterialCoordinateMap;
      } catch {}
    }

    const drafts = extractMaterialSegments({
      materialId: mat.id,
      content: mat.content,
      coordinateMap: coordMap,
    });

    for (const draft of drafts) {
      let resolvedPersonId: string | null = null;
      let speakerStatus = draft.speakerStatus;
      if (draft.rawSpeakerLabel) {
        const baseSpeaker = draft.rawSpeakerLabel.replace(/[（(][^）)]*[)）]/g, "").trim();
        const normSpeaker = normalizeToken(draft.rawSpeakerLabel);
        const normBase = normalizeToken(baseSpeaker);
        if (ambiguousAliases.has(normSpeaker) || ambiguousAliases.has(normBase)) {
          speakerStatus = "unresolved";
          resolvedPersonId = null;
        } else {
          resolvedPersonId =
            uniqueAliasToPersonId.get(normSpeaker) ?? uniqueAliasToPersonId.get(normBase) ?? null;
        }
      }

      const aliasBoost = resolvedPersonId ? (personIdToNames.get(resolvedPersonId) ?? []) : [];
      const termsBlob = [
        mat.title,
        draft.rawSpeakerLabel ?? "",
        ...aliasBoost,
        draft.occurredAtText ?? "",
        draft.sheetName ?? "",
        draft.cellRef ?? "",
        draft.text,
      ]
        .filter(Boolean)
        .join(" ");
      const normalizedTerms = extractShortTermsFromText(termsBlob).join(" ");

      insertStmt.run(
        draft.id,
        projectId,
        mat.id,
        contentHash,
        parseVersion,
        draft.ordinal,
        draft.rawSpeakerLabel,
        speakerStatus,
        resolvedPersonId,
        draft.occurredAtText,
        draft.occurredAtMs,
        draft.timezoneText,
        draft.lineStart,
        draft.lineEnd,
        draft.startOffset,
        draft.endOffset,
        draft.rawStartOffset,
        draft.rawEndOffset,
        draft.paragraphIndex,
        draft.sheetName,
        draft.cellRef,
        draft.text,
        normalizedTerms,
        sourceRevisionId,
        now,
      );
      inserted += 1;
    }
  }

  return inserted;
}

export function syncMaterialSegmentsForProject(
  projectId: string,
  sourceRevisionId?: string | null,
): number {
  const revId = sourceRevisionId ?? getProjectCurrentRevisionId(projectId);
  return sqlite.transaction(() => populateProjectMaterialSegmentsOn(sqlite, projectId, revId))();
}

export interface RawMaterialIntegrityCheck {
  ok: boolean;
  contentHash: string;
  parseVersion: number;
  coordinateMap?: MaterialCoordinateMap;
  error?: string;
}

export function verifyMaterialRawIntegrity(
  projectId: string,
  materialId: string,
  fallbackContent: string,
): RawMaterialIntegrityCheck {
  const rawRow = db
    .select()
    .from(rawMaterials)
    .where(and(eq(rawMaterials.projectId, projectId), eq(rawMaterials.materialId, materialId)))
    .get();

  if (!rawRow) {
    return {
      ok: true,
      contentHash: sha256Hex(fallbackContent),
      parseVersion: 1,
    };
  }

  let coordMap: MaterialCoordinateMap | undefined;
  try {
    coordMap = rawRow.coordinateMap as unknown as MaterialCoordinateMap;
  } catch {}

  if (!rawRow.isHistoricalExtract) {
    const vaultRoot = path.resolve(getVaultDir());
    const diskPath = path.resolve(vaultRoot, rawRow.rawPath);
    try {
      assertNoSymlinkEscape(vaultRoot, diskPath);
    } catch (err) {
      return {
        ok: false,
        contentHash: rawRow.contentHash,
        parseVersion: rawRow.parseVersion,
        error: err instanceof Error ? err.message : "原件路径越界",
      };
    }
    if (!fs.existsSync(diskPath)) {
      return {
        ok: false,
        contentHash: rawRow.contentHash,
        parseVersion: rawRow.parseVersion,
        error: `原件文件缺失：${materialId}`,
      };
    }
    const diskBytes = fs.readFileSync(diskPath);
    if (rawRow.rawPath.endsWith(".raw.txt")) {
      const diskHash = sha256Hex(diskBytes);
      if (diskHash !== rawRow.contentHash) {
        return {
          ok: false,
          contentHash: rawRow.contentHash,
          parseVersion: rawRow.parseVersion,
          error: `原件哈希校验失败（文件已篡改或损坏）：${materialId}`,
        };
      }
    }
    if (sha256Hex(fallbackContent) !== rawRow.contentHash) {
      return {
        ok: false,
        contentHash: rawRow.contentHash,
        parseVersion: rawRow.parseVersion,
        error: `解析文本与原件哈希不一致：${materialId}`,
      };
    }
  }

  return {
    ok: true,
    contentHash: rawRow.contentHash,
    parseVersion: rawRow.parseVersion,
    coordinateMap: coordMap,
  };
}

function loadFreshSegmentsForScopedMaterials(bound: BoundTurnScope): {
  segments: MaterialSegmentItem[];
  snapshotFallbackUsed: boolean;
  unavailableMaterialIds: string[];
} {
  const allProjectMats = db
    .select()
    .from(sourceMaterials)
    .where(eq(sourceMaterials.projectId, bound.projectId))
    .orderBy(asc(sourceMaterials.sortOrder), asc(sourceMaterials.updatedAt))
    .all();

  const allowedMatSet = bound.allowedMaterialIds ? new Set(bound.allowedMaterialIds) : null;
  const scopedMats = allowedMatSet
    ? allProjectMats.filter((m) => allowedMatSet.has(m.id))
    : allProjectMats;

  if (scopedMats.length === 0) {
    return { segments: [], snapshotFallbackUsed: false, unavailableMaterialIds: [] };
  }

  const unavailableMaterialIds: string[] = [];
  const integrityByMat = new Map<string, RawMaterialIntegrityCheck>();
  for (const mat of scopedMats) {
    const check = verifyMaterialRawIntegrity(bound.projectId, mat.id, mat.content);
    if (!check.ok) {
      unavailableMaterialIds.push(mat.id);
    } else {
      integrityByMat.set(mat.id, check);
    }
  }

  const validMats = scopedMats.filter((m) => integrityByMat.has(m.id));
  if (validMats.length === 0) {
    return { segments: [], snapshotFallbackUsed: false, unavailableMaterialIds };
  }

  const currentRev = getProjectCurrentRevisionId(bound.projectId);
  const indexedRows = db
    .select()
    .from(materialSegments)
    .where(
      and(
        eq(materialSegments.projectId, bound.projectId),
        inArray(
          materialSegments.materialId,
          validMats.map((m) => m.id),
        ),
      ),
    )
    .orderBy(asc(materialSegments.materialId), asc(materialSegments.ordinal))
    .all();

  const rowsByMat = new Map<string, typeof indexedRows>();
  for (const row of indexedRows) {
    const list = rowsByMat.get(row.materialId);
    if (list) list.push(row);
    else rowsByMat.set(row.materialId, [row]);
  }

  let needsFallback = false;
  for (const mat of validMats) {
    const check = integrityByMat.get(mat.id);
    const matRows = rowsByMat.get(mat.id) ?? [];
    if (!check || matRows.length === 0) {
      needsFallback = true;
      break;
    }
    const first = matRows[0];
    if (
      !first ||
      first.contentHash !== check.contentHash ||
      first.parseVersion !== check.parseVersion ||
      (currentRev && first.sourceRevisionId !== currentRev) ||
      mat.content.slice(first.startOffset, first.endOffset) !== first.text
    ) {
      needsFallback = true;
      break;
    }
  }

  const matTitleMap = new Map(validMats.map((m) => [m.id, m.title]));
  if (needsFallback) {
    const { uniqueAliasToPersonId, ambiguousAliases } = resolveProjectPersonAliasMapOn(
      sqlite,
      bound.projectId,
    );
    const fallbackItems: MaterialSegmentItem[] = [];
    for (const mat of validMats) {
      const check = integrityByMat.get(mat.id);
      if (!check) continue;
      const drafts = extractMaterialSegments({
        materialId: mat.id,
        content: mat.content,
        coordinateMap: check.coordinateMap,
      });
      for (const d of drafts) {
        let resolvedPersonId: string | null = null;
        let speakerStatus = d.speakerStatus;
        if (d.rawSpeakerLabel) {
          const base = d.rawSpeakerLabel.replace(/[（(][^）)]*[)）]/g, "").trim();
          const ns = normalizeToken(d.rawSpeakerLabel);
          const nb = normalizeToken(base);
          if (ambiguousAliases.has(ns) || ambiguousAliases.has(nb)) {
            speakerStatus = "unresolved";
          } else {
            resolvedPersonId =
              uniqueAliasToPersonId.get(ns) ?? uniqueAliasToPersonId.get(nb) ?? null;
          }
        }
        fallbackItems.push({
          id: d.id,
          projectId: bound.projectId,
          materialId: mat.id,
          materialTitle: mat.title,
          contentHash: check.contentHash,
          parseVersion: check.parseVersion,
          ordinal: d.ordinal,
          rawSpeakerLabel: d.rawSpeakerLabel,
          speakerStatus,
          resolvedPersonId,
          occurredAt: d.occurredAtText,
          lineStart: d.lineStart,
          lineEnd: d.lineEnd,
          startOffset: d.startOffset,
          endOffset: d.endOffset,
          rawStartOffset: d.rawStartOffset,
          rawEndOffset: d.rawEndOffset,
          paragraphIndex: d.paragraphIndex,
          sheetName: d.sheetName,
          cellRef: d.cellRef,
          text: d.text,
        });
      }
    }
    try {
      syncMaterialSegmentsForProject(bound.projectId, currentRev);
    } catch {}
    return {
      segments: fallbackItems,
      snapshotFallbackUsed: true,
      unavailableMaterialIds,
    };
  }

  const matOrder = new Map(validMats.map((m, idx) => [m.id, idx]));
  const ordered = [...indexedRows].sort(
    (a, b) =>
      (matOrder.get(a.materialId) ?? 0) - (matOrder.get(b.materialId) ?? 0) ||
      a.ordinal - b.ordinal,
  );

  return {
    segments: ordered.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      materialId: r.materialId,
      materialTitle: matTitleMap.get(r.materialId) ?? r.materialId,
      contentHash: r.contentHash,
      parseVersion: r.parseVersion,
      ordinal: r.ordinal,
      rawSpeakerLabel: r.rawSpeakerLabel,
      speakerStatus: r.speakerStatus,
      resolvedPersonId: r.resolvedPersonId,
      occurredAt: r.occurredAtText,
      lineStart: r.lineStart,
      lineEnd: r.lineEnd,
      startOffset: r.startOffset,
      endOffset: r.endOffset,
      rawStartOffset: r.rawStartOffset,
      rawEndOffset: r.rawEndOffset,
      paragraphIndex: r.paragraphIndex,
      sheetName: r.sheetName,
      cellRef: r.cellRef,
      text: r.text,
    })),
    snapshotFallbackUsed: false,
    unavailableMaterialIds,
  };
}

export interface SearchMaterialMessagesResult {
  hits: Array<MaterialSegmentItem & { score: number; isPublishedFactBacked: boolean }>;
  totalCandidates: number;
  hasMore: boolean;
  nextCursor: string | null;
  searchStatus: "complete" | "not_found" | "budget_truncated" | "source_unavailable";
  snapshotFallbackUsed: boolean;
  legacyFallbackUsed: boolean;
  unavailableMaterialIds: string[];
}

export function searchMaterialMessages(params: {
  scope: BoundTurnScope;
  query: string;
  limit?: number;
  cursor?: string | null;
  maxTokenBudgetChars?: number;
}): SearchMaterialMessagesResult {
  const { scope } = params;
  const limit = Math.min(20, Math.max(1, params.limit ?? 8));
  const budgetChars = Math.max(200, params.maxTokenBudgetChars ?? 4200);
  const offset = Math.max(0, Number.parseInt(params.cursor ?? "0", 10) || 0);

  if (!getHarnessFeatureFlag("ah02_segments_index")) {
    const allowedMatSet = scope.allowedMaterialIds ? new Set(scope.allowedMaterialIds) : null;
    const facts = db
      .select()
      .from(structuredFacts)
      .where(eq(structuredFacts.projectId, scope.projectId))
      .all()
      .filter((f) => !f.supersededByFactId);
    const terms = expandGlossaryAndTokens(params.query).map(normalizeToken).filter(Boolean);
    const fallbackHits: Array<
      MaterialSegmentItem & { score: number; isPublishedFactBacked: boolean }
    > = [];
    for (const fact of facts) {
      for (const anc of fact.evidenceJson) {
        if (allowedMatSet && !allowedMatSet.has(anc.materialId)) continue;
        const hay = normalizeToken(
          `${fact.title} ${fact.statement} ${anc.quote} ${anc.speaker ?? ""}`,
        );
        if (terms.length > 0 && !terms.some((t) => hay.includes(t))) continue;
        const mat = db
          .select()
          .from(sourceMaterials)
          .where(
            and(
              eq(sourceMaterials.id, anc.materialId),
              eq(sourceMaterials.projectId, scope.projectId),
            ),
          )
          .get();
        if (!mat) continue;
        const integrity = verifyMaterialRawIntegrity(scope.projectId, mat.id, mat.content);
        if (!integrity.ok) continue;
        fallbackHits.push({
          id: `${mat.id}:fact:${fact.id}`,
          projectId: scope.projectId,
          materialId: mat.id,
          materialTitle: mat.title,
          contentHash: integrity.contentHash,
          parseVersion: anc.parseVersion ?? integrity.parseVersion,
          ordinal: 1,
          rawSpeakerLabel: anc.speaker ?? null,
          speakerStatus: anc.speaker ? "explicit" : "narration",
          resolvedPersonId: null,
          occurredAt: anc.timestamp ?? null,
          lineStart: anc.lineStart ?? 1,
          lineEnd: anc.lineStart ?? 1,
          startOffset: anc.startOffset ?? 0,
          endOffset: anc.endOffset ?? anc.quote.length,
          rawStartOffset: anc.rawStartOffset ?? null,
          rawEndOffset: anc.rawEndOffset ?? null,
          paragraphIndex: anc.paragraphIndex ?? null,
          sheetName: anc.sheetName ?? null,
          cellRef: anc.cellRef ?? null,
          text: anc.quote,
          score: 10,
          isPublishedFactBacked: true,
        });
      }
    }
    const pageSlice = fallbackHits.slice(offset, offset + limit);
    const hasMore = offset + pageSlice.length < fallbackHits.length;
    return {
      hits: pageSlice,
      totalCandidates: fallbackHits.length,
      hasMore,
      nextCursor: hasMore ? String(offset + pageSlice.length) : null,
      searchStatus:
        fallbackHits.length === 0 ? "not_found" : hasMore ? "budget_truncated" : "complete",
      snapshotFallbackUsed: false,
      legacyFallbackUsed: true,
      unavailableMaterialIds: [],
    };
  }

  const loaded = loadFreshSegmentsForScopedMaterials(scope);
  if (loaded.segments.length === 0) {
    return {
      hits: [],
      totalCandidates: 0,
      hasMore: false,
      nextCursor: null,
      searchStatus: loaded.unavailableMaterialIds.length > 0 ? "source_unavailable" : "not_found",
      snapshotFallbackUsed: loaded.snapshotFallbackUsed,
      legacyFallbackUsed: false,
      unavailableMaterialIds: loaded.unavailableMaterialIds,
    };
  }

  const rawTokens = expandGlossaryAndTokens(params.query);
  const { personIdToNames } = resolveProjectPersonAliasMapOn(sqlite, scope.projectId);
  const expandedTokens = new Set<string>(rawTokens.map(normalizeToken).filter(Boolean));

  for (const [, names] of personIdToNames.entries()) {
    const normNames = names.map(normalizeToken).filter(Boolean);
    if (
      normNames.some((nn) => [...expandedTokens].some((qt) => qt.includes(nn) || nn.includes(qt)))
    ) {
      for (const nn of normNames) expandedTokens.add(nn);
    }
  }

  const zhBigrams: string[] = [];
  const zhClean = params.query.replace(/[^\u4e00-\u9fa5]/g, "");
  for (let i = 0; i < zhClean.length - 1; i++) {
    const bg = zhClean.slice(i, i + 2);
    if (!/^(请问|什么|怎么|何时|谁说|是否|有没|没有|哪位|哪个|多少)$/.test(bg)) {
      zhBigrams.push(bg);
    }
  }
  const numTokens = params.query.match(/\d+(?:\.\d+)?/g) ?? [];
  for (const num of numTokens) expandedTokens.add(num);

  const publishedFactMatIds = new Set(
    db
      .select({ evidenceJson: structuredFacts.evidenceJson })
      .from(structuredFacts)
      .where(eq(structuredFacts.projectId, scope.projectId))
      .all()
      .flatMap((f) => f.evidenceJson.map((e) => e.materialId)),
  );

  const scored: Array<MaterialSegmentItem & { score: number; isPublishedFactBacked: boolean }> = [];
  const tokenList = [...expandedTokens].filter((t) => t.length >= 1);

  for (const seg of loaded.segments) {
    const aliasNames = seg.resolvedPersonId
      ? (personIdToNames.get(seg.resolvedPersonId) ?? [])
      : [];
    const hayNorm = normalizeToken(
      `${seg.materialTitle} ${seg.rawSpeakerLabel ?? ""} ${aliasNames.join(" ")} ${seg.occurredAt ?? ""} ${seg.sheetName ?? ""} ${seg.cellRef ?? ""} ${seg.text}`,
    );
    let score = 0;
    if (tokenList.length === 0 && zhBigrams.length === 0) {
      score = 1;
    } else {
      for (const tk of tokenList) {
        if (tk.length >= 2 && hayNorm.includes(tk)) {
          score += tk.length >= 3 ? 8 : 5;
          if (normalizeToken(seg.text).includes(tk)) score += 4;
        } else if (/^\d+$/.test(tk) && hayNorm.includes(tk)) {
          score += 6;
        }
      }
      for (const bg of zhBigrams) {
        if (hayNorm.includes(bg)) {
          score += 3;
        }
      }
    }
    if (score <= 0) continue;
    const isPublishedFactBacked = publishedFactMatIds.has(seg.materialId);
    if (isPublishedFactBacked) score += 1;
    scored.push({
      ...seg,
      score,
      isPublishedFactBacked,
    });
  }

  scored.sort((a, b) => b.score - a.score || a.ordinal - b.ordinal);
  const top40 = scored.slice(0, 40);

  const deduped: typeof top40 = [];
  const seenKeyToSpeaker = new Map<string, string>();
  for (const item of top40) {
    const normBody = normalizeToken(item.text.replace(/^[^：:]{1,20}[：:]/, ""));
    const speakerKey = item.rawSpeakerLabel ?? item.materialId;
    const prevSpeaker = seenKeyToSpeaker.get(normBody);
    if (prevSpeaker && prevSpeaker === speakerKey && normBody.length > 6) {
      continue;
    }
    seenKeyToSpeaker.set(normBody, speakerKey);
    deduped.push(item);
  }

  if (deduped.length === 0) {
    return {
      hits: [],
      totalCandidates: 0,
      hasMore: false,
      nextCursor: null,
      searchStatus: loaded.unavailableMaterialIds.length > 0 ? "source_unavailable" : "not_found",
      snapshotFallbackUsed: loaded.snapshotFallbackUsed,
      legacyFallbackUsed: false,
      unavailableMaterialIds: loaded.unavailableMaterialIds,
    };
  }

  const paged: typeof deduped = [];
  let usedChars = 0;
  let nextIdx = offset;
  while (nextIdx < deduped.length && paged.length < limit) {
    const cand = deduped[nextIdx];
    if (!cand) break;
    if (paged.length > 0 && usedChars + cand.text.length > budgetChars) {
      break;
    }
    paged.push(cand);
    usedChars += cand.text.length;
    nextIdx += 1;
  }

  const hasMore = nextIdx < deduped.length;
  return {
    hits: paged,
    totalCandidates: deduped.length,
    hasMore,
    nextCursor: hasMore ? String(nextIdx) : null,
    searchStatus: hasMore ? "budget_truncated" : "complete",
    snapshotFallbackUsed: loaded.snapshotFallbackUsed,
    legacyFallbackUsed: false,
    unavailableMaterialIds: loaded.unavailableMaterialIds,
  };
}

export function readMaterialSegmentContext(params: {
  scope: BoundTurnScope;
  segmentId: string;
  before?: number;
  after?: number;
}):
  | {
      ok: true;
      target: MaterialSegmentItem;
      beforeSegments: MaterialSegmentItem[];
      afterSegments: MaterialSegmentItem[];
      snapshotFallbackUsed: boolean;
    }
  | {
      ok: false;
      error: string;
      code: "forbidden" | "not_found" | "source_unavailable" | "disabled";
    } {
  if (!getHarnessFeatureFlag("ah02_segments_index")) {
    return {
      ok: false,
      code: "disabled",
      error: "发言级消息索引已关闭，当前仅提供已核实记录读取",
    };
  }

  const before = Math.min(5, Math.max(0, params.before ?? 2));
  const after = Math.min(5, Math.max(0, params.after ?? 2));
  const loaded = loadFreshSegmentsForScopedMaterials(params.scope);

  const target = loaded.segments.find((s) => s.id === params.segmentId);
  if (!target) {
    const matPrefix = params.segmentId.split(":")[0] ?? "";
    if (loaded.unavailableMaterialIds.includes(matPrefix)) {
      return {
        ok: false,
        code: "source_unavailable",
        error: `原件完整性校验失败，源不可用：${matPrefix}`,
      };
    }
    const otherSeg = db
      .select({ projectId: materialSegments.projectId })
      .from(materialSegments)
      .where(eq(materialSegments.id, params.segmentId))
      .get();
    if (otherSeg && otherSeg.projectId !== params.scope.projectId) {
      return { ok: false, code: "forbidden", error: "禁止跨项目读取消息片段上下文" };
    }
    return { ok: false, code: "not_found", error: `未找到消息片段：${params.segmentId}` };
  }

  const sameMaterial = loaded.segments
    .filter((s) => s.materialId === target.materialId)
    .sort((a, b) => a.ordinal - b.ordinal);
  const idx = sameMaterial.findIndex((s) => s.id === target.id);
  const beforeSegments = sameMaterial.slice(Math.max(0, idx - before), idx);
  const afterSegments = sameMaterial.slice(idx + 1, idx + 1 + after);

  return {
    ok: true,
    target,
    beforeSegments,
    afterSegments,
    snapshotFallbackUsed: loaded.snapshotFallbackUsed,
  };
}

export function resolveScopedEvidence(params: {
  scope: BoundTurnScope;
  evidenceId?: string;
  materialId: string;
  quote: string;
  segmentId?: string | null;
  startOffset?: number;
  endOffset?: number;
  occurrenceIndex?: number;
  speaker?: string | null;
  occurredAt?: string | null;
  paragraphIndex?: number;
  sheetName?: string;
  cellRef?: string;
}):
  | { ok: true; evidence: HarnessEvidenceItem }
  | {
      ok: false;
      ambiguous?: boolean;
      code:
        | "forbidden"
        | "not_found"
        | "source_unavailable"
        | "verbatim_mismatch"
        | "ambiguous_duplicate"
        | "metadata_mismatch";
      error: string;
    } {
  const { scope } = params;
  if (scope.allowedMaterialIds && !scope.allowedMaterialIds.includes(params.materialId)) {
    return {
      ok: false,
      code: "forbidden",
      error: `材料不在本轮选定范围内：${params.materialId}`,
    };
  }

  const mat = db
    .select()
    .from(sourceMaterials)
    .where(
      and(
        eq(sourceMaterials.id, params.materialId),
        eq(sourceMaterials.projectId, scope.projectId),
      ),
    )
    .get();
  if (!mat) {
    return {
      ok: false,
      code: "forbidden",
      error: `材料不存在或无权访问：${params.materialId}`,
    };
  }

  const integrity = verifyMaterialRawIntegrity(scope.projectId, mat.id, mat.content);
  if (!integrity.ok) {
    return {
      ok: false,
      code: "source_unavailable",
      error: integrity.error ?? `原件不可用：${mat.id}`,
    };
  }

  const needle = params.quote.trim();
  if (!needle) {
    return { ok: false, code: "verbatim_mismatch", error: "引文不能为空" };
  }

  if (!getHarnessFeatureFlag("ah02_segments_index")) {
    const backed = db
      .select({ evidenceJson: structuredFacts.evidenceJson })
      .from(structuredFacts)
      .where(eq(structuredFacts.projectId, scope.projectId))
      .all()
      .flatMap((f) => f.evidenceJson)
      .find(
        (e) => e.materialId === mat.id && (e.quote.includes(needle) || needle.includes(e.quote)),
      );
    if (!backed && params.startOffset === undefined) {
      return {
        ok: false,
        code: "not_found",
        error: "新消息索引已关闭，且该引文不在原有已核实记录中",
      };
    }
  }

  const loaded = loadFreshSegmentsForScopedMaterials(scope);
  const matSegs = loaded.segments.filter((s) => s.materialId === mat.id);

  const occurrences: number[] = [];
  let from = 0;
  while (from <= mat.content.length - needle.length) {
    const pos = mat.content.indexOf(needle, from);
    if (pos === -1) break;
    occurrences.push(pos);
    from = pos + 1;
  }

  if (occurrences.length === 0) {
    return {
      ok: false,
      code: "verbatim_mismatch",
      error: `原句未逐字出现在材料 ${mat.id} 中：「${needle}」`,
    };
  }

  let chosenStart: number | null = null;

  if (params.startOffset !== undefined || params.endOffset !== undefined) {
    const s = params.startOffset ?? -1;
    const e = params.endOffset ?? -1;
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s || e > mat.content.length) {
      return {
        ok: false,
        code: "verbatim_mismatch",
        error: `引文偏移越界：[${s}, ${e})`,
      };
    }
    if (mat.content.slice(s, e) !== needle) {
      return {
        ok: false,
        code: "verbatim_mismatch",
        error: `引文偏移 [${s}, ${e}) 与文本不匹配`,
      };
    }
    chosenStart = s;
  } else if (params.segmentId) {
    const seg = matSegs.find((s) => s.id === params.segmentId);
    if (!seg) {
      return {
        ok: false,
        code: "metadata_mismatch",
        error: `片段 ID 不存在或不属于材料 ${mat.id}：${params.segmentId}`,
      };
    }
    const inSeg = occurrences.filter(
      (pos) => pos >= seg.startOffset && pos + needle.length <= seg.endOffset,
    );
    if (inSeg.length === 0) {
      return {
        ok: false,
        code: "verbatim_mismatch",
        error: `引文未出现在指定片段 ${params.segmentId} 区间内`,
      };
    }
    if (inSeg.length > 1 && params.occurrenceIndex === undefined) {
      return {
        ok: false,
        ambiguous: true,
        code: "ambiguous_duplicate",
        error: `同一片段内重复出现 ${inSeg.length} 次，缺少偏移坐标无法唯一定位`,
      };
    }
    chosenStart =
      params.occurrenceIndex !== undefined
        ? (inSeg[params.occurrenceIndex] ?? null)
        : (inSeg[0] ?? null);
  } else if (params.occurrenceIndex !== undefined) {
    if (params.occurrenceIndex < 0 || params.occurrenceIndex >= occurrences.length) {
      return {
        ok: false,
        code: "metadata_mismatch",
        error: `occurrenceIndex=${params.occurrenceIndex} 越界`,
      };
    }
    chosenStart = occurrences[params.occurrenceIndex] ?? null;
  } else if (occurrences.length === 1) {
    chosenStart = occurrences[0] ?? null;
  } else {
    const coordMap = integrity.coordinateMap;
    const scoredOccs = occurrences.map((pos) => {
      let score = 0;
      const end = pos + needle.length;
      const coveringSeg = matSegs.find((s) => pos >= s.startOffset && end <= s.endOffset);
      if (params.speaker?.trim() && coveringSeg?.rawSpeakerLabel) {
        if (coveringSeg.rawSpeakerLabel.includes(params.speaker.trim())) score += 6;
      }
      if (params.occurredAt?.trim() && coveringSeg?.occurredAt) {
        if (coveringSeg.occurredAt.includes(params.occurredAt.trim())) score += 6;
      }
      if (params.paragraphIndex !== undefined && coordMap?.paragraphs) {
        const p = coordMap.paragraphs.find((pa) => pa.index === params.paragraphIndex);
        if (p && pos >= p.startOffset && end <= p.endOffset) score += 10;
      }
      if (params.sheetName && params.cellRef && coordMap?.cells) {
        const c = coordMap.cells.find(
          (ce) => ce.sheetName === params.sheetName && ce.cellRef === params.cellRef,
        );
        if (c && pos >= c.startOffset && end <= c.endOffset) score += 12;
      }
      return { pos, score };
    });
    scoredOccs.sort((a, b) => b.score - a.score);
    const first = scoredOccs[0];
    const second = scoredOccs[1];
    if (!first || first.score === 0 || (second && second.score === first.score)) {
      return {
        ok: false,
        ambiguous: true,
        code: "ambiguous_duplicate",
        error: `原句在材料 ${mat.id} 中重复出现 ${occurrences.length} 次且缺少唯一坐标，需待核实`,
      };
    }
    chosenStart = first.pos;
  }

  if (chosenStart === null) {
    return { ok: false, code: "verbatim_mismatch", error: "无法唯一定位引文" };
  }

  const chosenEnd = chosenStart + needle.length;
  const coveringSeg =
    matSegs.find((s) => chosenStart >= s.startOffset && chosenEnd <= s.endOffset) ??
    matSegs.find((s) => s.startOffset < chosenEnd && s.endOffset > chosenStart) ??
    null;

  if (params.occurredAt?.trim()) {
    const ts = params.occurredAt.trim();
    const inSegTime = coveringSeg?.occurredAt?.includes(ts) ?? false;
    const inSegText = coveringSeg?.text.includes(ts) ?? false;
    const inMatTime = mat.recordedAt.includes(ts) || mat.content.includes(ts);
    if (!inSegTime && !inSegText && !inMatTime) {
      return {
        ok: false,
        code: "metadata_mismatch",
        error: `引文时间「${ts}」未出现在原件中，禁止虚构时间`,
      };
    }
  }

  const { personIdToNames } = resolveProjectPersonAliasMapOn(sqlite, scope.projectId);
  if (params.speaker?.trim()) {
    const sp = params.speaker.trim();
    const rawLabel = coveringSeg?.rawSpeakerLabel ?? null;
    const resolvedNames = coveringSeg?.resolvedPersonId
      ? (personIdToNames.get(coveringSeg.resolvedPersonId) ?? [])
      : [];
    const speakerMatchesSeg =
      (rawLabel && (rawLabel === sp || rawLabel.includes(sp) || sp.includes(rawLabel))) ||
      resolvedNames.some((n) => n === sp || n.includes(sp)) ||
      mat.sourceAuthor.includes(sp) ||
      (coveringSeg?.text.includes(sp) ?? false);
    if (!speakerMatchesSeg) {
      return {
        ok: false,
        code: "metadata_mismatch",
        error: `说话人「${sp}」与原件片段（${rawLabel ?? "无字面说话人"}）不一致`,
      };
    }
  }

  let matchedSheetName: string | null = coveringSeg?.sheetName ?? null;
  let matchedCellRef: string | null = coveringSeg?.cellRef ?? null;
  let matchedParaIdx: number | null = coveringSeg?.paragraphIndex ?? null;

  const coordMap = integrity.coordinateMap;
  if (coordMap?.format === "table" && coordMap.cells && coordMap.cells.length > 0) {
    const exactCell = coordMap.cells.find(
      (c) => chosenStart >= c.startOffset && chosenEnd <= c.endOffset,
    );
    if (params.sheetName || params.cellRef) {
      const rangeParts = params.cellRef ? params.cellRef.split(":") : [];
      if (rangeParts.length === 2 && rangeParts[0] && rangeParts[1]) {
        const startCell = coordMap.cells.find(
          (c) =>
            (!params.sheetName || c.sheetName === params.sheetName) && c.cellRef === rangeParts[0],
        );
        const endCell = coordMap.cells.find(
          (c) =>
            (!params.sheetName || c.sheetName === params.sheetName) && c.cellRef === rangeParts[1],
        );
        if (
          !startCell ||
          !endCell ||
          startCell.sheetName !== endCell.sheetName ||
          chosenStart < Math.max(0, startCell.startOffset - 3) ||
          chosenEnd > endCell.endOffset + 3
        ) {
          return {
            ok: false,
            code: "metadata_mismatch",
            error: `表格单元格范围坐标不匹配：${params.sheetName ?? ""}!${params.cellRef ?? ""}`,
          };
        }
        matchedSheetName = exactCell ? exactCell.sheetName : startCell.sheetName;
        matchedCellRef = exactCell ? exactCell.cellRef : `${startCell.cellRef}:${endCell.cellRef}`;
      } else {
        const explicit = coordMap.cells.find(
          (c) =>
            (!params.sheetName || c.sheetName === params.sheetName) &&
            (!params.cellRef || c.cellRef === params.cellRef),
        );
        if (!explicit || chosenStart < explicit.startOffset || chosenEnd > explicit.endOffset) {
          return {
            ok: false,
            code: "metadata_mismatch",
            error: `表格单元格坐标不匹配：${params.sheetName ?? ""}!${params.cellRef ?? ""}`,
          };
        }
        matchedSheetName = explicit.sheetName;
        matchedCellRef = explicit.cellRef;
      }
    } else if (exactCell) {
      matchedSheetName = exactCell.sheetName;
      matchedCellRef = exactCell.cellRef;
    }
  } else if (coordMap?.paragraphs && coordMap.paragraphs.length > 0) {
    const exactPara = coordMap.paragraphs.find(
      (p) => chosenStart >= p.startOffset && chosenEnd <= p.endOffset,
    );
    if (params.paragraphIndex !== undefined) {
      if (!exactPara || exactPara.index !== params.paragraphIndex) {
        return {
          ok: false,
          code: "metadata_mismatch",
          error: `段落坐标 paragraphIndex=${params.paragraphIndex} 不匹配`,
        };
      }
      matchedParaIdx = exactPara.index;
    } else if (exactPara) {
      matchedParaIdx = exactPara.index;
    }
  }

  const rawSpan = mapNormalizedSpanToRaw(coordMap, chosenStart, chosenEnd);
  const lineStart = lineNumberAtOffset(mat.content, chosenStart);
  const lineEnd = lineNumberAtOffset(mat.content, Math.max(chosenStart, chosenEnd - 1));

  return {
    ok: true,
    evidence: {
      id:
        params.evidenceId ?? `ev-${sha256Hex(`${mat.id}:${chosenStart}:${chosenEnd}`).slice(0, 8)}`,
      projectId: scope.projectId,
      materialId: mat.id,
      materialTitle: mat.title,
      segmentId: coveringSeg?.id ?? null,
      contentHash: integrity.contentHash,
      parseVersion: integrity.parseVersion,
      lineStart,
      lineEnd,
      startOffset: chosenStart,
      endOffset: chosenEnd,
      rawStartOffset: rawSpan.rawStartOffset,
      rawEndOffset: rawSpan.rawEndOffset,
      paragraphIndex: matchedParaIdx,
      sheetName: matchedSheetName,
      cellRef: matchedCellRef,
      speaker: coveringSeg?.rawSpeakerLabel ?? params.speaker ?? null,
      resolvedPersonId: coveringSeg?.resolvedPersonId ?? null,
      occurredAt: coveringSeg?.occurredAt ?? params.occurredAt ?? null,
      quote: needle,
    },
  };
}

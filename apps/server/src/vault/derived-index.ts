import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { VaultSearchHit } from "@cangting/shared";
import type Database from "better-sqlite3";
import { and, eq } from "drizzle-orm";
import { CANGTING_HANDBOOK } from "../agent/cangting-skill.js";
import { db, getVaultDir, sqlite } from "../db/index.js";
import {
  peopleProfiles,
  projects,
  rawMaterials,
  sourceMaterials,
  structuredFacts,
  vaultNotes,
} from "../db/schema.js";
import {
  assertNoSymlinkEscape,
  isReservedInternalVaultPath,
  sha256Hex,
} from "./publish-service.js";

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

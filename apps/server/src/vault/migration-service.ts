import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AnchoredEvidenceLocation, FactSourceRecord, KnowledgeVault } from "@cangting/shared";
import Database from "better-sqlite3";
import { ensureTablesOn, sqlite } from "../db/index.js";
import { rebuildDerivedIndexes } from "./derived-index.js";
import { normalizeTextWithCoordinateMap } from "./file-parser.js";
import { fsyncDirSync, sha256Hex, writeFileDurableSync } from "./storage/files.js";
import { projectStorageFolder } from "./storage/paths.js";
import { normalizeRawText } from "./storage/raw-text.js";

export const KV08_MIGRATION_VERSION = "kv08_legacy_to_scheme_c_v1";
const WRITE_FREEZE_FLAG_KEY = "vault_write_frozen";

export interface MigrationResult {
  ok: boolean;
  idempotentSkip: boolean;
  version: string;
  backupDir: string;
  backupManifestPath: string;
  projectsCount: number;
  materialsMigrated: number;
  historicalExtractsCreated: number;
  pathAliasesCreated: number;
  conflictsDetected: number;
  excerptsMarked: number;
  factsMigratedVerified: number;
  factsDowngradedPending: number;
  readCursorsCreated: number;
  indexGeneration: number;
}

export interface MigrationGateReport {
  ok: boolean;
  migrationCompleted: boolean;
  projectsCount: number;
  materialsCount: number;
  rawMaterialsCount: number;
  notesCount: number;
  pathAliasCount: number;
  conflictsCount: number;
  indexGeneration: number;
  brokenCitationCount: number;
  crossProjectLeakCount: number;
  errors: string[];
}

export function setVaultWriteFrozen(
  frozen: boolean,
  reason = "",
  targetSqlite: Database.Database = sqlite,
): void {
  const now = Date.now();
  targetSqlite
    .prepare(
      "INSERT OR REPLACE INTO system_runtime_flags (key, value_json, updated_at) VALUES (?, ?, ?)",
    )
    .run(WRITE_FREEZE_FLAG_KEY, JSON.stringify({ frozen, reason, updatedAt: now }), now);
}

export function isVaultWriteFrozen(targetSqlite: Database.Database = sqlite): {
  frozen: boolean;
  reason: string | null;
} {
  try {
    const row = targetSqlite
      .prepare("SELECT value_json FROM system_runtime_flags WHERE key = ?")
      .get(WRITE_FREEZE_FLAG_KEY) as { value_json: string } | undefined;
    if (!row) return { frozen: false, reason: null };
    const parsed = JSON.parse(row.value_json) as { frozen?: boolean; reason?: string };
    return { frozen: Boolean(parsed.frozen), reason: parsed.reason ?? null };
  } catch {
    return { frozen: false, reason: null };
  }
}

export function recordBlockedWriteAttempt(
  params: {
    method: string;
    path: string;
    projectId?: string | null;
    payloadText?: string;
    reason?: string;
  },
  targetSqlite: Database.Database = sqlite,
): void {
  const sanitizedDigest = sha256Hex(
    (params.payloadText ?? "")
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
      .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "sk-[REDACTED]"),
  );
  targetSqlite
    .prepare(
      "INSERT INTO migration_replay_logs (id, method, path, project_id, payload_digest, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      `rpl-${crypto.randomUUID().slice(0, 10)}`,
      params.method,
      params.path,
      params.projectId ?? null,
      sanitizedDigest,
      params.reason ?? "write_frozen",
      Date.now(),
    );
}

function copyDirRecursive(
  srcDir: string,
  dstDir: string,
  options?: { readonlyFiles?: boolean },
): Array<{ relPath: string; sha256: string; byteSize: number }> {
  const entries: Array<{ relPath: string; sha256: string; byteSize: number }> = [];
  fs.mkdirSync(dstDir, { recursive: true });
  if (!fs.existsSync(srcDir)) return entries;

  const walk = (curr: string) => {
    for (const item of fs.readdirSync(curr, { withFileTypes: true })) {
      const fullSrc = path.join(curr, item.name);
      const rel = path.relative(srcDir, fullSrc).replace(/\\/g, "/");
      const fullDst = path.join(dstDir, rel);
      if (item.isDirectory()) {
        fs.mkdirSync(fullDst, { recursive: true });
        walk(fullSrc);
      } else if (item.isFile()) {
        const bytes = fs.readFileSync(fullSrc);
        writeFileDurableSync(fullDst, bytes, options?.readonlyFiles ? 0o444 : 0o644);
        entries.push({
          relPath: rel,
          sha256: sha256Hex(bytes),
          byteSize: bytes.byteLength,
        });
      }
    }
  };
  walk(srcDir);
  return entries;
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

function canonicalLegacyPath(relPath: string): string | null {
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (normalized.endsWith("/01-项目背景与边界.md")) {
    return normalized.replace(/\/01-项目背景与边界\.md$/, "/01-项目背景与能力边界.md");
  }
  if (normalized.endsWith("/03-涉及人员.md")) {
    return normalized.replace(/\/03-涉及人员\.md$/, "/03-涉及人员与口径红线.md");
  }
  if (normalized.endsWith("/03-涉及人员与红线.md")) {
    return normalized.replace(/\/03-涉及人员与红线\.md$/, "/03-涉及人员与口径红线.md");
  }
  return null;
}

function lineNumberAtOffset(content: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < content.length; i++) {
    if (content[i] === "\n") line += 1;
  }
  return line;
}

export async function migrateLegacyPair(params: {
  sourceDbPath: string;
  sourceVaultDir: string;
  targetDbPath: string;
  targetVaultDir: string;
  backupDir: string;
  migrationVersion?: string;
}): Promise<MigrationResult> {
  const version = params.migrationVersion ?? KV08_MIGRATION_VERSION;
  const absSourceDb = path.resolve(params.sourceDbPath);
  const absTargetDb = path.resolve(params.targetDbPath);
  const absSourceVault = path.resolve(params.sourceVaultDir);
  const absTargetVault = path.resolve(params.targetVaultDir);
  const absBackupDir = path.resolve(params.backupDir);

  if (fs.existsSync(absTargetDb)) {
    const checkDb = new Database(absTargetDb, { readonly: true });
    try {
      const hasTable = checkDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
        .get();
      if (hasTable) {
        const done = checkDb
          .prepare("SELECT status, summary_json FROM schema_migrations WHERE version = ?")
          .get(version) as { status: string; summary_json: string } | undefined;
        if (done?.status === "completed") {
          const parsed = JSON.parse(done.summary_json) as Partial<MigrationResult>;
          return {
            ok: true,
            idempotentSkip: true,
            version,
            backupDir: absBackupDir,
            backupManifestPath: path.join(absBackupDir, "migration-manifest.json"),
            projectsCount: parsed.projectsCount ?? 0,
            materialsMigrated: parsed.materialsMigrated ?? 0,
            historicalExtractsCreated: parsed.historicalExtractsCreated ?? 0,
            pathAliasesCreated: parsed.pathAliasesCreated ?? 0,
            conflictsDetected: parsed.conflictsDetected ?? 0,
            excerptsMarked: parsed.excerptsMarked ?? 0,
            factsMigratedVerified: parsed.factsMigratedVerified ?? 0,
            factsDowngradedPending: parsed.factsDowngradedPending ?? 0,
            readCursorsCreated: parsed.readCursorsCreated ?? 0,
            indexGeneration: parsed.indexGeneration ?? 0,
          };
        }
      }
    } finally {
      checkDb.close();
    }
  }

  fs.mkdirSync(absBackupDir, { recursive: true });
  const backupDbPath = path.join(absBackupDir, "legacy-snapshot.db");
  const backupVaultDir = path.join(absBackupDir, "legacy-vault");
  const manifestPath = path.join(absBackupDir, "migration-manifest.json");

  const srcDb = new Database(absSourceDb, { readonly: true });
  try {
    await srcDb.backup(backupDbPath);
  } finally {
    srcDb.close();
  }
  fs.chmodSync(backupDbPath, 0o444);
  const backupVaultEntries = copyDirRecursive(absSourceVault, backupVaultDir, {
    readonlyFiles: true,
  });
  const backupDbBytes = fs.readFileSync(backupDbPath);
  const manifestPayload = {
    version,
    createdAt: Date.now(),
    sourceDbPath: absSourceDb,
    sourceVaultDir: absSourceVault,
    backupDbSha256: sha256Hex(backupDbBytes),
    backupDbSize: backupDbBytes.byteLength,
    vaultFiles: backupVaultEntries,
  };
  writeFileDurableSync(manifestPath, JSON.stringify(manifestPayload, null, 2), 0o444);

  if (absTargetDb !== absSourceDb) {
    fs.mkdirSync(path.dirname(absTargetDb), { recursive: true });
    if (fs.existsSync(absTargetDb)) {
      fs.chmodSync(absTargetDb, 0o644);
    }
    fs.copyFileSync(backupDbPath, absTargetDb);
    fs.chmodSync(absTargetDb, 0o644);
  }
  if (absTargetVault !== absSourceVault) {
    if (fs.existsSync(absTargetVault)) {
      makeTreeWritable(absTargetVault);
      fs.rmSync(absTargetVault, { recursive: true, force: true });
    }
    copyDirRecursive(backupVaultDir, absTargetVault, { readonlyFiles: false });
  }

  const targetDb = new Database(absTargetDb);
  targetDb.pragma("journal_mode = WAL");
  targetDb.pragma("foreign_keys = ON");

  try {
    ensureTablesOn(targetDb);
    const now = Date.now();

    targetDb
      .prepare(
        "INSERT OR REPLACE INTO schema_migrations (version, name, checkpoint_stage, checkpoint_json, status, summary_json, applied_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        version,
        "Legacy DB/Vault to Scheme C",
        "schema_ready",
        JSON.stringify({ backupManifestPath: manifestPath }),
        "running",
        JSON.stringify({}),
        now,
      );

    const projectRows = targetDb.prepare("SELECT * FROM projects").all() as Array<{
      id: string;
      code: string;
      name: string;
      owner_org: string;
    }>;
    const projectMap = new Map(projectRows.map((p) => [p.id, p]));

    const materialRows = targetDb.prepare("SELECT * FROM source_materials").all() as Array<{
      id: string;
      project_id: string;
      type: string;
      title: string;
      source_author: string;
      recorded_at: string;
      content: string;
    }>;
    let historicalExtractsCreated = 0;

    for (const mat of materialRows) {
      const existingRaw = targetDb
        .prepare("SELECT material_id FROM raw_materials WHERE material_id = ?")
        .get(mat.id);
      if (existingRaw) continue;
      const proj = projectMap.get(mat.project_id);
      if (!proj) continue;

      const normalized = normalizeTextWithCoordinateMap(mat.content, "text");
      const contentHash = sha256Hex(normalized.content);
      const hashConflict = targetDb
        .prepare("SELECT material_id FROM raw_materials WHERE project_id = ? AND content_hash = ?")
        .get(mat.project_id, contentHash) as { material_id: string } | undefined;
      if (hashConflict) {
        targetDb
          .prepare(
            "INSERT OR IGNORE INTO raw_material_sources (id, material_id, project_id, task_id, source_type, source_kind, file_name, source_author, mime_type, byte_size, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            `rms-leg-${sha256Hex(`${mat.id}:${hashConflict.material_id}`).slice(0, 12)}`,
            hashConflict.material_id,
            mat.project_id,
            null,
            "legacy_import",
            "legacy",
            `${mat.title}.txt`,
            mat.source_author || "历史材料",
            "text/plain; charset=utf-8",
            Buffer.byteLength(normalized.content, "utf8"),
            contentHash,
            now,
          );
        continue;
      }

      const folder = projectStorageFolder({ id: proj.id, code: proj.code });
      const safeId = mat.id.replace(/[^a-zA-Z0-9_-]/g, "");
      const rawPath = `${folder}/raw/${safeId}.raw.txt`;
      const rawAbs = path.resolve(absTargetVault, rawPath);
      const buf = Buffer.from(normalized.content, "utf8");
      writeFileDurableSync(rawAbs, buf, 0o444);

      targetDb
        .prepare(
          "INSERT INTO raw_materials (material_id, project_id, content_hash, raw_path, source_type, file_name, mime_type, byte_size, parse_version, coordinate_map, linked_task_id, readonly, is_historical_extract, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          mat.id,
          mat.project_id,
          contentHash,
          rawPath,
          "historical_extract",
          `${mat.title}.txt`,
          "text/plain; charset=utf-8",
          buf.byteLength,
          1,
          JSON.stringify(normalized.coordinateMap),
          null,
          1,
          1,
          now,
        );
      targetDb
        .prepare(
          "INSERT OR IGNORE INTO raw_material_sources (id, material_id, project_id, task_id, source_type, source_kind, file_name, source_author, mime_type, byte_size, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          `rms-leg-${sha256Hex(mat.id).slice(0, 12)}`,
          mat.id,
          mat.project_id,
          null,
          "historical_extract",
          "legacy",
          `${mat.title}.txt`,
          mat.source_author || "历史提取",
          "text/plain; charset=utf-8",
          buf.byteLength,
          contentHash,
          now,
        );
      historicalExtractsCreated += 1;
    }

    const noteRows = targetDb.prepare("SELECT * FROM vault_notes").all() as Array<{
      path: string;
      note_id: string | null;
      project_id: string | null;
      person_id: string | null;
      category: string;
      module_key: string | null;
      title: string;
      content: string;
      content_hash: string | null;
      tags: string;
      wikilinks: string;
      manual_override: number;
      version: number;
      updated_at: number;
    }>;
    let conflictsDetected = 0;
    let pathAliasesCreated = 0;

    for (const note of noteRows) {
      const dbNorm = normalizeRawText(note.content);
      const dbHash = sha256Hex(dbNorm);
      const diskAbs = path.resolve(absTargetVault, note.path);
      if (fs.existsSync(diskAbs)) {
        const diskNorm = normalizeRawText(fs.readFileSync(diskAbs, "utf8"));
        const diskHash = sha256Hex(diskNorm);
        if (diskHash !== dbHash) {
          const conflictId = `conf-${sha256Hex(`${note.path}:${dbHash}:${diskHash}`).slice(0, 12)}`;
          const conflictRelDir = path.posix.join("_conflicts", conflictId);
          const dbBakRel = path.posix.join(conflictRelDir, "db.md");
          const diskBakRel = path.posix.join(conflictRelDir, "disk.md");
          writeFileDurableSync(path.resolve(absTargetVault, dbBakRel), dbNorm, 0o444);
          writeFileDurableSync(path.resolve(absTargetVault, diskBakRel), diskNorm, 0o444);
          targetDb
            .prepare(
              "INSERT OR IGNORE INTO vault_migration_conflicts (id, project_id, note_path, legacy_path, db_content, db_hash, disk_content, disk_hash, db_backup_path, disk_backup_path, status, created_at, resolved_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
              conflictId,
              note.project_id,
              canonicalLegacyPath(note.path) ?? note.path,
              note.path,
              dbNorm,
              dbHash,
              diskNorm,
              diskHash,
              dbBakRel,
              diskBakRel,
              "pending",
              now,
              null,
            );
          conflictsDetected += 1;
        }
      }

      const nextHash = note.content_hash ?? dbHash;
      const nextNoteId = note.note_id ?? `note-${sha256Hex(note.path).slice(0, 12)}`;
      targetDb
        .prepare("UPDATE vault_notes SET note_id = ?, content_hash = ? WHERE path = ?")
        .run(nextNoteId, nextHash, note.path);

      const canonicalPath = canonicalLegacyPath(note.path);
      if (canonicalPath && canonicalPath !== note.path) {
        const existingCanonical = targetDb
          .prepare("SELECT path FROM vault_notes WHERE path = ?")
          .get(canonicalPath);
        if (!existingCanonical) {
          targetDb
            .prepare(
              "INSERT INTO vault_notes (path, note_id, project_id, person_id, category, module_key, title, content, content_hash, published_revision_id, release_file_path, frozen, tags, wikilinks, manual_override, version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            )
            .run(
              canonicalPath,
              nextNoteId,
              note.project_id,
              note.person_id,
              note.category,
              note.module_key,
              path.posix.basename(canonicalPath, ".md"),
              note.content,
              nextHash,
              null,
              null,
              0,
              note.tags,
              note.wikilinks,
              note.manual_override,
              note.version,
              note.updated_at,
            );
          writeFileDurableSync(path.resolve(absTargetVault, canonicalPath), note.content, 0o644);
        }
        targetDb
          .prepare(
            "INSERT OR REPLACE INTO vault_path_aliases (alias_path, canonical_path, project_id, created_at) VALUES (?, ?, ?, ?)",
          )
          .run(note.path, canonicalPath, note.project_id, now);
        pathAliasesCreated += 1;
      }
    }

    const excerptRes = targetDb
      .prepare("UPDATE vault_revisions SET excerpt_only = 1 WHERE revision_id IS NULL")
      .run();
    const excerptsMarked = excerptRes.changes;

    const latestRuns = targetDb
      .prepare(
        "SELECT project_id, vault_snapshot FROM agent_runs WHERE status = 'completed' AND vault_snapshot IS NOT NULL ORDER BY created_at DESC",
      )
      .all() as Array<{ project_id: string; vault_snapshot: string }>;
    const seenProjects = new Set<string>();
    let factsMigratedVerified = 0;
    let factsDowngradedPending = 0;

    for (const runRow of latestRuns) {
      if (seenProjects.has(runRow.project_id)) continue;
      seenProjects.add(runRow.project_id);
      let snap: KnowledgeVault | null = null;
      try {
        snap = JSON.parse(runRow.vault_snapshot) as KnowledgeVault;
      } catch {}
      if (!snap) continue;
      const projMats = materialRows.filter((m) => m.project_id === runRow.project_id);
      const matById = new Map(projMats.map((m) => [m.id, m]));

      const candidateItems: Array<{
        key: string;
        category: string;
        subject: string;
        predicate: string;
        value: string;
        title: string;
        statement: string;
        severity: string;
        evidence: Array<{ materialId: string; materialTitle: string; quote: string }>;
      }> = [];

      for (const c of snap.truthReconciliation.conflicts ?? []) {
        candidateItems.push({
          key: `conflict:${c.id}`,
          category: "conflict_ruling",
          subject: c.field,
          predicate: "ruling",
          value: c.newValue,
          title: c.field,
          statement: c.explanation || `${c.oldValue} -> ${c.newValue}`,
          severity: c.severity,
          evidence: c.evidence ?? [],
        });
      }
      for (const r of snap.stakeholderProtocol.communicationRedlines ?? []) {
        candidateItems.push({
          key: `redline:${r.id}`,
          category: "redline_rule",
          subject: r.targetAudience,
          predicate: "redline",
          value: r.rule,
          title: r.rule.slice(0, 40),
          statement: r.rule,
          severity: r.severity,
          evidence: r.evidence ?? [],
        });
      }

      for (const item of candidateItems) {
        const factId = `fact-mig-${sha256Hex(`${runRow.project_id}:${item.key}`).slice(0, 10)}`;
        const existingFact = targetDb
          .prepare("SELECT id FROM structured_facts WHERE id = ?")
          .get(factId);
        if (existingFact) continue;

        const anchors: AnchoredEvidenceLocation[] = [];
        const sources: FactSourceRecord[] = [
          {
            kind: "historical_card",
            sourceId: item.key,
            label: "历史知识卡迁移",
            recordedAt: now,
          },
        ];
        for (const ev of item.evidence) {
          const mat = matById.get(ev.materialId);
          if (!mat || !ev.quote.trim()) continue;
          const pos = mat.content.indexOf(ev.quote.trim());
          if (pos === -1) continue;
          anchors.push({
            materialId: mat.id,
            materialTitle: ev.materialTitle || mat.title,
            quote: ev.quote.trim(),
            matched: true,
            startOffset: pos,
            endOffset: pos + ev.quote.trim().length,
            lineStart: lineNumberAtOffset(mat.content, pos),
          });
        }
        const status = anchors.length > 0 ? "verified" : "pending";
        if (status === "verified") {
          factsMigratedVerified += 1;
        } else {
          factsDowngradedPending += 1;
        }
        targetDb
          .prepare(
            "INSERT INTO structured_facts (id, project_id, revision_id, category, subject, predicate, value, status, title, statement, severity, related_people, evidence_json, sources_json, valid_from, valid_until, supersedes_fact_id, superseded_by_fact_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            factId,
            runRow.project_id,
            "legacy-migrated",
            item.category,
            item.subject,
            item.predicate,
            item.value,
            status,
            item.title,
            item.statement,
            item.severity,
            JSON.stringify([]),
            JSON.stringify(anchors),
            JSON.stringify(sources),
            null,
            null,
            null,
            null,
            now,
          );
      }
    }

    const peopleRows = targetDb
      .prepare("SELECT id, linked_projects, has_unread_update FROM people_profiles")
      .all() as Array<{ id: string; linked_projects: string; has_unread_update: number }>;
    let readCursorsCreated = 0;
    for (const p of peopleRows) {
      let links: Array<{ projectId: string; isCrossProject?: boolean }> = [];
      try {
        links = JSON.parse(p.linked_projects) as typeof links;
      } catch {}
      for (const lp of links) {
        if (!projectMap.has(lp.projectId)) continue;
        const id = `cur-default-${lp.projectId}-${p.id}`;
        const res = targetDb
          .prepare(
            "INSERT OR IGNORE INTO person_read_cursors (id, user_id, project_id, person_id, last_read_revision_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(id, "local-user", lp.projectId, p.id, p.has_unread_update ? null : "legacy", now);
        readCursorsCreated += res.changes;
      }
    }

    const rebuildReport = rebuildDerivedIndexes({
      sqliteDb: targetDb,
      vaultDir: absTargetVault,
    });
    if (!rebuildReport.ok) {
      throw new Error(`迁移后影子索引重建失败：${rebuildReport.error ?? "未知错误"}`);
    }

    const result: MigrationResult = {
      ok: true,
      idempotentSkip: false,
      version,
      backupDir: absBackupDir,
      backupManifestPath: manifestPath,
      projectsCount: projectRows.length,
      materialsMigrated: materialRows.length,
      historicalExtractsCreated,
      pathAliasesCreated,
      conflictsDetected,
      excerptsMarked,
      factsMigratedVerified,
      factsDowngradedPending,
      readCursorsCreated,
      indexGeneration: rebuildReport.generation,
    };

    targetDb
      .prepare(
        "INSERT OR REPLACE INTO schema_migrations (version, name, checkpoint_stage, checkpoint_json, status, summary_json, applied_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        version,
        "Legacy DB/Vault to Scheme C",
        "completed",
        JSON.stringify({ backupManifestPath: manifestPath }),
        "completed",
        JSON.stringify(result),
        now,
      );

    return result;
  } finally {
    targetDb.close();
  }
}

export function verifyMigrationGate(params: {
  targetDbPath: string;
  targetVaultDir: string;
  migrationVersion?: string;
}): MigrationGateReport {
  const version = params.migrationVersion ?? KV08_MIGRATION_VERSION;
  const errors: string[] = [];
  const checkDb = new Database(path.resolve(params.targetDbPath), { readonly: true });
  try {
    const mig = checkDb
      .prepare("SELECT status FROM schema_migrations WHERE version = ?")
      .get(version) as { status: string } | undefined;
    const migrationCompleted = mig?.status === "completed";
    if (!migrationCompleted) errors.push(`迁移版本 ${version} 未处于 completed 状态`);

    const countOf = (sql: string): number =>
      (checkDb.prepare(sql).get() as { c: number } | undefined)?.c ?? 0;
    const projectsCount = countOf("SELECT count(*) AS c FROM projects");
    const materialsCount = countOf("SELECT count(*) AS c FROM source_materials");
    const rawMaterialsCount = countOf("SELECT count(*) AS c FROM raw_materials");
    const notesCount = countOf("SELECT count(*) AS c FROM vault_notes");
    const pathAliasCount = countOf("SELECT count(*) AS c FROM vault_path_aliases");
    const conflictsCount = countOf("SELECT count(*) AS c FROM vault_migration_conflicts");

    let indexGeneration = 0;
    const metaRow = checkDb
      .prepare("SELECT value_json FROM vault_index_meta WHERE key = 'active_generation'")
      .get() as { value_json: string } | undefined;
    if (metaRow) {
      const parsed = JSON.parse(metaRow.value_json) as { generation?: number };
      indexGeneration = parsed.generation ?? 0;
    }
    if (indexGeneration < 1) {
      errors.push("派生搜索索引代数未推进");
    }

    const mats = checkDb.prepare("SELECT id, project_id FROM source_materials").all() as Array<{
      id: string;
      project_id: string;
    }>;
    const matProj = new Map(mats.map((m) => [m.id, m.project_id]));
    const facts = checkDb
      .prepare("SELECT id, project_id, evidence_json FROM structured_facts")
      .all() as Array<{ id: string; project_id: string; evidence_json: string }>;
    let brokenCitationCount = 0;
    let crossProjectLeakCount = 0;
    for (const f of facts) {
      const anchors = JSON.parse(f.evidence_json) as Array<{ materialId: string }>;
      for (const a of anchors) {
        const owner = matProj.get(a.materialId);
        if (!owner) brokenCitationCount += 1;
        else if (owner !== f.project_id) crossProjectLeakCount += 1;
      }
    }
    if (brokenCitationCount > 0) errors.push(`发现 ${brokenCitationCount} 条断链引用`);
    if (crossProjectLeakCount > 0) errors.push(`发现 ${crossProjectLeakCount} 条跨项目引用泄露`);

    const aliases = checkDb
      .prepare("SELECT alias_path, canonical_path FROM vault_path_aliases")
      .all() as Array<{ alias_path: string; canonical_path: string }>;
    for (const al of aliases) {
      const exists = checkDb
        .prepare("SELECT path FROM vault_notes WHERE path = ?")
        .get(al.canonical_path);
      if (!exists) errors.push(`路径别名失效：${al.alias_path} -> ${al.canonical_path}`);
    }

    const vaultAbs = path.resolve(params.targetVaultDir);
    if (!fs.existsSync(vaultAbs)) {
      errors.push("目标 Vault 目录不存在");
    }

    return {
      ok: errors.length === 0,
      migrationCompleted,
      projectsCount,
      materialsCount,
      rawMaterialsCount,
      notesCount,
      pathAliasCount,
      conflictsCount,
      indexGeneration,
      brokenCitationCount,
      crossProjectLeakCount,
      errors,
    };
  } finally {
    checkDb.close();
  }
}

export function cutoverMigratedPair(params: {
  liveDbPath: string;
  liveVaultDir: string;
  migratedDbPath: string;
  migratedVaultDir: string;
  rollbackBackupDir: string;
}): { ok: true; rollbackDbPath: string; rollbackVaultDir: string } {
  const absLiveDb = path.resolve(params.liveDbPath);
  const absLiveVault = path.resolve(params.liveVaultDir);
  const absMigratedDb = path.resolve(params.migratedDbPath);
  const absMigratedVault = path.resolve(params.migratedVaultDir);
  const absRollbackDir = path.resolve(params.rollbackBackupDir);
  const rollbackDbPath = path.join(absRollbackDir, "live-before-cutover.db");
  const rollbackVaultDir = path.join(absRollbackDir, "live-before-cutover-vault");

  fs.mkdirSync(absRollbackDir, { recursive: true });
  if (fs.existsSync(absLiveDb)) {
    fs.copyFileSync(absLiveDb, rollbackDbPath);
    fs.chmodSync(rollbackDbPath, 0o444);
  }
  if (fs.existsSync(absLiveVault)) {
    copyDirRecursive(absLiveVault, rollbackVaultDir, { readonlyFiles: true });
    makeTreeWritable(absLiveVault);
    fs.rmSync(absLiveVault, { recursive: true, force: true });
  }

  for (const suffix of ["-wal", "-shm"]) {
    const wal = `${absLiveDb}${suffix}`;
    if (fs.existsSync(wal)) fs.rmSync(wal, { force: true });
    const migWal = `${absMigratedDb}${suffix}`;
    if (fs.existsSync(migWal)) fs.rmSync(migWal, { force: true });
  }

  fs.mkdirSync(path.dirname(absLiveDb), { recursive: true });
  fs.renameSync(absMigratedDb, absLiveDb);
  fsyncDirSync(path.dirname(absLiveDb));
  fs.mkdirSync(path.dirname(absLiveVault), { recursive: true });
  fs.renameSync(absMigratedVault, absLiveVault);
  fsyncDirSync(path.dirname(absLiveVault));

  const liveDb = new Database(absLiveDb);
  try {
    setVaultWriteFrozen(false, "cutover_completed", liveDb);
  } finally {
    liveDb.close();
  }

  return { ok: true, rollbackDbPath, rollbackVaultDir };
}

export function rollbackMigratedPair(params: {
  liveDbPath: string;
  liveVaultDir: string;
  rollbackDbPath: string;
  rollbackVaultDir: string;
  pendingReplayOutputPath: string;
}): { ok: true; replayCount: number; pendingReplayOutputPath: string } {
  const absLiveDb = path.resolve(params.liveDbPath);
  const absLiveVault = path.resolve(params.liveVaultDir);
  const absRollbackDb = path.resolve(params.rollbackDbPath);
  const absRollbackVault = path.resolve(params.rollbackVaultDir);
  const absReplayPath = path.resolve(params.pendingReplayOutputPath);

  let replayLogs: Array<Record<string, unknown>> = [];
  if (fs.existsSync(absLiveDb)) {
    const liveDb = new Database(absLiveDb);
    try {
      const hasFlags = liveDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='system_runtime_flags'",
        )
        .get();
      if (hasFlags) {
        setVaultWriteFrozen(true, "rollback_in_progress", liveDb);
      }
      const hasLogs = liveDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='migration_replay_logs'",
        )
        .get();
      if (hasLogs) {
        replayLogs = liveDb
          .prepare("SELECT * FROM migration_replay_logs ORDER BY created_at ASC")
          .all() as Array<Record<string, unknown>>;
      }
    } finally {
      liveDb.close();
    }
  }

  writeFileDurableSync(
    absReplayPath,
    JSON.stringify(
      {
        exportedAt: Date.now(),
        replayCount: replayLogs.length,
        entries: replayLogs,
      },
      null,
      2,
    ),
    0o644,
  );

  for (const suffix of ["-wal", "-shm"]) {
    const wal = `${absLiveDb}${suffix}`;
    if (fs.existsSync(wal)) fs.rmSync(wal, { force: true });
  }

  const postArchiveDb = `${absLiveDb}.rolled-back-${Date.now()}`;
  if (fs.existsSync(absLiveDb)) {
    fs.renameSync(absLiveDb, postArchiveDb);
  }
  fs.copyFileSync(absRollbackDb, absLiveDb);
  fs.chmodSync(absLiveDb, 0o644);
  fsyncDirSync(path.dirname(absLiveDb));

  if (fs.existsSync(absLiveVault)) {
    makeTreeWritable(absLiveVault);
    const postArchiveVault = `${absLiveVault}.rolled-back-${Date.now()}`;
    fs.renameSync(absLiveVault, postArchiveVault);
  }
  copyDirRecursive(absRollbackVault, absLiveVault, { readonlyFiles: false });
  fsyncDirSync(path.dirname(absLiveVault));

  return { ok: true, replayCount: replayLogs.length, pendingReplayOutputPath: absReplayPath };
}

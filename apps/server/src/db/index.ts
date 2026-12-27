import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.js";

const dbPath = path.resolve(process.cwd(), process.env.DATABASE_URL ?? "./data/cangting.db");
export const dbDir = path.dirname(dbPath);
fs.mkdirSync(dbDir, { recursive: true });

export function getVaultDir(): string {
  const dir = path.resolve(process.cwd(), process.env.VAULT_DIR ?? path.join(dbDir, "vault"));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export const sqlite: Database.Database = new Database(dbPath);
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

export const db = drizzle(sqlite, { schema });

function addColumnIfMissing(table: string, column: string, definition: string): void {
  const rows = sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!rows.some((r) => r.name === column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function ensureTables(): void {
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      scene_tag TEXT NOT NULL,
      owner_org TEXT NOT NULL,
      channel_org TEXT,
      sales_rep TEXT NOT NULL,
      company_background TEXT NOT NULL,
      current_stage TEXT NOT NULL,
      estimated_amount TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS source_materials (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      source_author TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      content TEXT NOT NULL,
      is_user_added INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS knowledge_cards (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      card_type TEXT NOT NULL,
      title TEXT NOT NULL,
      payload TEXT NOT NULL,
      change_status TEXT NOT NULL DEFAULT 'unchanged',
      change_summary TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      trigger_reason TEXT NOT NULL,
      model_name TEXT NOT NULL,
      trace_events TEXT NOT NULL,
      diff_summary TEXT NOT NULL,
      vault_snapshot TEXT,
      policy_violations_intercepted INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_notes (
      path TEXT PRIMARY KEY,
      note_id TEXT,
      project_id TEXT,
      person_id TEXT,
      category TEXT NOT NULL,
      module_key TEXT,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      content_hash TEXT,
      published_revision_id TEXT,
      release_file_path TEXT,
      frozen INTEGER NOT NULL DEFAULT 0,
      tags TEXT NOT NULL,
      wikilinks TEXT NOT NULL,
      manual_override INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_revisions (
      id TEXT PRIMARY KEY,
      revision_id TEXT,
      note_path TEXT NOT NULL,
      project_id TEXT,
      source TEXT NOT NULL,
      summary TEXT NOT NULL,
      content_hash TEXT,
      before_excerpt TEXT NOT NULL,
      after_excerpt TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS people_profiles (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      aliases TEXT NOT NULL,
      org TEXT NOT NULL,
      role_type TEXT NOT NULL,
      stance TEXT NOT NULL,
      core_concerns TEXT NOT NULL,
      redlines TEXT NOT NULL,
      must_not_mention TEXT NOT NULL,
      linked_projects TEXT NOT NULL,
      note_path TEXT NOT NULL,
      has_unread_update INTEGER NOT NULL DEFAULT 0,
      has_redline_alert INTEGER NOT NULL DEFAULT 0,
      unread_summary TEXT,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      mode TEXT NOT NULL,
      content TEXT NOT NULL,
      attachments TEXT NOT NULL,
      trace_events TEXT NOT NULL,
      updated_notes TEXT NOT NULL,
      affected_people TEXT NOT NULL,
      run_id TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS raw_materials (
      material_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      content_hash TEXT NOT NULL,
      raw_path TEXT NOT NULL,
      source_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      parse_version INTEGER NOT NULL DEFAULT 1,
      coordinate_map TEXT NOT NULL,
      linked_task_id TEXT,
      readonly INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS raw_materials_project_hash_idx
      ON raw_materials(project_id, content_hash);

    CREATE TABLE IF NOT EXISTS archive_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      idempotency_key TEXT,
      content_hash TEXT NOT NULL,
      material_id TEXT NOT NULL,
      user_message_id TEXT NOT NULL,
      assistant_message_id TEXT,
      status TEXT NOT NULL,
      stage_detail TEXT NOT NULL DEFAULT '',
      input_text TEXT NOT NULL,
      base_revision_id TEXT,
      published_revision_id TEXT,
      model_name TEXT,
      model_calls INTEGER NOT NULL DEFAULT 0,
      attempts INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      result_summary TEXT,
      lease_owner TEXT,
      lease_expires_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS archive_jobs_project_idem_idx
      ON archive_jobs(project_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS archive_jobs_project_hash_idx
      ON archive_jobs(project_id, content_hash);

    CREATE TABLE IF NOT EXISTS archive_job_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id TEXT NOT NULL REFERENCES archive_jobs(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS archive_job_events_task_seq_idx
      ON archive_job_events(task_id, seq);

    CREATE TABLE IF NOT EXISTS vault_publish_revisions (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id TEXT,
      parent_revision_id TEXT,
      status TEXT NOT NULL,
      stage_dir TEXT NOT NULL,
      release_dir TEXT NOT NULL,
      manifest_json TEXT NOT NULL,
      candidate_payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      committed_at INTEGER,
      notified_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS project_publish_pointers (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      current_revision_id TEXT NOT NULL REFERENCES vault_publish_revisions(id),
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS structured_facts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      revision_id TEXT NOT NULL,
      category TEXT NOT NULL,
      subject TEXT NOT NULL,
      predicate TEXT NOT NULL,
      value TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      statement TEXT NOT NULL,
      severity TEXT NOT NULL,
      related_people TEXT NOT NULL,
      evidence_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS structured_facts_project_rev_idx
      ON structured_facts(project_id, revision_id);

    CREATE TABLE IF NOT EXISTS person_project_memberships (
      id TEXT PRIMARY KEY,
      person_id TEXT NOT NULL REFERENCES people_profiles(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      role_type TEXT NOT NULL,
      relation_label TEXT NOT NULL,
      revision_id TEXT NOT NULL,
      has_unread_update INTEGER NOT NULL DEFAULT 0,
      unread_summary TEXT,
      has_redline_alert INTEGER NOT NULL DEFAULT 0,
      evidence_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS person_project_memberships_pair_idx
      ON person_project_memberships(person_id, project_id);
  `);

  addColumnIfMissing("vault_notes", "note_id", "TEXT");
  addColumnIfMissing("vault_notes", "module_key", "TEXT");
  addColumnIfMissing("vault_notes", "content_hash", "TEXT");
  addColumnIfMissing("vault_notes", "published_revision_id", "TEXT");
  addColumnIfMissing("vault_notes", "release_file_path", "TEXT");
  addColumnIfMissing("vault_notes", "frozen", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing("vault_revisions", "revision_id", "TEXT");
  addColumnIfMissing("vault_revisions", "content_hash", "TEXT");
}

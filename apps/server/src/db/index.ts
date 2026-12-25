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

const sqlite: Database.Database = new Database(dbPath);
sqlite.pragma("journal_mode = WAL");
sqlite.pragma("foreign_keys = ON");

export const db = drizzle(sqlite, { schema });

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
      project_id TEXT,
      person_id TEXT,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags TEXT NOT NULL,
      wikilinks TEXT NOT NULL,
      manual_override INTEGER NOT NULL DEFAULT 0,
      version INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_revisions (
      id TEXT PRIMARY KEY,
      note_path TEXT NOT NULL,
      project_id TEXT,
      source TEXT NOT NULL,
      summary TEXT NOT NULL,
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
  `);
}

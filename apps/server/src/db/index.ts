import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import * as schema from "./schema.js";

const dbPath = path.resolve(
  process.cwd(),
  process.env.DATABASE_URL ?? "./data/knowledge-vault/cangting.db",
);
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

function addColumnIfMissing(
  targetSqlite: Database.Database,
  table: string,
  column: string,
  definition: string,
): void {
  const rows = targetSqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{
    name: string;
  }>;
  if (!rows.some((r) => r.name === column)) {
    targetSqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function ensureTablesOn(targetSqlite: Database.Database): void {
  targetSqlite.exec(`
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

    CREATE TABLE IF NOT EXISTS contact_edits (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      member TEXT NOT NULL,
      role TEXT NOT NULL,
      version TEXT NOT NULL,
      actor TEXT NOT NULL,
      content TEXT NOT NULL,
      command TEXT NOT NULL UNIQUE
    );
    CREATE TABLE IF NOT EXISTS decision_chain_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      payload TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS decision_chain_reviews_project ON decision_chain_reviews(project_id, id);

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
      excerpt_only INTEGER NOT NULL DEFAULT 0,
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
      citations_json TEXT NOT NULL DEFAULT '[]',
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
      is_historical_extract INTEGER NOT NULL DEFAULT 0,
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
      material_ids_json TEXT NOT NULL DEFAULT '[]',
      supplement_note TEXT,
      user_message_id TEXT NOT NULL,
      assistant_message_id TEXT,
      status TEXT NOT NULL,
      stage_detail TEXT NOT NULL DEFAULT '',
      input_text TEXT NOT NULL,
      input_fingerprint TEXT,
      checkpoint_stage TEXT,
      checkpoint_data_json TEXT,
      tool_summary_json TEXT NOT NULL DEFAULT '[]',
      waiting_reason TEXT,
      next_run_at INTEGER,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      impact_plan_json TEXT,
      pending_confirmation_json TEXT,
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
      sources_json TEXT NOT NULL DEFAULT '[]',
      valid_from TEXT,
      valid_until TEXT,
      supersedes_fact_id TEXT,
      superseded_by_fact_id TEXT,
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

    CREATE TABLE IF NOT EXISTS raw_material_sources (
      id TEXT PRIMARY KEY,
      material_id TEXT NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      task_id TEXT,
      source_type TEXT NOT NULL,
      source_kind TEXT NOT NULL,
      file_name TEXT NOT NULL,
      source_author TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS raw_material_sources_proj_mat_idx
      ON raw_material_sources(project_id, material_id);

    CREATE TABLE IF NOT EXISTS archive_job_attachments (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES archive_jobs(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      ordinal INTEGER NOT NULL,
      source_kind TEXT NOT NULL,
      source_type TEXT NOT NULL,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      staging_path TEXT,
      content_hash TEXT,
      material_id TEXT,
      parsed_meta_json TEXT,
      status TEXT NOT NULL,
      char_count INTEGER NOT NULL DEFAULT 0,
      parse_version INTEGER NOT NULL DEFAULT 1,
      error_message TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS archive_job_attachments_task_idx
      ON archive_job_attachments(task_id, ordinal);

    CREATE TABLE IF NOT EXISTS archive_job_decisions (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      base_revision_id TEXT,
      decision TEXT NOT NULL,
      reason TEXT NOT NULL,
      targets_json TEXT NOT NULL,
      operator TEXT,
      user_action TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS archive_job_decisions_task_idx
      ON archive_job_decisions(project_id, task_id);

    CREATE TABLE IF NOT EXISTS vault_entity_aliases (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      entity_kind TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      alias TEXT NOT NULL,
      normalized_alias TEXT NOT NULL,
      source_revision_id TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS vault_entity_aliases_proj_norm_idx
      ON vault_entity_aliases(project_id, normalized_alias);

    CREATE TABLE IF NOT EXISTS vault_short_terms (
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
    CREATE INDEX IF NOT EXISTS vault_short_terms_proj_term_idx
      ON vault_short_terms(project_id, term);
    CREATE INDEX IF NOT EXISTS vault_short_terms_term_kind_idx
      ON vault_short_terms(term, target_kind);

    CREATE TABLE IF NOT EXISTS vault_backlinks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT,
      source_path TEXT NOT NULL,
      target_key TEXT NOT NULL,
      resolved_target_id TEXT,
      is_orphan INTEGER NOT NULL DEFAULT 0,
      source_revision_id TEXT
    );

    CREATE TABLE IF NOT EXISTS vault_index_meta (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      checkpoint_stage TEXT NOT NULL,
      checkpoint_json TEXT NOT NULL,
      status TEXT NOT NULL,
      summary_json TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_path_aliases (
      alias_path TEXT PRIMARY KEY,
      canonical_path TEXT NOT NULL,
      project_id TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vault_migration_conflicts (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      note_path TEXT NOT NULL,
      legacy_path TEXT NOT NULL,
      db_content TEXT NOT NULL,
      db_hash TEXT NOT NULL,
      disk_content TEXT NOT NULL,
      disk_hash TEXT NOT NULL,
      db_backup_path TEXT NOT NULL,
      disk_backup_path TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      resolved_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS person_read_cursors (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_id TEXT NOT NULL,
      person_id TEXT NOT NULL,
      last_read_revision_id TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS person_read_cursors_triple_idx
      ON person_read_cursors(user_id, project_id, person_id);

    CREATE TABLE IF NOT EXISTS system_runtime_flags (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS migration_replay_logs (
      id TEXT PRIMARY KEY,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      project_id TEXT,
      payload_digest TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      operator_id TEXT NOT NULL DEFAULT 'local-operator',
      title TEXT NOT NULL,
      default_project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      last_scope_json TEXT,
      audience TEXT NOT NULL DEFAULT 'internal',
      summary_text TEXT,
      summary_scope_key TEXT,
      is_legacy_readonly INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS conversations_operator_updated_idx
      ON conversations(operator_id, updated_at);

    CREATE TABLE IF NOT EXISTS conversation_turns (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL,
      operator_id TEXT NOT NULL DEFAULT 'local-operator',
      idempotency_key TEXT,
      mode TEXT NOT NULL,
      audience TEXT NOT NULL DEFAULT 'internal',
      page_json TEXT NOT NULL,
      scope_json TEXT NOT NULL,
      scope_ref TEXT NOT NULL,
      revision_vector_json TEXT NOT NULL DEFAULT '{}',
      user_message_id TEXT NOT NULL,
      assistant_message_id TEXT,
      status TEXT NOT NULL,
      answer_json TEXT,
      error_message TEXT,
      created_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS conversation_turns_conv_created_idx
      ON conversation_turns(conversation_id, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS conversation_turns_conv_idem_idx
      ON conversation_turns(conversation_id, idempotency_key);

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

    CREATE TABLE IF NOT EXISTS vault_note_blocks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      note_path TEXT NOT NULL,
      block_id TEXT NOT NULL,
      heading TEXT NOT NULL,
      content TEXT NOT NULL,
      block_hash TEXT NOT NULL,
      is_manual_locked INTEGER NOT NULL DEFAULT 0,
      locked_by TEXT,
      locked_reason TEXT,
      revision_id TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS vault_note_blocks_path_block_idx
      ON vault_note_blocks(note_path, block_id);
    CREATE INDEX IF NOT EXISTS vault_note_blocks_proj_idx
      ON vault_note_blocks(project_id, note_path);

    CREATE TABLE IF NOT EXISTS archive_plan_items (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES archive_jobs(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      group_id TEXT NOT NULL,
      item_kind TEXT NOT NULL,
      status TEXT NOT NULL,
      wait_reason TEXT,
      depends_on_item_ids_json TEXT NOT NULL DEFAULT '[]',
      target_note_paths_json TEXT NOT NULL DEFAULT '[]',
      target_block_ids_json TEXT NOT NULL DEFAULT '[]',
      base_revision_id TEXT,
      published_revision_id TEXT,
      block_hash TEXT,
      proposal_hash TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      before_value TEXT,
      after_value TEXT,
      payload_json TEXT NOT NULL,
      evidence_json TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS archive_plan_items_task_idx
      ON archive_plan_items(task_id, status);
    CREATE INDEX IF NOT EXISTS archive_plan_items_proj_status_idx
      ON archive_plan_items(project_id, status);

    CREATE VIRTUAL TABLE IF NOT EXISTS vault_search_fts USING fts5(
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

  addColumnIfMissing(targetSqlite, "vault_notes", "note_id", "TEXT");
  addColumnIfMissing(targetSqlite, "vault_notes", "module_key", "TEXT");
  addColumnIfMissing(targetSqlite, "vault_notes", "content_hash", "TEXT");
  addColumnIfMissing(targetSqlite, "vault_notes", "published_revision_id", "TEXT");
  addColumnIfMissing(targetSqlite, "vault_notes", "release_file_path", "TEXT");
  addColumnIfMissing(targetSqlite, "vault_notes", "frozen", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(targetSqlite, "vault_revisions", "revision_id", "TEXT");
  addColumnIfMissing(targetSqlite, "vault_revisions", "content_hash", "TEXT");
  addColumnIfMissing(targetSqlite, "vault_revisions", "excerpt_only", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing(
    targetSqlite,
    "chat_messages",
    "conversation_id",
    "TEXT NOT NULL DEFAULT 'default'",
  );
  addColumnIfMissing(
    targetSqlite,
    "archive_jobs",
    "conversation_id",
    "TEXT NOT NULL DEFAULT 'default'",
  );
  addColumnIfMissing(targetSqlite, "chat_messages", "citations_json", "TEXT NOT NULL DEFAULT '[]'");
  addColumnIfMissing(targetSqlite, "chat_messages", "turn_id", "TEXT");
  addColumnIfMissing(targetSqlite, "chat_messages", "scope_json", "TEXT");
  addColumnIfMissing(targetSqlite, "chat_messages", "answer_json", "TEXT");
  targetSqlite.exec(
    "CREATE INDEX IF NOT EXISTS chat_messages_conv_created_idx ON chat_messages(conversation_id, created_at)",
  );
  addColumnIfMissing(
    targetSqlite,
    "raw_materials",
    "is_historical_extract",
    "INTEGER NOT NULL DEFAULT 0",
  );
  addColumnIfMissing(
    targetSqlite,
    "archive_jobs",
    "material_ids_json",
    "TEXT NOT NULL DEFAULT '[]'",
  );
  addColumnIfMissing(targetSqlite, "archive_jobs", "supplement_note", "TEXT");
  addColumnIfMissing(targetSqlite, "archive_jobs", "input_fingerprint", "TEXT");
  addColumnIfMissing(targetSqlite, "archive_jobs", "checkpoint_stage", "TEXT");
  addColumnIfMissing(targetSqlite, "archive_jobs", "checkpoint_data_json", "TEXT");
  addColumnIfMissing(
    targetSqlite,
    "archive_jobs",
    "tool_summary_json",
    "TEXT NOT NULL DEFAULT '[]'",
  );
  addColumnIfMissing(targetSqlite, "archive_jobs", "waiting_reason", "TEXT");
  addColumnIfMissing(targetSqlite, "archive_jobs", "next_run_at", "INTEGER");
  addColumnIfMissing(targetSqlite, "archive_jobs", "max_attempts", "INTEGER NOT NULL DEFAULT 3");
  addColumnIfMissing(targetSqlite, "archive_jobs", "impact_plan_json", "TEXT");
  addColumnIfMissing(targetSqlite, "archive_jobs", "pending_confirmation_json", "TEXT");
  addColumnIfMissing(
    targetSqlite,
    "structured_facts",
    "sources_json",
    "TEXT NOT NULL DEFAULT '[]'",
  );
  addColumnIfMissing(targetSqlite, "structured_facts", "valid_from", "TEXT");
  addColumnIfMissing(targetSqlite, "structured_facts", "valid_until", "TEXT");
  addColumnIfMissing(targetSqlite, "structured_facts", "supersedes_fact_id", "TEXT");
  addColumnIfMissing(targetSqlite, "structured_facts", "superseded_by_fact_id", "TEXT");
}

export function ensureTables(): void {
  ensureTablesOn(sqlite);
}

CREATE TABLE `archive_job_attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`project_id` text NOT NULL,
	`ordinal` integer NOT NULL,
	`source_kind` text NOT NULL,
	`source_type` text NOT NULL,
	`file_name` text NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`staging_path` text,
	`content_hash` text,
	`material_id` text,
	`parsed_meta_json` text,
	`status` text NOT NULL,
	`char_count` integer DEFAULT 0 NOT NULL,
	`parse_version` integer DEFAULT 1 NOT NULL,
	`error_message` text,
	`retry_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `archive_jobs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `archive_job_attachments_task_idx` ON `archive_job_attachments` (`task_id`,`ordinal`);--> statement-breakpoint
CREATE TABLE `archive_job_decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`project_id` text NOT NULL,
	`base_revision_id` text,
	`decision` text NOT NULL,
	`reason` text NOT NULL,
	`targets_json` text NOT NULL,
	`operator` text,
	`user_action` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `archive_job_decisions_task_idx` ON `archive_job_decisions` (`project_id`,`task_id`);--> statement-breakpoint
CREATE TABLE `migration_replay_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`method` text NOT NULL,
	`path` text NOT NULL,
	`project_id` text,
	`payload_digest` text NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `person_read_cursors` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`project_id` text NOT NULL,
	`person_id` text NOT NULL,
	`last_read_revision_id` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `person_read_cursors_triple_idx` ON `person_read_cursors` (`user_id`,`project_id`,`person_id`);--> statement-breakpoint
CREATE TABLE `raw_material_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`material_id` text NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text,
	`source_type` text NOT NULL,
	`source_kind` text NOT NULL,
	`file_name` text NOT NULL,
	`source_author` text NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`content_hash` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `raw_material_sources_proj_mat_idx` ON `raw_material_sources` (`project_id`,`material_id`);--> statement-breakpoint
CREATE TABLE `schema_migrations` (
	`version` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`checkpoint_stage` text NOT NULL,
	`checkpoint_json` text NOT NULL,
	`status` text NOT NULL,
	`summary_json` text NOT NULL,
	`applied_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `system_runtime_flags` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vault_backlinks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` text,
	`source_path` text NOT NULL,
	`target_key` text NOT NULL,
	`resolved_target_id` text,
	`is_orphan` integer DEFAULT false NOT NULL,
	`source_revision_id` text
);
--> statement-breakpoint
CREATE TABLE `vault_entity_aliases` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`entity_kind` text NOT NULL,
	`entity_id` text NOT NULL,
	`alias` text NOT NULL,
	`normalized_alias` text NOT NULL,
	`source_revision_id` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `vault_entity_aliases_proj_norm_idx` ON `vault_entity_aliases` (`project_id`,`normalized_alias`);--> statement-breakpoint
CREATE TABLE `vault_index_meta` (
	`key` text PRIMARY KEY NOT NULL,
	`value_json` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vault_migration_conflicts` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text,
	`note_path` text NOT NULL,
	`legacy_path` text NOT NULL,
	`db_content` text NOT NULL,
	`db_hash` text NOT NULL,
	`disk_content` text NOT NULL,
	`disk_hash` text NOT NULL,
	`db_backup_path` text NOT NULL,
	`disk_backup_path` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`resolved_at` integer
);
--> statement-breakpoint
CREATE TABLE `vault_path_aliases` (
	`alias_path` text PRIMARY KEY NOT NULL,
	`canonical_path` text NOT NULL,
	`project_id` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vault_short_terms` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` text NOT NULL,
	`term` text NOT NULL,
	`target_kind` text NOT NULL,
	`target_id` text NOT NULL,
	`title` text NOT NULL,
	`line_start` integer DEFAULT 1 NOT NULL,
	`snippet` text NOT NULL,
	`weight` integer DEFAULT 1 NOT NULL,
	`source_revision_id` text
);
--> statement-breakpoint
CREATE INDEX `vault_short_terms_proj_term_idx` ON `vault_short_terms` (`project_id`,`term`);--> statement-breakpoint
CREATE INDEX `vault_short_terms_term_kind_idx` ON `vault_short_terms` (`term`,`target_kind`);--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `material_ids_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `supplement_note` text;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `input_fingerprint` text;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `checkpoint_stage` text;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `checkpoint_data_json` text;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `tool_summary_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `waiting_reason` text;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `next_run_at` integer;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `max_attempts` integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `impact_plan_json` text;--> statement-breakpoint
ALTER TABLE `archive_jobs` ADD `pending_confirmation_json` text;--> statement-breakpoint
ALTER TABLE `chat_messages` ADD `citations_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `raw_materials` ADD `is_historical_extract` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `structured_facts` ADD `sources_json` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `structured_facts` ADD `valid_from` text;--> statement-breakpoint
ALTER TABLE `structured_facts` ADD `valid_until` text;--> statement-breakpoint
ALTER TABLE `structured_facts` ADD `supersedes_fact_id` text;--> statement-breakpoint
ALTER TABLE `structured_facts` ADD `superseded_by_fact_id` text;--> statement-breakpoint
ALTER TABLE `vault_revisions` ADD `excerpt_only` integer DEFAULT false NOT NULL;
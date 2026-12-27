CREATE TABLE `archive_job_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` text NOT NULL,
	`seq` integer NOT NULL,
	`event_type` text NOT NULL,
	`payload` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `archive_jobs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `archive_job_events_task_seq_idx` ON `archive_job_events` (`task_id`,`seq`);--> statement-breakpoint
CREATE TABLE `archive_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`idempotency_key` text,
	`content_hash` text NOT NULL,
	`material_id` text NOT NULL,
	`user_message_id` text NOT NULL,
	`assistant_message_id` text,
	`status` text NOT NULL,
	`stage_detail` text DEFAULT '' NOT NULL,
	`input_text` text NOT NULL,
	`base_revision_id` text,
	`published_revision_id` text,
	`model_name` text,
	`model_calls` integer DEFAULT 0 NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error_message` text,
	`result_summary` text,
	`lease_owner` text,
	`lease_expires_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`completed_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `archive_jobs_project_idem_idx` ON `archive_jobs` (`project_id`,`idempotency_key`);--> statement-breakpoint
CREATE TABLE `chat_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`role` text NOT NULL,
	`mode` text NOT NULL,
	`content` text NOT NULL,
	`attachments` text NOT NULL,
	`trace_events` text NOT NULL,
	`updated_notes` text NOT NULL,
	`affected_people` text NOT NULL,
	`run_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `people_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`aliases` text NOT NULL,
	`org` text NOT NULL,
	`role_type` text NOT NULL,
	`stance` text NOT NULL,
	`core_concerns` text NOT NULL,
	`redlines` text NOT NULL,
	`must_not_mention` text NOT NULL,
	`linked_projects` text NOT NULL,
	`note_path` text NOT NULL,
	`has_unread_update` integer DEFAULT false NOT NULL,
	`has_redline_alert` integer DEFAULT false NOT NULL,
	`unread_summary` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `person_project_memberships` (
	`id` text PRIMARY KEY NOT NULL,
	`person_id` text NOT NULL,
	`project_id` text NOT NULL,
	`role_type` text NOT NULL,
	`relation_label` text NOT NULL,
	`revision_id` text NOT NULL,
	`has_unread_update` integer DEFAULT false NOT NULL,
	`unread_summary` text,
	`has_redline_alert` integer DEFAULT false NOT NULL,
	`evidence_json` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`person_id`) REFERENCES `people_profiles`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `person_project_memberships_pair_idx` ON `person_project_memberships` (`person_id`,`project_id`);--> statement-breakpoint
CREATE TABLE `project_publish_pointers` (
	`project_id` text PRIMARY KEY NOT NULL,
	`current_revision_id` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`current_revision_id`) REFERENCES `vault_publish_revisions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `raw_materials` (
	`material_id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`content_hash` text NOT NULL,
	`raw_path` text NOT NULL,
	`source_type` text NOT NULL,
	`file_name` text NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`parse_version` integer DEFAULT 1 NOT NULL,
	`coordinate_map` text NOT NULL,
	`linked_task_id` text,
	`readonly` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `raw_materials_project_hash_idx` ON `raw_materials` (`project_id`,`content_hash`);--> statement-breakpoint
CREATE TABLE `structured_facts` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`revision_id` text NOT NULL,
	`category` text NOT NULL,
	`subject` text NOT NULL,
	`predicate` text NOT NULL,
	`value` text NOT NULL,
	`status` text NOT NULL,
	`title` text NOT NULL,
	`statement` text NOT NULL,
	`severity` text NOT NULL,
	`related_people` text NOT NULL,
	`evidence_json` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `vault_notes` (
	`path` text PRIMARY KEY NOT NULL,
	`note_id` text,
	`project_id` text,
	`person_id` text,
	`category` text NOT NULL,
	`module_key` text,
	`title` text NOT NULL,
	`content` text NOT NULL,
	`content_hash` text,
	`published_revision_id` text,
	`release_file_path` text,
	`frozen` integer DEFAULT false NOT NULL,
	`tags` text NOT NULL,
	`wikilinks` text NOT NULL,
	`manual_override` integer DEFAULT false NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `vault_publish_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`task_id` text,
	`parent_revision_id` text,
	`status` text NOT NULL,
	`stage_dir` text NOT NULL,
	`release_dir` text NOT NULL,
	`manifest_json` text NOT NULL,
	`candidate_payload_json` text NOT NULL,
	`created_at` integer NOT NULL,
	`committed_at` integer,
	`notified_at` integer,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `vault_revisions` (
	`id` text PRIMARY KEY NOT NULL,
	`revision_id` text,
	`note_path` text NOT NULL,
	`project_id` text,
	`source` text NOT NULL,
	`summary` text NOT NULL,
	`content_hash` text,
	`before_excerpt` text NOT NULL,
	`after_excerpt` text NOT NULL,
	`created_at` integer NOT NULL
);

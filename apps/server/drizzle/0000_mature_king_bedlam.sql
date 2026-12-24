CREATE TABLE `agent_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`status` text NOT NULL,
	`trigger_reason` text NOT NULL,
	`model_name` text NOT NULL,
	`trace_events` text NOT NULL,
	`diff_summary` text NOT NULL,
	`vault_snapshot` text,
	`policy_violations_intercepted` integer DEFAULT 0 NOT NULL,
	`duration_ms` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `knowledge_cards` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`run_id` text NOT NULL,
	`card_type` text NOT NULL,
	`title` text NOT NULL,
	`payload` text NOT NULL,
	`change_status` text DEFAULT 'unchanged' NOT NULL,
	`change_summary` text,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`scene_tag` text NOT NULL,
	`owner_org` text NOT NULL,
	`channel_org` text,
	`sales_rep` text NOT NULL,
	`company_background` text NOT NULL,
	`current_stage` text NOT NULL,
	`estimated_amount` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `source_materials` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`source_author` text NOT NULL,
	`recorded_at` text NOT NULL,
	`content` text NOT NULL,
	`is_user_added` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE TABLE `activities` (
	`id` text PRIMARY KEY NOT NULL,
	`timestamp` text NOT NULL,
	`team` text NOT NULL,
	`person` text NOT NULL,
	`tool_source` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`minutes_spent` integer NOT NULL,
	`embedding` blob,
	`cluster_id` integer,
	FOREIGN KEY (`cluster_id`) REFERENCES `clusters`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "activities_tool_source_check" CHECK("activities"."tool_source" IN ('Jira', 'Slack', 'Google Sheets', 'Email')),
	CONSTRAINT "activities_minutes_spent_check" CHECK("activities"."minutes_spent" > 0)
);
--> statement-breakpoint
CREATE INDEX `activities_timestamp_idx` ON `activities` (`timestamp`);--> statement-breakpoint
CREATE INDEX `activities_team_idx` ON `activities` (`team`);--> statement-breakpoint
CREATE INDEX `activities_person_idx` ON `activities` (`person`);--> statement-breakpoint
CREATE INDEX `activities_tool_source_idx` ON `activities` (`tool_source`);--> statement-breakpoint
CREATE INDEX `activities_cluster_id_idx` ON `activities` (`cluster_id`);--> statement-breakpoint
CREATE TABLE `analysis_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`started_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`finished_at` text,
	`status` text DEFAULT 'running' NOT NULL,
	`params` text DEFAULT '{}' NOT NULL,
	CONSTRAINT "analysis_runs_status_check" CHECK("analysis_runs"."status" IN ('running', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE INDEX `analysis_runs_status_idx` ON `analysis_runs` (`status`);--> statement-breakpoint
CREATE INDEX `analysis_runs_started_at_idx` ON `analysis_runs` (`started_at`);--> statement-breakpoint
CREATE TABLE `automations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`cluster_id` integer NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`deployed_at` text,
	FOREIGN KEY (`cluster_id`) REFERENCES `clusters`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `automations_cluster_id_idx` ON `automations` (`cluster_id`);--> statement-breakpoint
CREATE INDEX `automations_enabled_idx` ON `automations` (`enabled`);--> statement-breakpoint
CREATE TABLE `clusters` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`label` text NOT NULL,
	`summary` text NOT NULL,
	`task_count` integer DEFAULT 0 NOT NULL,
	`total_minutes` integer DEFAULT 0 NOT NULL,
	`weekly_hours` real DEFAULT 0 NOT NULL,
	`ease_score` integer NOT NULL,
	`rationale` text NOT NULL,
	`status` text DEFAULT 'candidate' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`analysis_run_id` integer NOT NULL,
	FOREIGN KEY (`analysis_run_id`) REFERENCES `analysis_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "clusters_ease_score_check" CHECK("clusters"."ease_score" BETWEEN 1 AND 5),
	CONSTRAINT "clusters_status_check" CHECK("clusters"."status" IN ('candidate', 'automated', 'dismissed')),
	CONSTRAINT "clusters_task_count_check" CHECK("clusters"."task_count" >= 0),
	CONSTRAINT "clusters_total_minutes_check" CHECK("clusters"."total_minutes" >= 0),
	CONSTRAINT "clusters_weekly_hours_check" CHECK("clusters"."weekly_hours" >= 0)
);
--> statement-breakpoint
CREATE INDEX `clusters_analysis_run_id_idx` ON `clusters` (`analysis_run_id`);--> statement-breakpoint
CREATE INDEX `clusters_status_idx` ON `clusters` (`status`);--> statement-breakpoint
CREATE TABLE `opportunities` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`cluster_id` integer NOT NULL,
	`score` real NOT NULL,
	`rank` integer NOT NULL,
	`frequency_per_week` real NOT NULL,
	`avg_minutes` real NOT NULL,
	`estimated_weekly_savings_hours` real NOT NULL,
	FOREIGN KEY (`cluster_id`) REFERENCES `clusters`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "opportunities_rank_check" CHECK("opportunities"."rank" >= 1),
	CONSTRAINT "opportunities_frequency_per_week_check" CHECK("opportunities"."frequency_per_week" >= 0),
	CONSTRAINT "opportunities_avg_minutes_check" CHECK("opportunities"."avg_minutes" >= 0),
	CONSTRAINT "opportunities_estimated_weekly_savings_hours_check" CHECK("opportunities"."estimated_weekly_savings_hours" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `opportunities_cluster_id_uq` ON `opportunities` (`cluster_id`);--> statement-breakpoint
CREATE INDEX `opportunities_rank_idx` ON `opportunities` (`rank`);--> statement-breakpoint
CREATE INDEX `opportunities_score_idx` ON `opportunities` (`score`);--> statement-breakpoint
CREATE TABLE `roi_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`cluster_id` integer NOT NULL,
	`period` text NOT NULL,
	`week_start` text NOT NULL,
	`task_count` integer DEFAULT 0 NOT NULL,
	`total_minutes` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`cluster_id`) REFERENCES `clusters`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "roi_snapshots_period_check" CHECK("roi_snapshots"."period" IN ('before', 'after')),
	CONSTRAINT "roi_snapshots_task_count_check" CHECK("roi_snapshots"."task_count" >= 0),
	CONSTRAINT "roi_snapshots_total_minutes_check" CHECK("roi_snapshots"."total_minutes" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `roi_snapshots_cluster_id_period_week_start_uq` ON `roi_snapshots` (`cluster_id`,`period`,`week_start`);--> statement-breakpoint
CREATE INDEX `roi_snapshots_week_start_idx` ON `roi_snapshots` (`week_start`);--> statement-breakpoint
CREATE TABLE `webhook_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`source` text NOT NULL,
	`payload` text NOT NULL,
	`signature_valid` integer NOT NULL,
	`processed_at` text,
	`result` text
);
--> statement-breakpoint
CREATE INDEX `webhook_events_source_idx` ON `webhook_events` (`source`);--> statement-breakpoint
CREATE INDEX `webhook_events_processed_at_idx` ON `webhook_events` (`processed_at`);--> statement-breakpoint
CREATE INDEX `webhook_events_signature_valid_idx` ON `webhook_events` (`signature_valid`);
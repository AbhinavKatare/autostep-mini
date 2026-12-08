CREATE TABLE `connector_sync_states` (
	`connector` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'idle' NOT NULL,
	`last_synced_at` text,
	`last_error` text,
	`total_items_synced` integer DEFAULT 0 NOT NULL,
	`rate_limit_remaining` integer,
	`rate_limit_reset_at` text,
	`metadata` text DEFAULT '{}' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	CONSTRAINT "connector_sync_states_status_check" CHECK("connector_sync_states"."status" IN ('idle', 'syncing', 'ok', 'error')),
	CONSTRAINT "connector_sync_states_total_items_check" CHECK("connector_sync_states"."total_items_synced" >= 0)
);
--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_activities` (
	`id` text PRIMARY KEY NOT NULL,
	`timestamp` text NOT NULL,
	`team` text NOT NULL,
	`person` text NOT NULL,
	`tool_source` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`minutes_spent` integer NOT NULL,
	`minutes_estimated` integer DEFAULT false NOT NULL,
	`embedding` blob,
	`cluster_id` integer,
	FOREIGN KEY (`cluster_id`) REFERENCES `clusters`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "activities_tool_source_check" CHECK("__new_activities"."tool_source" IN ('Jira', 'Slack', 'Google Sheets', 'Email', 'GitHub')),
	CONSTRAINT "activities_minutes_spent_check" CHECK("__new_activities"."minutes_spent" > 0)
);
--> statement-breakpoint
INSERT INTO `__new_activities`("id", "timestamp", "team", "person", "tool_source", "title", "description", "minutes_spent", "minutes_estimated", "embedding", "cluster_id") SELECT "id", "timestamp", "team", "person", "tool_source", "title", "description", "minutes_spent", 0, "embedding", "cluster_id" FROM `activities`;--> statement-breakpoint
DROP TABLE `activities`;--> statement-breakpoint
ALTER TABLE `__new_activities` RENAME TO `activities`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `activities_timestamp_idx` ON `activities` (`timestamp`);--> statement-breakpoint
CREATE INDEX `activities_team_idx` ON `activities` (`team`);--> statement-breakpoint
CREATE INDEX `activities_person_idx` ON `activities` (`person`);--> statement-breakpoint
CREATE INDEX `activities_tool_source_idx` ON `activities` (`tool_source`);--> statement-breakpoint
CREATE INDEX `activities_cluster_id_idx` ON `activities` (`cluster_id`);
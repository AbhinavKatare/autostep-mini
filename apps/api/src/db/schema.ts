import { sql } from "drizzle-orm";
import {
  blob,
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex
} from "drizzle-orm/sqlite-core";

export const ANALYSIS_RUN_STATUSES = ["running", "completed", "failed"] as const;
export const CLUSTER_STATUSES = ["candidate", "automated", "dismissed"] as const;
export const TOOL_SOURCES = ["Jira", "Slack", "Google Sheets", "Email", "GitHub"] as const;
export const ROI_PERIODS = ["before", "after"] as const;
export const AUTOMATION_RUN_STATUSES = ["executed", "duplicate_skipped", "failed"] as const;

const NOW_ISO_UTC = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

export const analysisRuns = sqliteTable(
  "analysis_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    startedAt: text("started_at").notNull().default(NOW_ISO_UTC),
    finishedAt: text("finished_at"),
    status: text("status", { enum: ANALYSIS_RUN_STATUSES }).notNull().default("running"),
    params: text("params", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'`)
  },
  (t) => [
    index("analysis_runs_status_idx").on(t.status),
    index("analysis_runs_started_at_idx").on(t.startedAt),
    check("analysis_runs_status_check", sql`${t.status} IN ('running', 'completed', 'failed')`)
  ]
);

export const clusters = sqliteTable(
  "clusters",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    label: text("label").notNull(),
    summary: text("summary").notNull(),
    taskCount: integer("task_count").notNull().default(0),
    totalMinutes: integer("total_minutes").notNull().default(0),
    weeklyHours: real("weekly_hours").notNull().default(0),
    easeScore: integer("ease_score").notNull(),
    rationale: text("rationale").notNull(),
    status: text("status", { enum: CLUSTER_STATUSES }).notNull().default("candidate"),
    createdAt: text("created_at").notNull().default(NOW_ISO_UTC),
    analysisRunId: integer("analysis_run_id")
      .notNull()
      .references(() => analysisRuns.id, { onDelete: "cascade" })
  },
  (t) => [
    index("clusters_analysis_run_id_idx").on(t.analysisRunId),
    index("clusters_status_idx").on(t.status),
    check("clusters_ease_score_check", sql`${t.easeScore} BETWEEN 1 AND 5`),
    check("clusters_status_check", sql`${t.status} IN ('candidate', 'automated', 'dismissed')`),
    check("clusters_task_count_check", sql`${t.taskCount} >= 0`),
    check("clusters_total_minutes_check", sql`${t.totalMinutes} >= 0`),
    check("clusters_weekly_hours_check", sql`${t.weeklyHours} >= 0`)
  ]
);

export const activities = sqliteTable(
  "activities",
  {
    id: text("id").primaryKey(),
    timestamp: text("timestamp").notNull(),
    team: text("team").notNull(),
    person: text("person").notNull(),
    toolSource: text("tool_source", { enum: TOOL_SOURCES }).notNull(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    minutesSpent: integer("minutes_spent").notNull(),
    minutesEstimated: integer("minutes_estimated", { mode: "boolean" }).notNull().default(false),
    embedding: blob("embedding", { mode: "buffer" }),
    clusterId: integer("cluster_id").references(() => clusters.id, { onDelete: "set null" })
  },
  (t) => [
    index("activities_timestamp_idx").on(t.timestamp),
    index("activities_team_idx").on(t.team),
    index("activities_person_idx").on(t.person),
    index("activities_tool_source_idx").on(t.toolSource),
    index("activities_cluster_id_idx").on(t.clusterId),
    check(
      "activities_tool_source_check",
      sql`${t.toolSource} IN ('Jira', 'Slack', 'Google Sheets', 'Email', 'GitHub')`
    ),
    check("activities_minutes_spent_check", sql`${t.minutesSpent} > 0`)
  ]
);

export const CONNECTOR_SYNC_STATUSES = ["idle", "syncing", "ok", "error"] as const;
export type ConnectorSyncStatus = (typeof CONNECTOR_SYNC_STATUSES)[number];

export const connectorSyncStates = sqliteTable(
  "connector_sync_states",
  {
    connector: text("connector").primaryKey(),
    status: text("status", { enum: CONNECTOR_SYNC_STATUSES }).notNull().default("idle"),
    lastSyncedAt: text("last_synced_at"),
    lastError: text("last_error"),
    totalItemsSynced: integer("total_items_synced").notNull().default(0),
    rateLimitRemaining: integer("rate_limit_remaining"),
    rateLimitResetAt: text("rate_limit_reset_at"),
    metadata: text("metadata").notNull().default("{}"),
    updatedAt: text("updated_at")
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`)
  },
  (t) => [
    check(
      "connector_sync_states_status_check",
      sql`${t.status} IN ('idle', 'syncing', 'ok', 'error')`
    ),
    check("connector_sync_states_total_items_check", sql`${t.totalItemsSynced} >= 0`)
  ]
);

export type ConnectorSyncState = typeof connectorSyncStates.$inferSelect;
export type NewConnectorSyncState = typeof connectorSyncStates.$inferInsert;

export const opportunities = sqliteTable(
  "opportunities",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    clusterId: integer("cluster_id")
      .notNull()
      .references(() => clusters.id, { onDelete: "cascade" }),
    score: real("score").notNull(),
    rank: integer("rank").notNull(),
    frequencyPerWeek: real("frequency_per_week").notNull(),
    avgMinutes: real("avg_minutes").notNull(),
    estimatedWeeklySavingsHours: real("estimated_weekly_savings_hours").notNull()
  },
  (t) => [
    uniqueIndex("opportunities_cluster_id_uq").on(t.clusterId),
    index("opportunities_rank_idx").on(t.rank),
    index("opportunities_score_idx").on(t.score),
    check("opportunities_rank_check", sql`${t.rank} >= 1`),
    check("opportunities_frequency_per_week_check", sql`${t.frequencyPerWeek} >= 0`),
    check("opportunities_avg_minutes_check", sql`${t.avgMinutes} >= 0`),
    check(
      "opportunities_estimated_weekly_savings_hours_check",
      sql`${t.estimatedWeeklySavingsHours} >= 0`
    )
  ]
);

export const automations = sqliteTable(
  "automations",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    clusterId: integer("cluster_id")
      .notNull()
      .references(() => clusters.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").notNull(),
    config: text("config", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'`),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    deployedAt: text("deployed_at")
  },
  (t) => [
    index("automations_cluster_id_idx").on(t.clusterId),
    index("automations_enabled_idx").on(t.enabled)
  ]
);

export const webhookEvents = sqliteTable(
  "webhook_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    source: text("source").notNull(),
    deliveryId: text("delivery_id"),
    payload: text("payload", { mode: "json" }).$type<unknown>().notNull(),
    signatureValid: integer("signature_valid", { mode: "boolean" }).notNull(),
    processedAt: text("processed_at"),
    result: text("result", { mode: "json" }).$type<unknown>()
  },
  (t) => [
    index("webhook_events_source_idx").on(t.source),
    index("webhook_events_delivery_id_idx").on(t.deliveryId),
    index("webhook_events_processed_at_idx").on(t.processedAt),
    index("webhook_events_signature_valid_idx").on(t.signatureValid)
  ]
);

export const roiSnapshots = sqliteTable(
  "roi_snapshots",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    clusterId: integer("cluster_id")
      .notNull()
      .references(() => clusters.id, { onDelete: "cascade" }),
    period: text("period", { enum: ROI_PERIODS }).notNull(),
    weekStart: text("week_start").notNull(),
    taskCount: integer("task_count").notNull().default(0),
    totalMinutes: integer("total_minutes").notNull().default(0)
  },
  (t) => [
    uniqueIndex("roi_snapshots_cluster_id_period_week_start_uq").on(
      t.clusterId,
      t.period,
      t.weekStart
    ),
    index("roi_snapshots_week_start_idx").on(t.weekStart),
    check("roi_snapshots_period_check", sql`${t.period} IN ('before', 'after')`),
    check("roi_snapshots_task_count_check", sql`${t.taskCount} >= 0`),
    check("roi_snapshots_total_minutes_check", sql`${t.totalMinutes} >= 0`)
  ]
);

export const leads = sqliteTable(
  "leads",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    company: text("company").notNull(),
    phone: text("phone"),
    source: text("source").notNull().default("webform"),
    notes: text("notes"),
    externalId: text("external_id"),
    rawPayload: text("raw_payload", { mode: "json" }).$type<unknown>().notNull(),
    createdAt: text("created_at").notNull().default(NOW_ISO_UTC),
    updatedAt: text("updated_at").notNull().default(NOW_ISO_UTC)
  },
  (t) => [
    uniqueIndex("leads_email_uq").on(t.email),
    index("leads_created_at_idx").on(t.createdAt),
    index("leads_source_idx").on(t.source)
  ]
);

export const automationRuns = sqliteTable(
  "automation_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    automationId: integer("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    webhookEventId: integer("webhook_event_id").references(() => webhookEvents.id, {
      onDelete: "set null"
    }),
    leadId: integer("lead_id").references(() => leads.id, { onDelete: "set null" }),
    status: text("status", { enum: AUTOMATION_RUN_STATUSES }).notNull(),
    minutesSaved: real("minutes_saved").notNull().default(0),
    slackNotified: integer("slack_notified", { mode: "boolean" }).notNull().default(false),
    details: text("details", { mode: "json" })
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'`),
    ranAt: text("ran_at").notNull().default(NOW_ISO_UTC)
  },
  (t) => [
    index("automation_runs_automation_id_idx").on(t.automationId),
    index("automation_runs_status_idx").on(t.status),
    index("automation_runs_ran_at_idx").on(t.ranAt),
    check(
      "automation_runs_status_check",
      sql`${t.status} IN ('executed', 'duplicate_skipped', 'failed')`
    ),
    check("automation_runs_minutes_saved_check", sql`${t.minutesSaved} >= 0`)
  ]
);

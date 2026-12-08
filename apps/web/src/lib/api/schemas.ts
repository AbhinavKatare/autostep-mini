import { z } from "zod";

export const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string()
  })
});

export const HealthResponseSchema = z.object({
  status: z.literal("ok"),
  service: z.string(),
  version: z.string().optional(),
  timestamp: z.string(),
  uptimeSeconds: z.number().optional()
});

export const ImportSummarySchema = z.object({
  inserted: z.number().int(),
  skipped: z.number().int(),
  errors: z.array(
    z.object({
      row: z.number().int(),
      reason: z.string()
    })
  )
});

export const ActivityItemSchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  team: z.string(),
  person: z.string(),
  tool_source: z.string(),
  title: z.string(),
  description: z.string(),
  minutes_spent: z.number().int(),
  minutes_estimated: z.boolean().default(false),
  cluster_id: z.number().int().nullable()
});

export const ActivitiesPageSchema = z.object({
  items: z.array(ActivityItemSchema),
  total: z.number().int(),
  page: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int()
});

export const AnalysisStageSchema = z.enum([
  "queued",
  "embedding",
  "clustering",
  "saving",
  "labeling",
  "ranking",
  "completed",
  "failed"
]);

export const AnalysisProgressSchema = z.object({
  stage: AnalysisStageSchema,
  missingEmbeddingsTotal: z.number().int().default(0),
  newlyEmbeddedCount: z.number().int().default(0),
  eligibleActivitiesCount: z.number().int().default(0),
  clustersCreated: z.number().int().default(0),
  noiseCount: z.number().int().default(0),
  opportunitiesRanked: z.number().int().default(0),
  lowConfidence: z.boolean().optional(),
  lowConfidenceWarning: z.string().nullable().optional(),
  distanceThresholdUsed: z.number().optional(),
  minClusterSizeUsed: z.number().int().optional()
});

export const AnalysisRunSchema = z.object({
  id: z.number().int(),
  status: z.enum(["running", "completed", "failed"]),
  started_at: z.string(),
  finished_at: z.string().nullable(),
  params: z
    .object({
      progress: AnalysisProgressSchema.optional(),
      error: z.string().optional()
    })
    .passthrough()
});

export const AnalysisRunsListSchema = z.object({
  items: z.array(AnalysisRunSchema)
});

export const ScoreBreakdownSchema = z.object({
  frequency_per_week: z.number(),
  normalized_frequency: z.number(),
  frequency_denominator: z.number(),
  avg_minutes: z.number(),
  normalized_avg_minutes: z.number(),
  avg_minutes_denominator: z.number(),
  ease_score: z.number().int(),
  ease_weight: z.number(),
  automation_efficiency: z.number(),
  observation_weeks: z.number().int(),
  formula: z.string(),
  summary_reason: z.string()
});

export const ClusterSummarySchema = z.object({
  id: z.number().int(),
  label: z.string(),
  summary: z.string(),
  task_count: z.number().int(),
  total_minutes: z.number().int(),
  weekly_hours: z.number(),
  ease_score: z.number().int(),
  rationale: z.string(),
  status: z.string(),
  created_at: z.string(),
  analysis_run_id: z.number().int()
});

export const WeeklyFrequencyPointSchema = z.object({
  week_start: z.string(),
  count: z.number().int()
});

export const OpportunityItemSchema = z.object({
  id: z.number().int(),
  cluster_id: z.number().int(),
  rank: z.number().int(),
  score: z.number(),
  frequency_per_week: z.number(),
  avg_minutes: z.number(),
  estimated_weekly_savings_hours: z.number(),
  score_breakdown: ScoreBreakdownSchema,
  cluster: ClusterSummarySchema,
  tools_involved: z.array(z.string()).default([]),
  teams: z.array(z.string()).default([]),
  weekly_frequency: z.array(WeeklyFrequencyPointSchema).default([]),
  ease_rationale: z.string().optional(),
  suggested_automation: z.string().optional(),
  risks: z.array(z.string()).default([])
});

export const SampleActivitySchema = z.object({
  id: z.string(),
  timestamp: z.string(),
  team: z.string(),
  person: z.string(),
  tool_source: z.string(),
  title: z.string(),
  description: z.string(),
  minutes_spent: z.number().int(),
  minutes_estimated: z.boolean().default(false)
});

export const OpportunitiesListResponseSchema = z.object({
  items: z.array(OpportunityItemSchema),
  total: z.number().int()
});

export const OpportunityDetailResponseSchema = OpportunityItemSchema.extend({
  sample_activities: z.array(SampleActivitySchema)
});

export const RoiTimeSeriesPointSchema = z.object({
  week_start: z.string(),
  period: z.enum(["before", "after"]),
  task_count: z.number().int(),
  total_minutes: z.number().int(),
  hours: z.number(),
  automated_runs: z.number().int()
});

export const MetricDataSourceSchema = z.enum(["measured", "estimated"]);

export const ProvenanceNumberSchema = z.object({
  value: z.number().nullable(),
  data_source: MetricDataSourceSchema
});

export const RoiConfidenceSchema = z.object({
  level: z.enum(["none", "low", "medium", "high"]),
  reason: z.string(),
  measured_runs: z.number().int(),
  after_weeks_with_activity: z.number().int(),
  has_enough_after_data: z.boolean(),
  comparison_status: z.enum(["ready", "not_enough_data"]),
  comparison_label: z.string()
});

export const ClusterRoiReportSchema = z.object({
  cluster: z.object({
    id: z.number().int(),
    label: z.string(),
    summary: z.string(),
    status: z.string(),
    ease_score: z.number().int(),
    task_count: z.number().int(),
    weekly_hours: z.number()
  }),
  deployed_at: z.string().nullable(),
  automation: z
    .object({
      id: z.number().int(),
      name: z.string(),
      type: z.string(),
      enabled: z.boolean(),
      deployed_at: z.string().nullable()
    })
    .nullable(),
  confidence: RoiConfidenceSchema,
  metrics: z.object({
    before_weeks: z.number().int(),
    after_weeks: z.number().int(),
    after_weeks_with_activity: z.number().int(),
    before_weekly_hours: z.number(),
    after_weekly_hours: z.number(),
    weekly_hours_saved: z.number(),
    hours_saved: z.number(),
    reduction_pct: z.number(),
    annualized_hours_saved: z.number(),
    annualized_savings: z.number(),
    realized_value_saved: z.number(),
    build_cost: z.number(),
    roi: z.number(),
    automated_runs: z.number().int(),
    runs_per_week: z.number(),
    baseline_minutes_per_run: z.number(),
    executed_runs: z.number().int(),
    failed_runs: z.number().int(),
    success_rate: z.number(),
    avg_processing_time_ms: z.number().nullable(),
    has_enough_after_data: z.boolean(),
    comparison_status: z.enum(["ready", "not_enough_data"]),
    comparison_label: z.string(),
    data_sources: z.record(z.string(), MetricDataSourceSchema),
    numbers: z.record(z.string(), ProvenanceNumberSchema)
  }),
  time_series: z.array(RoiTimeSeriesPointSchema)
});

export const PortfolioRoiSummarySchema = z.object({
  total_clusters_automated: z.number().int(),
  total_hours_saved: z.number(),
  total_weekly_hours_saved: z.number(),
  avg_reduction_pct: z.number(),
  total_annualized_savings: z.number(),
  total_realized_value_saved: z.number(),
  total_build_cost: z.number(),
  portfolio_roi: z.number(),
  total_automated_runs: z.number().int(),
  runs_per_week: z.number(),
  success_rate: z.number(),
  avg_processing_time_ms: z.number().nullable(),
  confidence: RoiConfidenceSchema,
  data_sources: z.record(z.string(), MetricDataSourceSchema),
  numbers: z.record(z.string(), ProvenanceNumberSchema),
  config: z.object({
    hourly_rate: z.number(),
    build_hours: z.number()
  }),
  clusters: z.array(ClusterRoiReportSchema)
});

export const WebhookEventsResponseSchema = z.object({
  items: z.array(
    z.object({
      id: z.number().int(),
      source: z.string(),
      payload: z.unknown(),
      signature_valid: z.boolean(),
      processed_at: z.string().nullable(),
      result: z.unknown().nullable()
    })
  ),
  total: z.number().int()
});

export const AutomationRecordSchema = z.object({
  id: z.number().int(),
  cluster_id: z.number().int(),
  name: z.string(),
  type: z.string(),
  config: z.record(z.string(), z.unknown()),
  enabled: z.boolean(),
  deployed_at: z.string().nullable()
});

export const AutomationsListSchema = z.object({
  items: z.array(AutomationRecordSchema),
  total: z.number().int()
});

export const AutomationRunItemSchema = z.object({
  id: z.number().int(),
  automation_id: z.number().int(),
  webhook_event_id: z.number().int().nullable(),
  lead_id: z.number().int().nullable(),
  status: z.string(),
  minutes_saved: z.number(),
  slack_notified: z.boolean(),
  details: z.record(z.string(), z.unknown()),
  ran_at: z.string()
});

export const AutomationRunsListSchema = z.object({
  items: z.array(AutomationRunItemSchema),
  total: z.number().int()
});

export const LeadItemSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  name: z.string(),
  company: z.string(),
  phone: z.string().nullable(),
  source: z.string(),
  notes: z.string().nullable(),
  external_id: z.string().nullable(),
  created_at: z.string()
});

export const LeadsListSchema = z.object({
  items: z.array(LeadItemSchema),
  total: z.number().int()
});

export const DeployAutomationResponseSchema = z.object({
  automation: AutomationRecordSchema,
  baseline_minutes_per_run: z.number(),
  cluster: z.object({
    id: z.number().int(),
    label: z.string(),
    status: z.string(),
    task_count: z.number().int(),
    total_minutes: z.number().int(),
    weekly_hours: z.number()
  }),
  roi: ClusterRoiReportSchema
});

export const SimulateAfterDataResponseSchema = z.object({
  illustrative: z.boolean().optional(),
  data_source: z.string().optional(),
  warning: z.string().optional(),
  cluster_id: z.number().int(),
  automation_id: z.number().int(),
  deployed_at: z.string(),
  weeks_simulated: z.number().int(),
  simulated_activities_inserted: z.number().int(),
  simulated_webhook_runs_inserted: z.number().int(),
  roi: ClusterRoiReportSchema
});

export const SendTestWebhookResponseSchema = z.object({
  accepted: z.boolean(),
  event_id: z.number().int(),
  source: z.string(),
  signature_valid: z.boolean(),
  sample_lead: z.object({
    name: z.string(),
    email: z.string(),
    company: z.string(),
    source: z.string()
  })
});

export const DataQualityClusterItemSchema = z.object({
  id: z.number().int(),
  label: z.string(),
  status: z.string(),
  item_count: z.number().int(),
  total_minutes: z.number().int(),
  estimated_count: z.number().int(),
  estimated_share: z.number()
});

export const DataQualitySummarySchema = z.object({
  total_activities: z.number().int(),
  low_confidence_threshold: z.number().int(),
  low_confidence: z.boolean(),
  warning: z.string().nullable(),
  date_range: z.object({
    earliest: z.string().nullable(),
    latest: z.string().nullable(),
    span_days: z.number(),
    observation_weeks: z.number().int()
  }),
  estimated_minutes: z.object({
    estimated_count: z.number().int(),
    measured_count: z.number().int(),
    estimated_activity_share: z.number(),
    total_minutes: z.number().int(),
    estimated_minutes_total: z.number().int(),
    estimated_minutes_share: z.number()
  }),
  clustering: z.object({
    clustered_count: z.number().int(),
    unclustered_count: z.number().int(),
    cluster_count: z.number().int(),
    avg_items_per_cluster: z.number().nullable(),
    median_items_per_cluster: z.number().nullable(),
    min_items_per_cluster: z.number().int().nullable(),
    max_items_per_cluster: z.number().int().nullable(),
    clusters: z.array(DataQualityClusterItemSchema)
  }),
  by_source: z.array(
    z.object({
      tool_source: z.string(),
      count: z.number().int(),
      total_minutes: z.number().int(),
      estimated_count: z.number().int()
    })
  ),
  by_team: z.array(
    z.object({
      team: z.string(),
      count: z.number().int(),
      total_minutes: z.number().int(),
      estimated_count: z.number().int()
    })
  ),
  by_github_kind: z.object({
    issue: z.number().int(),
    pr: z.number().int(),
    review_comment: z.number().int(),
    commit: z.number().int()
  }),
  sample_data: z
    .object({
      sample_activities: z.number().int(),
      illustrative_activities: z.number().int(),
      present: z.boolean()
    })
    .default({ sample_activities: 0, illustrative_activities: 0, present: false })
});

export const GitHubConnectorStatusSchema = z.object({
  connector: z.literal("github"),
  configured: z.boolean(),
  token_configured: z.boolean(),
  repos: z.array(z.string()),
  status: z.enum(["idle", "syncing", "ok", "error"]),
  last_synced_at: z.string().nullable(),
  last_error: z.string().nullable(),
  total_items_synced: z.number().int(),
  rate_limit_remaining: z.number().int().nullable(),
  rate_limit_reset_at: z.string().nullable(),
  updated_at: z.string().nullable()
});

export const GitHubItemCountsSchema = z.object({
  issue: z.number().int(),
  pr: z.number().int(),
  review_comment: z.number().int(),
  commit: z.number().int(),
  total: z.number().int()
});

export const SettingsStatusSchema = z.object({
  github: GitHubConnectorStatusSchema.extend({
    item_counts: GitHubItemCountsSchema
  }),
  webhook: z.object({
    secret_configured: z.boolean(),
    github_secret_configured: z.boolean(),
    last_delivery: z
      .object({
        id: z.number().int(),
        source: z.string(),
        received_at: z.string().nullable(),
        signature_valid: z.boolean(),
        processed: z.boolean(),
        event: z.string().nullable()
      })
      .nullable()
  }),
  slack: z.object({
    configured: z.boolean()
  }),
  llm: z.object({
    configured: z.boolean(),
    model: z.string(),
    last_call: z
      .object({
        ok: z.boolean(),
        at: z.string()
      })
      .nullable()
  }),
  dry_run: z.boolean(),
  demo: z
    .object({
      recorded_mode: z.boolean(),
      fallback_enabled: z.boolean(),
      reasons: z.array(
        z.object({
          source: z.string(),
          detail: z.string(),
          at: z.string()
        })
      )
    })
    .default({ recorded_mode: false, fallback_enabled: true, reasons: [] })
});

export const SlackTestResponseSchema = z.object({
  sent: z.literal(true),
  message: z.string()
});

export const GitHubSyncResponseSchema = z.object({
  connector: z.literal("github"),
  synced_at: z.string(),
  since: z.string().nullable(),
  repositories: z.array(z.string()),
  fetched: z.number().int(),
  inserted: z.number().int(),
  skipped: z.number().int(),
  breakdown: z.array(
    z.object({
      repo: z.string(),
      issues: z.number().int(),
      pull_requests: z.number().int(),
      review_comments: z.number().int(),
      commits: z.number().int()
    })
  ),
  rate_limit: z.object({
    remaining: z.number().int().nullable(),
    reset_at: z.string().nullable()
  })
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
export type ImportSummary = z.infer<typeof ImportSummarySchema>;
export type ActivityItem = z.infer<typeof ActivityItemSchema>;
export type ActivitiesPage = z.infer<typeof ActivitiesPageSchema>;
export type AnalysisStage = z.infer<typeof AnalysisStageSchema>;
export type AnalysisProgress = z.infer<typeof AnalysisProgressSchema>;
export type AnalysisRun = z.infer<typeof AnalysisRunSchema>;
export type AnalysisRunsList = z.infer<typeof AnalysisRunsListSchema>;
export type OpportunityItem = z.infer<typeof OpportunityItemSchema>;
export type OpportunityDetail = z.infer<typeof OpportunityDetailResponseSchema>;
export type OpportunitiesListResponse = z.infer<typeof OpportunitiesListResponseSchema>;
export type ClusterRoiReport = z.infer<typeof ClusterRoiReportSchema>;
export type PortfolioRoiSummary = z.infer<typeof PortfolioRoiSummarySchema>;
export type WebhookEventsResponse = z.infer<typeof WebhookEventsResponseSchema>;
export type AutomationRecord = z.infer<typeof AutomationRecordSchema>;
export type AutomationRunItem = z.infer<typeof AutomationRunItemSchema>;
export type LeadItem = z.infer<typeof LeadItemSchema>;
export type DeployAutomationResponse = z.infer<typeof DeployAutomationResponseSchema>;
export type DataQualitySummary = z.infer<typeof DataQualitySummarySchema>;
export type GitHubConnectorStatus = z.infer<typeof GitHubConnectorStatusSchema>;
export type SettingsStatus = z.infer<typeof SettingsStatusSchema>;
export type SlackTestResponse = z.infer<typeof SlackTestResponseSchema>;
export type GitHubSyncResponse = z.infer<typeof GitHubSyncResponseSchema>;
export type SimulateAfterDataResponse = z.infer<typeof SimulateAfterDataResponseSchema>;
export type SendTestWebhookResponse = z.infer<typeof SendTestWebhookResponseSchema>;

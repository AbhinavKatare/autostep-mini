import { z } from "zod";
import type { Result } from "./result.js";

export type ToolBackendErrorKind =
  | "timeout"
  | "network"
  | "http_error"
  | "invalid_response"
  | "not_found"
  | "validation"
  | "internal";

export interface ToolBackendError {
  readonly kind: ToolBackendErrorKind;
  readonly message: string;
  readonly statusCode?: number;
  readonly apiCode?: string;
}

export function toolBackendErr(
  kind: ToolBackendErrorKind,
  message: string,
  extra?: { readonly statusCode?: number; readonly apiCode?: string }
): ToolBackendError {
  return {
    kind,
    message,
    ...(extra?.statusCode !== undefined ? { statusCode: extra.statusCode } : {}),
    ...(extra?.apiCode !== undefined ? { apiCode: extra.apiCode } : {})
  };
}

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
  tools_involved: z.array(z.string()).optional(),
  teams: z.array(z.string()).optional(),
  weekly_frequency: z.array(WeeklyFrequencyPointSchema).optional(),
  ease_rationale: z.string().optional(),
  suggested_automation: z.string().optional(),
  risks: z.array(z.string()).optional()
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
  minutes_estimated: z.boolean().optional()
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

export const SimilarTasksResponseSchema = z.object({
  query: z.string(),
  total: z.number().int(),
  items: z.array(
    z.object({
      activity_id: z.string(),
      title: z.string(),
      description: z.string(),
      team: z.string(),
      person: z.string(),
      tool_source: z.string(),
      timestamp: z.string(),
      minutes_spent: z.number().int(),
      minutes_estimated: z.boolean().optional(),
      cluster_id: z.number().int().nullable(),
      score: z.number()
    })
  )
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

export const RepoIssueItemSchema = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  state: z.string(),
  author: z.string(),
  labels: z.array(z.string()),
  comments_count: z.number().int().nonnegative(),
  created_at: z.string(),
  updated_at: z.string(),
  closed_at: z.string().nullable(),
  url: z.string()
});

export const RepoIssuesResponseSchema = z.object({
  repo: z.string(),
  state: z.enum(["open", "closed", "all"]),
  label: z.string().nullable(),
  total: z.number().int().nonnegative(),
  items: z.array(RepoIssueItemSchema)
});

export const RepoActivityHighlightSchema = z.object({
  kind: z.enum(["issue", "pull_request", "commit"]),
  ref: z.string(),
  title: z.string(),
  author: z.string(),
  state: z.string(),
  timestamp: z.string(),
  url: z.string().nullable()
});

export const RepoActivitySummaryResponseSchema = z.object({
  repo: z.string(),
  days: z.number().int().positive(),
  window_start: z.string(),
  window_end: z.string(),
  totals: z.object({
    issues_updated: z.number().int().nonnegative(),
    issues_opened: z.number().int().nonnegative(),
    issues_closed: z.number().int().nonnegative(),
    pull_requests_updated: z.number().int().nonnegative(),
    pull_requests_opened: z.number().int().nonnegative(),
    pull_requests_merged: z.number().int().nonnegative(),
    commits: z.number().int().nonnegative(),
    estimated_active_minutes: z.number().int().nonnegative(),
    unique_contributors: z.number().int().nonnegative()
  }),
  top_contributors: z.array(
    z.object({
      login: z.string(),
      items: z.number().int().positive()
    })
  ),
  top_labels: z.array(
    z.object({
      label: z.string(),
      count: z.number().int().positive()
    })
  ),
  recent_highlights: z.array(RepoActivityHighlightSchema),
  synced_db_context: z.object({
    activities_in_window: z.number().int().nonnegative(),
    top_clusters: z.array(
      z.object({
        cluster_id: z.number().int().positive(),
        label: z.string(),
        count: z.number().int().positive()
      })
    )
  })
});

export const TriageRunItemSchema = z.object({
  id: z.number().int().positive(),
  automation_id: z.number().int().positive(),
  webhook_event_id: z.number().int().positive().nullable(),
  status: z.enum(["executed", "duplicate_skipped", "failed"]),
  repository: z.string().nullable(),
  issue_number: z.number().int().positive().nullable(),
  category: z.string().nullable(),
  priority: z.string().nullable(),
  one_line_summary: z.string().nullable(),
  applied_labels: z.array(z.string()),
  skipped_unknown_labels: z.array(z.string()),
  comment_posted: z.boolean(),
  slack_notified: z.boolean(),
  dry_run: z.boolean(),
  duration_ms: z.number().nullable(),
  minutes_saved: z.number(),
  error: z.string().nullable(),
  reason: z.string().nullable(),
  ran_at: z.string()
});

export const TriageRunsResponseSchema = z.object({
  total: z.number().int().nonnegative(),
  summary: z.object({
    executed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    total_minutes_saved: z.number()
  }),
  items: z.array(TriageRunItemSchema)
});

export const RetriageIssueResponseSchema = z.object({
  repo: z.string(),
  issue_number: z.number().int().positive(),
  issue_title: z.string(),
  issue_url: z.string().nullable(),
  dry_run: z.boolean(),
  category: z.enum(["bug", "feature", "question", "docs"]),
  priority: z.enum(["low", "medium", "high"]),
  one_line_summary: z.string(),
  applied_labels: z.array(z.string()),
  skipped_unknown_labels: z.array(z.string()),
  comment_posted: z.boolean(),
  slack_notified: z.boolean(),
  minutes_saved: z.number(),
  duration_ms: z.number().int().nonnegative(),
  automation_run_id: z.number().int().positive().nullable()
});

export type OpportunityItem = z.infer<typeof OpportunityItemSchema>;
export type OpportunityDetail = z.infer<typeof OpportunityDetailResponseSchema>;
export type OpportunitiesListResponse = z.infer<typeof OpportunitiesListResponseSchema>;
export type ClusterRoiReport = z.infer<typeof ClusterRoiReportSchema>;
export type PortfolioRoiSummary = z.infer<typeof PortfolioRoiSummarySchema>;
export type SimilarTasksResponse = z.infer<typeof SimilarTasksResponseSchema>;
export type WebhookEventsResponse = z.infer<typeof WebhookEventsResponseSchema>;
export type RepoIssueItem = z.infer<typeof RepoIssueItemSchema>;
export type RepoIssuesResponse = z.infer<typeof RepoIssuesResponseSchema>;
export type RepoActivitySummaryResponse = z.infer<typeof RepoActivitySummaryResponseSchema>;
export type TriageRunItem = z.infer<typeof TriageRunItemSchema>;
export type TriageRunsResponse = z.infer<typeof TriageRunsResponseSchema>;
export type RetriageIssueResponse = z.infer<typeof RetriageIssueResponseSchema>;

export interface AutostepToolsBackend {
  listOpportunities(params?: {
    readonly team?: string;
    readonly limit?: number;
  }): Promise<Result<OpportunitiesListResponse, ToolBackendError>>;
  getOpportunityDetails(
    opportunityId: number
  ): Promise<Result<OpportunityDetail, ToolBackendError>>;
  getRoiSummary(): Promise<Result<PortfolioRoiSummary, ToolBackendError>>;
  getClusterRoi(clusterId: number): Promise<Result<ClusterRoiReport, ToolBackendError>>;
  searchSimilarTasks(params: {
    readonly query: string;
    readonly limit?: number;
  }): Promise<Result<SimilarTasksResponse, ToolBackendError>>;
  listRecentWebhookEvents(params?: {
    readonly limit?: number;
  }): Promise<Result<WebhookEventsResponse, ToolBackendError>>;
  listRepoIssues(params: {
    readonly repo: string;
    readonly state?: "open" | "closed" | "all";
    readonly label?: string;
    readonly limit?: number;
  }): Promise<Result<RepoIssuesResponse, ToolBackendError>>;
  summarizeRecentActivity(params: {
    readonly repo: string;
    readonly days: number;
  }): Promise<Result<RepoActivitySummaryResponse, ToolBackendError>>;
  getTriageRuns(params?: {
    readonly limit?: number;
  }): Promise<Result<TriageRunsResponse, ToolBackendError>>;
  retriageIssue(params: {
    readonly repo: string;
    readonly issue_number: number;
    readonly confirm: true;
  }): Promise<Result<RetriageIssueResponse, ToolBackendError>>;
}

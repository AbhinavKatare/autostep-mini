import { describe, expect, it } from "vitest";
import {
  err,
  executeSharedTool,
  ok,
  SHARED_TOOLS,
  toAnthropicTools,
  toOpenAiTools,
  toolBackendErr,
  type AutostepToolsBackend
} from "../index.js";

function createStubBackend(overrides: Partial<AutostepToolsBackend> = {}): AutostepToolsBackend {
  return {
    async listOpportunities() {
      return ok({
        items: [
          {
            id: 1,
            cluster_id: 10,
            rank: 1,
            score: 0.72,
            frequency_per_week: 5,
            avg_minutes: 60,
            estimated_weekly_savings_hours: 4,
            score_breakdown: {
              frequency_per_week: 5,
              normalized_frequency: 0.5,
              frequency_denominator: 10,
              avg_minutes: 60,
              normalized_avg_minutes: 0.67,
              avg_minutes_denominator: 90,
              ease_score: 4,
              ease_weight: 0.8,
              automation_efficiency: 0.8,
              observation_weeks: 4,
              formula: "norm(freq) * norm(avg_min) * ease_weight",
              summary_reason: "High weekly repetition across Sales"
            },
            cluster: {
              id: 10,
              label: "CRM lead entry",
              summary: "Manual lead copying",
              task_count: 20,
              total_minutes: 1200,
              weekly_hours: 5,
              ease_score: 4,
              rationale: "Webhook API available",
              status: "candidate",
              created_at: "2026-10-01T00:00:00.000Z",
              analysis_run_id: 1
            }
          }
        ],
        total: 1
      });
    },
    async getOpportunityDetails(id) {
      if (id !== 1) {
        return err(toolBackendErr("not_found", `Opportunity ${id} not found`, { statusCode: 404 }));
      }
      return ok({
        id: 1,
        cluster_id: 10,
        rank: 1,
        score: 0.72,
        frequency_per_week: 5,
        avg_minutes: 60,
        estimated_weekly_savings_hours: 4,
        score_breakdown: {
          frequency_per_week: 5,
          normalized_frequency: 0.5,
          frequency_denominator: 10,
          avg_minutes: 60,
          normalized_avg_minutes: 0.67,
          avg_minutes_denominator: 90,
          ease_score: 4,
          ease_weight: 0.8,
          automation_efficiency: 0.8,
          observation_weeks: 4,
          formula: "norm(freq) * norm(avg_min) * ease_weight",
          summary_reason: "High weekly repetition across Sales"
        },
        cluster: {
          id: 10,
          label: "CRM lead entry",
          summary: "Manual lead copying",
          task_count: 20,
          total_minutes: 1200,
          weekly_hours: 5,
          ease_score: 4,
          rationale: "Webhook API available",
          status: "candidate",
          created_at: "2026-10-01T00:00:00.000Z",
          analysis_run_id: 1
        },
        sample_activities: []
      });
    },
    async getRoiSummary() {
      return ok({
        total_clusters_automated: 1,
        total_hours_saved: 12,
        total_weekly_hours_saved: 4,
        avg_reduction_pct: 80,
        total_annualized_savings: 15600,
        total_realized_value_saved: 900,
        total_build_cost: 600,
        portfolio_roi: 26,
        total_automated_runs: 12,
        runs_per_week: 4,
        success_rate: 1,
        avg_processing_time_ms: 140,
        confidence: {
          level: "medium",
          reason: "Based on 12 executed runs across 3 weeks.",
          measured_runs: 12,
          after_weeks_with_activity: 3,
          has_enough_after_data: true,
          comparison_status: "ready",
          comparison_label: "Before/after comparison active"
        },
        data_sources: {
          total_clusters_automated: "measured",
          total_hours_saved: "estimated",
          total_weekly_hours_saved: "estimated",
          avg_reduction_pct: "measured",
          total_annualized_savings: "estimated",
          total_realized_value_saved: "estimated",
          total_build_cost: "estimated",
          portfolio_roi: "estimated",
          total_automated_runs: "measured",
          runs_per_week: "measured",
          success_rate: "measured",
          avg_processing_time_ms: "measured"
        },
        numbers: {
          total_automated_runs: { value: 12, data_source: "measured" },
          runs_per_week: { value: 4, data_source: "measured" },
          portfolio_roi: { value: 26, data_source: "estimated" }
        },
        config: { hourly_rate: 75, build_hours: 8 },
        clusters: []
      });
    },
    async getClusterRoi(clusterId) {
      return err(
        toolBackendErr("not_found", `Cluster ${clusterId} not found`, { statusCode: 404 })
      );
    },
    async searchSimilarTasks({ query }) {
      return ok({ query, total: 0, items: [] });
    },
    async listRecentWebhookEvents() {
      return ok({ items: [], total: 0 });
    },
    async listRepoIssues({ repo, state = "open" }) {
      return ok({ repo, state, label: null, total: 0, items: [] });
    },
    async summarizeRecentActivity({ repo, days }) {
      return ok({
        repo,
        days,
        window_start: "2026-11-27T00:00:00.000Z",
        window_end: "2026-12-04T00:00:00.000Z",
        totals: {
          issues_updated: 0,
          issues_opened: 0,
          issues_closed: 0,
          pull_requests_updated: 0,
          pull_requests_opened: 0,
          pull_requests_merged: 0,
          commits: 0,
          estimated_active_minutes: 0,
          unique_contributors: 0
        },
        top_contributors: [],
        top_labels: [],
        recent_highlights: [],
        synced_db_context: { activities_in_window: 0, top_clusters: [] }
      });
    },
    async getTriageRuns() {
      return ok({
        total: 0,
        summary: { executed: 0, failed: 0, skipped: 0, total_minutes_saved: 0 },
        items: []
      });
    },
    async retriageIssue({ repo, issue_number }) {
      return ok({
        repo,
        issue_number,
        issue_title: "Sample issue",
        issue_url: `https://github.com/${repo}/issues/${issue_number}`,
        dry_run: false,
        category: "bug",
        priority: "medium",
        one_line_summary: "Sample bug summary",
        applied_labels: ["bug"],
        skipped_unknown_labels: [],
        comment_posted: true,
        slack_notified: false,
        minutes_saved: 3,
        duration_ms: 42,
        automation_run_id: 1
      });
    },
    ...overrides
  };
}

describe("@autostep-mini/tools", () => {
  it("exports 10 canonical tools, enforces read-only annotations except retriage_issue, and derives JSON schemas", () => {
    expect(SHARED_TOOLS).toHaveLength(10);
    const readOnlyTools = SHARED_TOOLS.filter((t) => t.annotations.readOnlyHint);
    const writeTools = SHARED_TOOLS.filter((t) => !t.annotations.readOnlyHint);
    expect(readOnlyTools).toHaveLength(9);
    expect(writeTools.map((t) => t.name)).toEqual(["retriage_issue"]);

    const anthropicTools = toAnthropicTools();
    expect(anthropicTools).toHaveLength(9);
    expect(anthropicTools.map((t) => t.name)).toEqual(readOnlyTools.map((t) => t.name));

    const allAnthropicTools = toAnthropicTools({ includeWriteTools: true });
    expect(allAnthropicTools).toHaveLength(10);
    const retriageTool = allAnthropicTools.find((t) => t.name === "retriage_issue");
    expect(retriageTool?.input_schema).toMatchObject({
      type: "object",
      required: ["repo", "issue_number", "confirm"],
      additionalProperties: false,
      properties: {
        confirm: { type: "boolean", const: true }
      }
    });

    const estimateTool = anthropicTools.find((t) => t.name === "estimate_savings");
    expect(estimateTool).toBeDefined();
    expect(estimateTool?.input_schema).toMatchObject({
      type: "object",
      required: ["opportunity_id"],
      additionalProperties: false,
      properties: {
        opportunity_id: { type: "integer", exclusiveMinimum: 0 },
        hourly_rate: { type: "number", exclusiveMinimum: 0 },
        efficiency: { type: "number", exclusiveMinimum: 0, maximum: 1 }
      }
    });

    const candidatesTool = anthropicTools.find((t) => t.name === "find_automation_candidates");
    expect(candidatesTool?.input_schema.required).toBeUndefined();
    expect(candidatesTool?.input_schema.properties.limit).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 50,
      default: 10
    });

    const openAiTools = toOpenAiTools();
    expect(openAiTools).toHaveLength(9);
    expect(openAiTools.map((t) => t.function.name)).toEqual(readOnlyTools.map((t) => t.name));
    expect(openAiTools[0]?.type).toBe("function");
    expect(
      openAiTools.find((t) => t.function.name === "estimate_savings")?.function.parameters
    ).toMatchObject({
      type: "object",
      required: ["opportunity_id"],
      additionalProperties: false
    });
  });

  it("executes tools cleanly, enforces confirm: true on retriage_issue, and disables writes in read-only mode", async () => {
    const backend = createStubBackend();

    const estOk = await executeSharedTool(
      "estimate_savings",
      { opportunity_id: 1, hourly_rate: 100, efficiency: 0.5 },
      backend
    );
    expect(estOk.isError).toBe(false);
    expect(estOk.data.estimate).toMatchObject({
      weekly_hours_saved: 2.5,
      annual_savings_usd: 13000,
      estimated_roi_multiple: 16.25
    });

    const unconfirmed = await executeSharedTool(
      "retriage_issue",
      { repo: "acme/app", issue_number: 12, confirm: false },
      backend
    );
    expect(unconfirmed.isError).toBe(true);
    expect(unconfirmed.summary).toContain("confirm");

    const blockedInReadOnly = await executeSharedTool(
      "retriage_issue",
      { repo: "acme/app", issue_number: 12, confirm: true },
      backend,
      { allowWriteTools: false }
    );
    expect(blockedInReadOnly.isError).toBe(true);
    expect(blockedInReadOnly.summary).toContain("read-only");

    const confirmedOk = await executeSharedTool(
      "retriage_issue",
      { repo: "acme/app", issue_number: 12, confirm: true },
      backend
    );
    expect(confirmedOk.isError).toBe(false);
    expect(confirmedOk.data).toMatchObject({
      repo: "acme/app",
      issue_number: 12,
      category: "bug"
    });

    const unknownRes = await executeSharedTool("nonexistent_tool", {}, backend);
    expect(unknownRes.isError).toBe(true);
    expect(unknownRes.summary).toContain("Unknown tool");

    const invalidArgRes = await executeSharedTool(
      "estimate_savings",
      { opportunity_id: -5 },
      backend
    );
    expect(invalidArgRes.isError).toBe(true);
    expect(invalidArgRes.summary).toContain("opportunity_id");

    const notFoundRes = await executeSharedTool(
      "get_opportunity_details",
      { opportunity_id: 999 },
      backend
    );
    expect(notFoundRes.isError).toBe(true);
    expect(notFoundRes.data.error).toMatchObject({ kind: "not_found", status_code: 404 });
  });
});

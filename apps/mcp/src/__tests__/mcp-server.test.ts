import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createAutostepApiClient } from "../api-client.js";
import { createAutostepMcpServer } from "../server.js";

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function extractToolTextBlocks(result: unknown): string[] {
  if (
    typeof result !== "object" ||
    result === null ||
    !("content" in result) ||
    !Array.isArray((result as { readonly content: unknown }).content)
  ) {
    throw new Error("Expected array content on MCP tool result");
  }
  const { content } = result as { readonly content: unknown[] };
  return content.map((item) => {
    if (
      typeof item === "object" &&
      item !== null &&
      "text" in item &&
      typeof (item as { readonly text: unknown }).text === "string"
    ) {
      return (item as { readonly text: string }).text;
    }
    throw new Error("Expected text content block");
  });
}

function parseSecondBlockJson(result: unknown): Record<string, unknown> {
  const blocks = extractToolTextBlocks(result);
  const raw = blocks[1];
  if (raw === undefined) {
    throw new Error("Expected second JSON content block");
  }
  return JSON.parse(raw) as Record<string, unknown>;
}

const SAMPLE_OPPORTUNITY = {
  id: 1,
  cluster_id: 10,
  rank: 1,
  score: 0.45,
  frequency_per_week: 5,
  avg_minutes: 60,
  estimated_weekly_savings_hours: 4,
  score_breakdown: {
    frequency_per_week: 5,
    normalized_frequency: 0.5,
    frequency_denominator: 10,
    avg_minutes: 60,
    normalized_avg_minutes: 0.6667,
    avg_minutes_denominator: 90,
    ease_score: 5,
    ease_weight: 1.0,
    automation_efficiency: 0.8,
    observation_weeks: 12,
    formula: "normalize(frequency_per_week) * normalize(avg_minutes) * ease_weight(ease_score)",
    summary_reason:
      "5 tasks/wk × 60m avg × ease 5/5 (weight 1) → ~4 hrs/wk saved at 80% efficiency."
  },
  cluster: {
    id: 10,
    label: "Weekly sales report formatting",
    summary: "Sales reps manually reformat weekly pipeline tabs.",
    task_count: 60,
    total_minutes: 3600,
    weekly_hours: 5,
    ease_score: 5,
    rationale: "Deterministic sheet formatting",
    status: "candidate",
    created_at: "2026-12-01T00:00:00.000Z",
    analysis_run_id: 1
  }
};

describe("Autostep Mini MCP server", () => {
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (closers.length > 0) {
      const close = closers.pop();
      if (close) await close();
    }
  });

  async function connectTestPair(fetchImpl: typeof fetch): Promise<{
    readonly client: Client;
    readonly requestedUrls: string[];
    readonly requestedMethods: { readonly url: string; readonly method: string }[];
  }> {
    const requestedUrls: string[] = [];
    const requestedMethods: { readonly url: string; readonly method: string }[] = [];
    const wrappedFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      requestedUrls.push(url);
      requestedMethods.push({ url, method });
      return fetchImpl(input, init);
    };

    const apiClient = createAutostepApiClient({
      baseUrl: "http://127.0.0.1:4000",
      fetchImpl: wrappedFetch
    });

    const server = createAutostepMcpServer({
      name: "autostep-mini-mcp",
      version: "0.1.0",
      apiClient
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "vitest-mcp-client", version: "0.1.0" });

    await server.connect(serverTransport);
    await client.connect(clientTransport);

    closers.push(async () => {
      await client.close();
      await server.close();
    });

    return { client, requestedUrls, requestedMethods };
  }

  it("registers all 10 tools, enforces read-only vs retriage_issue confirm: true, and executes against API", async () => {
    const { client, requestedUrls, requestedMethods } = await connectTestPair(async (input) => {
      const url = String(input);
      if (url.includes("/api/v1/opportunities?")) {
        return jsonRes({ items: [SAMPLE_OPPORTUNITY], total: 1 });
      }
      if (url.endsWith("/api/v1/opportunities/1")) {
        return jsonRes({
          ...SAMPLE_OPPORTUNITY,
          sample_activities: [
            {
              id: "act_0001",
              timestamp: "2026-09-07T09:00:00.000Z",
              team: "Sales",
              person: "Maya Patel",
              tool_source: "Google Sheets",
              title: "Weekly sales report formatting",
              description: "Normalized currency columns",
              minutes_spent: 60
            }
          ]
        });
      }
      if (url.endsWith("/api/v1/roi/summary")) {
        return jsonRes({
          total_clusters_automated: 1,
          total_hours_saved: 16,
          total_weekly_hours_saved: 4,
          avg_reduction_pct: 80,
          total_annualized_savings: 15600,
          total_realized_value_saved: 1200,
          total_build_cost: 600,
          portfolio_roi: 26,
          total_automated_runs: 16,
          runs_per_week: 4,
          success_rate: 1,
          avg_processing_time_ms: 150,
          confidence: {
            level: "medium",
            reason: "Based on 16 executed runs across 4 weeks.",
            measured_runs: 16,
            after_weeks_with_activity: 4,
            has_enough_after_data: true,
            comparison_status: "ready",
            comparison_label: "Before/after comparison active"
          },
          data_sources: {
            total_automated_runs: "measured",
            runs_per_week: "measured",
            success_rate: "measured",
            avg_processing_time_ms: "measured",
            portfolio_roi: "estimated"
          },
          numbers: {
            total_automated_runs: { value: 16, data_source: "measured" },
            portfolio_roi: { value: 26, data_source: "estimated" }
          },
          config: { hourly_rate: 75, build_hours: 8 },
          clusters: []
        });
      }
      if (url.endsWith("/api/v1/roi/clusters/10")) {
        return jsonRes({
          cluster: {
            id: 10,
            label: "Weekly sales report formatting",
            summary: "Format pipeline tabs",
            status: "automated",
            ease_score: 5,
            task_count: 60,
            weekly_hours: 5
          },
          deployed_at: "2026-11-30T00:00:00.000Z",
          automation: {
            id: 1,
            name: "Sales Sheet Bot",
            type: "scheduled_script",
            enabled: true,
            deployed_at: "2026-11-30T00:00:00.000Z"
          },
          confidence: {
            level: "medium",
            reason: "Based on 16 executed runs across 4 weeks.",
            measured_runs: 16,
            after_weeks_with_activity: 4,
            has_enough_after_data: true,
            comparison_status: "ready",
            comparison_label: "Before/after comparison active"
          },
          metrics: {
            before_weeks: 12,
            after_weeks: 4,
            after_weeks_with_activity: 4,
            before_weekly_hours: 5,
            after_weekly_hours: 1,
            weekly_hours_saved: 4,
            hours_saved: 16,
            reduction_pct: 80,
            annualized_hours_saved: 208,
            annualized_savings: 15600,
            realized_value_saved: 1200,
            build_cost: 600,
            roi: 26,
            automated_runs: 16,
            runs_per_week: 4,
            baseline_minutes_per_run: 60,
            executed_runs: 16,
            failed_runs: 0,
            success_rate: 1,
            avg_processing_time_ms: 150,
            has_enough_after_data: true,
            comparison_status: "ready",
            comparison_label: "Before/after comparison active",
            data_sources: {
              automated_runs: "measured",
              runs_per_week: "measured",
              success_rate: "measured",
              roi: "estimated"
            },
            numbers: {
              automated_runs: { value: 16, data_source: "measured" },
              roi: { value: 26, data_source: "estimated" }
            }
          },
          time_series: []
        });
      }
      if (url.includes("/api/v1/activities/similar")) {
        return jsonRes({
          query: "copy leads from form to CRM",
          total: 1,
          items: [
            {
              activity_id: "act_0015",
              title: "Move webform leads into CRM",
              description: "Copied 12 leads",
              team: "Sales",
              person: "Noah Kim",
              tool_source: "Google Sheets",
              timestamp: "2026-09-08T10:00:00.000Z",
              minutes_spent: 25,
              cluster_id: 2,
              score: 0.94
            }
          ]
        });
      }
      if (url.includes("/api/v1/webhooks/events")) {
        return jsonRes({
          total: 1,
          items: [
            {
              id: 5,
              source: "slack",
              payload: { text: "PO approved" },
              signature_valid: true,
              processed_at: "2026-12-01T12:00:00.000Z",
              result: { status: "processed" }
            }
          ]
        });
      }
      if (url.includes("/api/v1/connectors/github/issues")) {
        return jsonRes({
          repo: "acme/billing-sync",
          state: "open",
          label: "bug",
          total: 1,
          items: [
            {
              number: 42,
              title: "Webhook signature check fails on empty body",
              state: "open",
              author: "alice",
              labels: ["bug"],
              comments_count: 2,
              created_at: "2026-12-02T10:00:00.000Z",
              updated_at: "2026-12-03T12:00:00.000Z",
              closed_at: null,
              url: "https://github.com/acme/billing-sync/issues/42"
            }
          ]
        });
      }
      if (url.includes("/api/v1/connectors/github/activity-summary")) {
        return jsonRes({
          repo: "acme/billing-sync",
          days: 7,
          window_start: "2026-11-27T12:00:00.000Z",
          window_end: "2026-12-04T12:00:00.000Z",
          totals: {
            issues_updated: 3,
            issues_opened: 2,
            issues_closed: 1,
            pull_requests_updated: 2,
            pull_requests_opened: 1,
            pull_requests_merged: 1,
            commits: 5,
            estimated_active_minutes: 135,
            unique_contributors: 3
          },
          top_contributors: [{ login: "alice", items: 6 }],
          top_labels: [{ label: "bug", count: 2 }],
          recent_highlights: [
            {
              kind: "issue",
              ref: "#42",
              title: "Webhook signature check fails",
              author: "alice",
              state: "open",
              timestamp: "2026-12-03T12:00:00.000Z",
              url: "https://github.com/acme/billing-sync/issues/42"
            }
          ],
          synced_db_context: {
            activities_in_window: 3,
            top_clusters: [{ cluster_id: 10, label: "Webhook failures", count: 3 }]
          }
        });
      }
      if (url.includes("/api/v1/automations/triage-runs")) {
        return jsonRes({
          total: 1,
          summary: { executed: 1, failed: 0, skipped: 0, total_minutes_saved: 3 },
          items: [
            {
              id: 7,
              automation_id: 2,
              webhook_event_id: 11,
              status: "executed",
              repository: "acme/billing-sync",
              issue_number: 42,
              category: "bug",
              priority: "high",
              one_line_summary: "Signature verification breaks when payload is empty.",
              applied_labels: ["bug"],
              skipped_unknown_labels: [],
              comment_posted: true,
              slack_notified: false,
              dry_run: false,
              duration_ms: 185,
              minutes_saved: 3,
              error: null,
              reason: null,
              ran_at: "2026-12-03T12:05:00.000Z"
            }
          ]
        });
      }
      if (url.endsWith("/api/v1/automations/retriage-issue")) {
        return jsonRes({
          repo: "acme/billing-sync",
          issue_number: 42,
          issue_title: "Webhook signature check fails on empty body",
          issue_url: "https://github.com/acme/billing-sync/issues/42",
          dry_run: false,
          category: "bug",
          priority: "high",
          one_line_summary: "Signature verification breaks when payload is empty.",
          applied_labels: ["bug"],
          skipped_unknown_labels: [],
          comment_posted: true,
          slack_notified: false,
          minutes_saved: 3,
          duration_ms: 190,
          automation_run_id: 8
        });
      }
      return jsonRes({ error: { code: "NOT_FOUND", message: "Unexpected URL" } }, 404);
    });

    const toolsList = await client.listTools();
    expect(toolsList.tools.map((t) => t.name).sort()).toEqual([
      "estimate_savings",
      "find_automation_candidates",
      "get_opportunity_details",
      "get_roi_report",
      "get_triage_runs",
      "list_recent_webhook_events",
      "list_repo_issues",
      "retriage_issue",
      "search_similar_tasks",
      "summarize_recent_activity"
    ]);
    for (const tool of toolsList.tools) {
      if (tool.name === "retriage_issue") {
        expect(tool.annotations?.readOnlyHint).toBe(false);
      } else {
        expect(tool.annotations?.readOnlyHint).toBe(true);
      }
    }

    // 1. find_automation_candidates
    const candidatesRes = await client.callTool({
      name: "find_automation_candidates",
      arguments: { team: "Sales", limit: 5 }
    });
    expect(candidatesRes.isError).toBeFalsy();
    expect(requestedUrls).toContain(
      "http://127.0.0.1:4000/api/v1/opportunities?team=Sales&limit=5"
    );
    const candidatesJson = parseSecondBlockJson(candidatesRes);
    expect(candidatesJson).toMatchObject({
      total: 1,
      candidates: [expect.objectContaining({ label: "Weekly sales report formatting" })]
    });

    // 2. get_opportunity_details
    const detailRes = await client.callTool({
      name: "get_opportunity_details",
      arguments: { opportunity_id: 1 }
    });
    expect(detailRes.isError).toBeFalsy();
    const detailJson = parseSecondBlockJson(detailRes);
    expect(detailJson).toMatchObject({
      sample_activities: [expect.objectContaining({ id: "act_0001" })]
    });

    // 3. estimate_savings (custom rate $100/hr, efficiency 0.5)
    const estimateRes = await client.callTool({
      name: "estimate_savings",
      arguments: { opportunity_id: 1, hourly_rate: 100, efficiency: 0.5 }
    });
    expect(estimateRes.isError).toBeFalsy();
    const estimateJson = parseSecondBlockJson(estimateRes);
    // 5 tasks/wk * 60m = 5h gross * 0.5 = 2.5h/wk saved -> 130h/yr * $100 = $13000/yr; build=8*100=$800 -> 16.25x
    expect(estimateJson).toMatchObject({
      estimate: {
        gross_weekly_hours: 5,
        weekly_hours_saved: 2.5,
        annual_hours_saved: 130,
        annual_savings_usd: 13000,
        build_cost_usd: 800,
        estimated_roi_multiple: 16.25
      }
    });

    // 4a. get_roi_report (portfolio)
    const portfolioRes = await client.callTool({
      name: "get_roi_report",
      arguments: {}
    });
    expect(portfolioRes.isError).toBeFalsy();
    const portfolioJson = parseSecondBlockJson(portfolioRes);
    expect(portfolioJson.portfolio_roi).toBe(26);

    // 4b. get_roi_report (cluster_id)
    const clusterRoiRes = await client.callTool({
      name: "get_roi_report",
      arguments: { cluster_id: 10 }
    });
    expect(clusterRoiRes.isError).toBeFalsy();
    const clusterRoiJson = parseSecondBlockJson(clusterRoiRes);
    expect(clusterRoiJson).toMatchObject({
      metrics: { reduction_pct: 80 }
    });

    // 5. search_similar_tasks
    const similarRes = await client.callTool({
      name: "search_similar_tasks",
      arguments: { query: "copy leads from form to CRM", limit: 3 }
    });
    expect(similarRes.isError).toBeFalsy();
    const similarJson = parseSecondBlockJson(similarRes);
    expect(similarJson).toMatchObject({
      matches: [expect.objectContaining({ activity_id: "act_0015" })]
    });

    // 6. list_recent_webhook_events
    const webhooksRes = await client.callTool({
      name: "list_recent_webhook_events",
      arguments: { limit: 10 }
    });
    expect(webhooksRes.isError).toBeFalsy();
    const webhooksJson = parseSecondBlockJson(webhooksRes);
    expect(webhooksJson).toMatchObject({
      events: [expect.objectContaining({ source: "slack" })]
    });

    // 7. list_repo_issues
    const issuesRes = await client.callTool({
      name: "list_repo_issues",
      arguments: { repo: "acme/billing-sync", state: "open", label: "bug", limit: 10 }
    });
    expect(issuesRes.isError).toBeFalsy();
    expect(requestedUrls).toContain(
      "http://127.0.0.1:4000/api/v1/connectors/github/issues?repo=acme%2Fbilling-sync&state=open&label=bug&limit=10"
    );
    const issuesJson = parseSecondBlockJson(issuesRes);
    expect(issuesJson).toMatchObject({
      repo: "acme/billing-sync",
      total: 1,
      items: [expect.objectContaining({ number: 42, author: "alice" })]
    });

    // 8. summarize_recent_activity
    const activityRes = await client.callTool({
      name: "summarize_recent_activity",
      arguments: { repo: "acme/billing-sync", days: 7 }
    });
    expect(activityRes.isError).toBeFalsy();
    expect(requestedUrls).toContain(
      "http://127.0.0.1:4000/api/v1/connectors/github/activity-summary?repo=acme%2Fbilling-sync&days=7"
    );
    const activityJson = parseSecondBlockJson(activityRes);
    expect(activityJson).toMatchObject({
      repo: "acme/billing-sync",
      days: 7,
      totals: { issues_updated: 3, commits: 5 }
    });

    // 9. get_triage_runs
    const triageRunsRes = await client.callTool({
      name: "get_triage_runs",
      arguments: { limit: 5 }
    });
    expect(triageRunsRes.isError).toBeFalsy();
    expect(requestedUrls).toContain("http://127.0.0.1:4000/api/v1/automations/triage-runs?limit=5");
    const triageRunsJson = parseSecondBlockJson(triageRunsRes);
    expect(triageRunsJson).toMatchObject({
      total: 1,
      summary: { executed: 1, total_minutes_saved: 3 },
      items: [expect.objectContaining({ issue_number: 42, category: "bug" })]
    });

    // 10a. retriage_issue requires confirm: true (must NOT call backend when missing/false)
    const callsBeforeBlocked = requestedMethods.length;
    const unconfirmedRetriage = await client.callTool({
      name: "retriage_issue",
      arguments: { repo: "acme/billing-sync", issue_number: 42, confirm: false }
    });
    expect(unconfirmedRetriage.isError).toBe(true);
    expect(requestedMethods.length).toBe(callsBeforeBlocked);

    // 10b. retriage_issue succeeds with confirm: true and sends POST
    const retriageRes = await client.callTool({
      name: "retriage_issue",
      arguments: { repo: "acme/billing-sync", issue_number: 42, confirm: true }
    });
    expect(retriageRes.isError).toBeFalsy();
    const retriageJson = parseSecondBlockJson(retriageRes);
    expect(retriageJson).toMatchObject({
      repo: "acme/billing-sync",
      issue_number: 42,
      category: "bug",
      comment_posted: true
    });

    // Verify all non-retriage requests used GET and only retriage-issue used POST
    expect(requestedMethods.filter((c) => c.method !== "GET").map((c) => c.url)).toEqual([
      "http://127.0.0.1:4000/api/v1/automations/retriage-issue"
    ]);
  });

  it("returns MCP tool errors cleanly (isError: true) without crashing on HTTP 404 or network failure", async () => {
    const { client } = await connectTestPair(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v1/opportunities/999")) {
        return jsonRes({ error: { code: "NOT_FOUND", message: "Opportunity 999 not found" } }, 404);
      }
      throw new Error("ECONNREFUSED 127.0.0.1:4000");
    });

    const notFoundCall = await client.callTool({
      name: "get_opportunity_details",
      arguments: { opportunity_id: 999 }
    });
    expect(notFoundCall.isError).toBe(true);
    expect(extractToolTextBlocks(notFoundCall)[0]).toContain("Opportunity 999 not found");

    const networkErrCall = await client.callTool({
      name: "list_recent_webhook_events",
      arguments: { limit: 5 }
    });
    expect(networkErrCall.isError).toBe(true);
    expect(extractToolTextBlocks(networkErrCall)[0]).toContain("ECONNREFUSED");

    // Server stays healthy after tool errors
    const toolsStillWork = await client.listTools();
    expect(toolsStillWork.tools.length).toBe(10);
  });
});

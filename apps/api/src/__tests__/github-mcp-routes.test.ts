import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { insertActivities } from "../db/repositories/activities.repo.js";
import { createAnalysisRun } from "../db/repositories/analysis-runs.repo.js";
import { insertAutomationRun } from "../db/repositories/automation-runs.repo.js";
import { createAutomation } from "../db/repositories/automations.repo.js";
import { insertClusters } from "../db/repositories/clusters.repo.js";
import { createTestDb, makeActivity } from "../db/repositories/__tests__/helpers.js";
import type { LlmClient } from "../llm/client.js";
import { err, ok } from "../result.js";
import { buildServer } from "../server.js";
import {
  GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE,
  type GitHubTriageClient
} from "../services/github-issue-triage.js";

function jsonHttpResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "x-ratelimit-remaining": "4990",
      ...headers
    }
  });
}

function makeMockLlm(): LlmClient {
  return {
    isConfigured: true,
    model: "llama-3.3-70b-versatile",
    async chatJson(messages, zodSchema) {
      const data = zodSchema.parse({
        category: "bug",
        priority: "high",
        one_line_summary: "CSV export corrupts multi-line quoted cells.",
        suggested_labels: ["Bug", "does-not-exist", "priority: high"]
      });
      return ok({
        data,
        retried: false,
        cached: false,
        model: "llama-3.3-70b-versatile",
        promptHash: `hash_${messages.length}`
      });
    },
    async chatWithTools() {
      return err(new Error("chatWithTools not used"));
    }
  };
}

describe("Live GitHub, triage-runs, and retriage-issue API endpoints", () => {
  const openDbs: DatabaseClient[] = [];
  const openApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (openApps.length > 0) {
      await openApps.pop()?.close();
    }
    while (openDbs.length > 0) {
      openDbs.pop()?.sqlite.close();
    }
  });

  function setupConfig(extra: Record<string, string> = {}) {
    const cfg = loadConfig({
      NODE_ENV: "test",
      GITHUB_TOKEN: "test-github-token-not-real",
      GITHUB_REPOS: "acme/billing-sync",
      ...extra
    });
    if (!cfg.ok) throw new Error(cfg.error);
    return cfg.value;
  }

  it("serves GET /api/v1/connectors/github/issues and GET /api/v1/connectors/github/activity-summary", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);

    const runRes = createAnalysisRun(dbClient.db, { source: "test" });
    if (!runRes.ok) throw runRes.error;
    const clusterRes = insertClusters(dbClient.db, [
      {
        label: "Billing webhook retries",
        summary: "Repeated debugging of billing webhook retries.",
        taskCount: 3,
        totalMinutes: 45,
        weeklyHours: 0.75,
        easeScore: 4,
        rationale: "Structured retry handling",
        status: "candidate",
        analysisRunId: runRes.value.id
      }
    ]);
    if (!clusterRes.ok) throw clusterRes.error;
    const clusterId = clusterRes.value[0]?.id;
    if (!clusterId) throw new Error("Expected cluster");

    const now = new Date();
    const recentIso = new Date(now.getTime() - 2 * 86_400_000).toISOString();
    const insertRes = insertActivities(dbClient.db, [
      makeActivity({
        id: "gh_issue_1",
        timestamp: recentIso,
        team: "acme/billing-sync",
        person: "alice",
        toolSource: "GitHub",
        title: "Fix retry idempotency",
        description: "Issue #11",
        minutesSpent: 15,
        minutesEstimated: true,
        clusterId
      })
    ]);
    if (!insertRes.ok) throw insertRes.error;

    const mockGitHubFetch: typeof fetch = async (input) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );
      if (url.pathname === "/repos/acme/billing-sync/issues") {
        return jsonHttpResponse([
          {
            id: 101,
            number: 11,
            title: "Retry idempotency key mismatch",
            state: "open",
            comments: 3,
            created_at: recentIso,
            updated_at: recentIso,
            closed_at: null,
            html_url: "https://github.com/acme/billing-sync/issues/11",
            user: { login: "alice" },
            labels: [{ name: "bug" }]
          },
          {
            id: 102,
            number: 12,
            title: "PR that GitHub /issues also returns",
            state: "open",
            comments: 1,
            created_at: recentIso,
            updated_at: recentIso,
            closed_at: null,
            pull_request: { url: "https://api.github.com/repos/acme/billing-sync/pulls/12" },
            user: { login: "bob" },
            labels: []
          }
        ]);
      }
      if (url.pathname === "/repos/acme/billing-sync/pulls") {
        return jsonHttpResponse([
          {
            id: 201,
            number: 12,
            title: "Normalize delivery ID header",
            state: "closed",
            created_at: recentIso,
            updated_at: recentIso,
            closed_at: recentIso,
            merged_at: recentIso,
            html_url: "https://github.com/acme/billing-sync/pull/12",
            user: { login: "bob" },
            labels: [{ name: "enhancement" }]
          }
        ]);
      }
      if (url.pathname === "/repos/acme/billing-sync/commits") {
        return jsonHttpResponse([
          {
            sha: "abcdef1234567890",
            html_url: "https://github.com/acme/billing-sync/commit/abcdef1234567890",
            author: { login: "alice" },
            commit: {
              message: "fix: normalize X-GitHub-Delivery case",
              author: { name: "Alice", date: recentIso }
            }
          }
        ]);
      }
      return jsonHttpResponse({ message: "Not Found" }, 404);
    };

    const serverRes = await buildServer({
      config: setupConfig(),
      dbClient,
      githubFetch: mockGitHubFetch
    });
    expect(serverRes.ok).toBe(true);
    if (!serverRes.ok) return;
    const app = serverRes.value;
    openApps.push(app);

    const issuesRes = await app.inject({
      method: "GET",
      url: "/api/v1/connectors/github/issues?repo=acme/billing-sync&state=open&label=bug&limit=10"
    });
    expect(issuesRes.statusCode).toBe(200);
    const issuesBody = issuesRes.json();
    expect(issuesBody).toMatchObject({
      repo: "acme/billing-sync",
      state: "open",
      label: "bug",
      total: 1,
      items: [
        expect.objectContaining({
          number: 11,
          title: "Retry idempotency key mismatch",
          author: "alice",
          labels: ["bug"],
          comments_count: 3
        })
      ]
    });

    const summaryRes = await app.inject({
      method: "GET",
      url: "/api/v1/connectors/github/activity-summary?repo=acme/billing-sync&days=7"
    });
    expect(summaryRes.statusCode).toBe(200);
    const summaryBody = summaryRes.json();
    expect(summaryBody).toMatchObject({
      repo: "acme/billing-sync",
      days: 7,
      totals: {
        issues_updated: 1,
        issues_opened: 1,
        pull_requests_updated: 1,
        pull_requests_merged: 1,
        commits: 1,
        unique_contributors: 2
      },
      synced_db_context: {
        activities_in_window: 1,
        top_clusters: [{ cluster_id: clusterId, label: "Billing webhook retries", count: 1 }]
      }
    });
    expect(summaryBody.totals.estimated_active_minutes).toBeGreaterThan(0);

    const badRepoRes = await app.inject({
      method: "GET",
      url: "/api/v1/connectors/github/issues?repo=invalid-repo"
    });
    expect(badRepoRes.statusCode).toBe(400);
  });

  it("filters GET /api/v1/automations/triage-runs and enforces confirm: true on POST /retriage-issue", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);

    const runRes = createAnalysisRun(dbClient.db, { source: "test" });
    if (!runRes.ok) throw runRes.error;
    const clusterRes = insertClusters(dbClient.db, [
      {
        label: "Issue triage automation",
        summary: "Classify and label opened issues.",
        taskCount: 10,
        totalMinutes: 30,
        weeklyHours: 0.5,
        easeScore: 5,
        rationale: "Groq + GitHub REST",
        status: "automated",
        analysisRunId: runRes.value.id
      }
    ]);
    if (!clusterRes.ok) throw clusterRes.error;
    const clusterId = clusterRes.value[0]?.id;
    if (!clusterId) throw new Error("Expected cluster");

    const crmAuto = createAutomation(dbClient.db, {
      clusterId,
      name: "CRM Lead Sync",
      type: "lead_form_to_crm",
      config: {},
      enabled: true,
      deployedAt: new Date().toISOString()
    });
    const triageAuto = createAutomation(dbClient.db, {
      clusterId,
      name: "GitHub Issue Triage",
      type: GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE,
      config: { minutes_saved_per_run: 3 },
      enabled: true,
      deployedAt: new Date().toISOString()
    });
    if (!crmAuto.ok || !triageAuto.ok) throw new Error("Failed creating test automations");

    insertAutomationRun(dbClient.db, {
      automationId: crmAuto.value.id,
      webhookEventId: null,
      leadId: null,
      status: "executed",
      minutesSaved: 10,
      slackNotified: false,
      details: { source: "crm" },
      ranAt: "2026-12-03T10:00:00.000Z"
    });
    insertAutomationRun(dbClient.db, {
      automationId: triageAuto.value.id,
      webhookEventId: null,
      leadId: null,
      status: "executed",
      minutesSaved: 3,
      slackNotified: true,
      details: {
        repository: "acme/billing-sync",
        issue_number: 42,
        category: "bug",
        priority: "high",
        one_line_summary: "Initial webhook triage summary",
        applied_labels: ["Bug"],
        skipped_unknown_labels: [],
        comment_posted: true,
        dry_run: false,
        duration_ms: 120
      },
      ranAt: "2026-12-03T11:00:00.000Z"
    });

    const addLabelsMock = vi.fn(async () => {});
    const createCommentMock = vi.fn(async () => {});
    const triageClient: GitHubTriageClient = {
      async getIssue({ issueNumber }) {
        if (issueNumber === 999) {
          const notFound = new Error("Issue not found") as Error & { status?: number };
          notFound.status = 404;
          throw notFound;
        }
        return {
          number: issueNumber,
          title: "CSV export corrupts multi-line cells",
          body: "Notes with newlines break columns.",
          htmlUrl: `https://github.com/acme/billing-sync/issues/${issueNumber}`,
          isPullRequest: issueNumber === 88
        };
      },
      async listRepoLabels() {
        return ["bug", "priority: high", "docs"];
      },
      addIssueLabels: addLabelsMock,
      createIssueComment: createCommentMock
    };

    const slackFetch: typeof fetch = async () => new Response("ok", { status: 200 });

    const serverRes = await buildServer({
      config: setupConfig({ SLACK_WEBHOOK_URL: "https://example.com/test-slack-webhook" }),
      dbClient,
      llmClient: makeMockLlm(),
      triageGitHubClient: triageClient,
      slackFetch
    });
    expect(serverRes.ok).toBe(true);
    if (!serverRes.ok) return;
    const app = serverRes.value;
    openApps.push(app);

    // 1. GET /triage-runs excludes non-triage CRM runs
    const runsRes = await app.inject({
      method: "GET",
      url: "/api/v1/automations/triage-runs?limit=10"
    });
    expect(runsRes.statusCode).toBe(200);
    expect(runsRes.json()).toMatchObject({
      total: 1,
      summary: { executed: 1, failed: 0, skipped: 0, total_minutes_saved: 3 },
      items: [
        expect.objectContaining({
          repository: "acme/billing-sync",
          issue_number: 42,
          category: "bug",
          applied_labels: ["Bug"],
          comment_posted: true,
          slack_notified: true
        })
      ]
    });

    // 2. POST /retriage-issue rejects confirm: false
    const deniedRes = await app.inject({
      method: "POST",
      url: "/api/v1/automations/retriage-issue",
      payload: {
        repo: "acme/billing-sync",
        issue_number: 42,
        confirm: false
      }
    });
    expect(deniedRes.statusCode).toBe(400);
    expect(addLabelsMock).not.toHaveBeenCalled();
    expect(createCommentMock).not.toHaveBeenCalled();

    // 3. POST /retriage-issue rejects pull requests and missing issues cleanly
    const prRes = await app.inject({
      method: "POST",
      url: "/api/v1/automations/retriage-issue",
      payload: {
        repo: "acme/billing-sync",
        issue_number: 88,
        confirm: true
      }
    });
    expect(prRes.statusCode).toBe(400);

    const notFoundRes = await app.inject({
      method: "POST",
      url: "/api/v1/automations/retriage-issue",
      payload: {
        repo: "acme/billing-sync",
        issue_number: 999,
        confirm: true
      }
    });
    expect(notFoundRes.statusCode).toBe(404);

    // 4. POST /retriage-issue succeeds with confirm: true and persists a new triage run
    const retriageRes = await app.inject({
      method: "POST",
      url: "/api/v1/automations/retriage-issue",
      payload: {
        repo: "acme/billing-sync",
        issue_number: 42,
        confirm: true
      }
    });
    expect(retriageRes.statusCode).toBe(200);
    expect(retriageRes.json()).toMatchObject({
      repo: "acme/billing-sync",
      issue_number: 42,
      dry_run: false,
      category: "bug",
      priority: "high",
      applied_labels: ["bug", "priority: high"],
      skipped_unknown_labels: ["does-not-exist"],
      comment_posted: true,
      slack_notified: true,
      minutes_saved: 3
    });
    expect(addLabelsMock).toHaveBeenCalledTimes(1);
    expect(createCommentMock).toHaveBeenCalledTimes(1);

    const afterRunsRes = await app.inject({
      method: "GET",
      url: "/api/v1/automations/triage-runs?limit=10"
    });
    expect(afterRunsRes.json().total).toBe(2);
    expect(afterRunsRes.json().summary.total_minutes_saved).toBe(6);
  });
});

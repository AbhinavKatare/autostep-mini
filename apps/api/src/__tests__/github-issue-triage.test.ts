import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { createAnalysisRun } from "../db/repositories/analysis-runs.repo.js";
import { listAutomationRuns } from "../db/repositories/automation-runs.repo.js";
import { insertClusters } from "../db/repositories/clusters.repo.js";
import { createTestDb } from "../db/repositories/__tests__/helpers.js";
import type { LlmClient } from "../llm/client.js";
import { err, ok } from "../result.js";
import { buildServer } from "../server.js";
import {
  AUTOSTEP_TRIAGE_COMMENT_MARKER,
  GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE,
  sanitizeTriageSummary,
  type GitHubTriageClient
} from "../services/github-issue-triage.js";
import { signGitHubWebhookPayload } from "../services/webhook-security.js";

const WEBHOOK_SECRET = "whsec_github_triage_test_secret";
const TEST_DEMO_CACHE_DIR = mkdtempSync(join(tmpdir(), "autostep-demo-cache-"));

function seedCluster(db: DatabaseClient["db"]): number {
  const runRes = createAnalysisRun(db, { source: "test" });
  if (!runRes.ok) throw new Error(runRes.error.message);

  const clustersRes = insertClusters(db, [
    {
      label: "Manual GitHub issue triage & labeling",
      summary: "Ops engineers manually read new GitHub issues, apply labels, and post to Slack.",
      taskCount: 20,
      totalMinutes: 60,
      weeklyHours: 1.0,
      easeScore: 5,
      rationale: "Groq classification + GitHub REST labels/comments + Slack notification",
      status: "candidate",
      analysisRunId: runRes.value.id
    }
  ]);
  if (!clustersRes.ok) throw new Error(clustersRes.error.message);
  const first = clustersRes.value[0];
  if (!first) throw new Error("Expected seeded cluster");
  return first.id;
}

function makeMockLlm(overrides: Partial<LlmClient> = {}): LlmClient {
  return {
    isConfigured: true,
    model: "llama-3.3-70b-versatile",
    async chatJson(messages, zodSchema) {
      const parsed = zodSchema.parse({
        category: "bug",
        priority: "high",
        one_line_summary: "CSV export drops quoted commas on multi-line customer notes.",
        suggested_labels: ["Bug", "nonexistent-label", "priority: high"]
      });
      return ok({
        data: parsed,
        retried: false,
        cached: false,
        model: "llama-3.3-70b-versatile",
        promptHash: `hash_${messages.length}`
      });
    },
    async chatWithTools() {
      return err(new Error("chatWithTools not used in triage tests"));
    },
    ...overrides
  };
}

function buildOpenedIssuePayload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    action: "opened",
    repository: { full_name: "acme/ops-automation" },
    sender: { login: "maya-patel", type: "User" },
    issue: {
      id: 4001,
      number: 112,
      title: "CSV export breaks when customer note contains commas",
      body: "Exported spreadsheet shifts columns whenever notes have embedded commas.",
      state: "open",
      html_url: "https://github.com/acme/ops-automation/issues/112",
      created_at: "2026-10-20T09:00:00Z",
      updated_at: "2026-10-20T09:00:00Z",
      closed_at: null,
      user: { login: "maya-patel", type: "User" },
      labels: []
    },
    ...overrides
  });
}

async function sendSignedGitHubWebhook(
  app: FastifyInstance,
  event: string,
  deliveryId: string,
  rawBody: string
) {
  return app.inject({
    method: "POST",
    url: "/api/v1/webhooks/github",
    headers: {
      "content-type": "application/json",
      "x-github-event": event,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": signGitHubWebhookPayload(WEBHOOK_SECRET, rawBody)
    },
    payload: rawBody
  });
}

describe("GitHub issue auto-triage webhook automation", () => {
  const openDbs: DatabaseClient[] = [];
  const openApps: FastifyInstance[] = [];

  afterEach(async () => {
    while (openApps.length > 0) {
      const app = openApps.pop();
      if (app) await app.close();
    }
    while (openDbs.length > 0) {
      openDbs.pop()?.sqlite.close();
    }
  });

  it("triages opened issue via Groq chatJson, adds only existing repo labels, posts comment & Slack, and logs automation_runs", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);
    const clusterId = seedCluster(dbClient.db);

    const listRepoLabels = vi.fn(async () => ["bug", "enhancement", "documentation"]);
    const listIssueComments = vi.fn(async () => []);
    const addIssueLabels = vi.fn(async () => undefined);
    const createIssueComment = vi.fn(async () => undefined);
    const mockGitHub: GitHubTriageClient = {
      listRepoLabels,
      listIssueComments,
      addIssueLabels,
      createIssueComment
    };

    const slackCalls: Array<{ url: string; text: string }> = [];
    const slackFetch: typeof fetch = async (input, init) => {
      const bodyObj = JSON.parse(String(init?.body ?? "{}")) as { text?: string };
      slackCalls.push({ url: String(input), text: bodyObj.text ?? "" });
      return new Response("ok", { status: 200 });
    };

    const chatJsonSpy = vi.fn();
    const baseLlm = makeMockLlm();
    const mockLlm = makeMockLlm({
      chatJson(messages, zodSchema, opts) {
        chatJsonSpy(messages);
        return baseLlm.chatJson(messages, zodSchema, opts);
      }
    });

    const cfgRes = loadConfig({
      NODE_ENV: "test",
      GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
      SLACK_WEBHOOK_URL: "https://hooks.slack.test/services/T111/B222/XYZ",
      GITHUB_TRIAGE_MINUTES_SAVED: "4.5",
      DEMO_RECORDED_FALLBACK: "false",
      DEMO_CACHE_DIR: TEST_DEMO_CACHE_DIR
    });
    if (!cfgRes.ok) throw new Error(cfgRes.error);

    const built = await buildServer({
      config: cfgRes.value,
      dbClient,
      llmClient: mockLlm,
      triageGitHubClient: mockGitHub,
      slackFetch
    });
    if (!built.ok) throw built.error;
    const app = built.value;
    openApps.push(app);

    const deployRes = await app.inject({
      method: "POST",
      url: "/api/v1/automations/deploy",
      payload: {
        cluster_id: clusterId,
        type: GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE,
        source: "github"
      }
    });
    expect(deployRes.statusCode).toBe(201);
    const deployedBody = deployRes.json();
    expect(deployedBody.baseline_minutes_per_run).toBe(4.5);

    const rawBody = buildOpenedIssuePayload();
    const webhookRes = await sendSignedGitHubWebhook(app, "issues", "triage-delivery-001", rawBody);
    expect(webhookRes.statusCode).toBe(202);
    const webhookEventId = (webhookRes.json() as { event_id: number }).event_id;

    await app.webhookProcessor.onIdle();

    expect(chatJsonSpy).toHaveBeenCalledTimes(1);
    expect(listRepoLabels).toHaveBeenCalledWith({ owner: "acme", repo: "ops-automation" });
    // Only `"bug"` exists in repo; `"nonexistent-label"` and `"priority: high"` must be excluded
    expect(addIssueLabels).toHaveBeenCalledWith({
      owner: "acme",
      repo: "ops-automation",
      issueNumber: 112,
      labels: ["bug"]
    });
    expect(createIssueComment).toHaveBeenCalledTimes(1);
    const commentArg = (createIssueComment.mock.calls[0] as unknown as [{ body: string }])[0].body;
    expect(commentArg).toContain("CSV export drops quoted commas on multi-line customer notes.");
    expect(commentArg).toContain("automatically triaged");
    expect(commentArg).toContain(AUTOSTEP_TRIAGE_COMMENT_MARKER);

    expect(slackCalls).toHaveLength(1);
    expect(slackCalls[0]?.text).toContain("acme/ops-automation#112");
    expect(slackCalls[0]?.text).toContain("bug/high");

    const runsRes = listAutomationRuns(dbClient.db, { limit: 10 });
    expect(runsRes.ok).toBe(true);
    if (!runsRes.ok) return;
    expect(runsRes.value).toHaveLength(1);
    const run = runsRes.value[0];
    expect(run?.webhookEventId).toBe(webhookEventId);
    expect(run?.status).toBe("executed");
    expect(run?.minutesSaved).toBe(4.5);
    expect(run?.slackNotified).toBe(true);
    expect(run?.details).toMatchObject({
      webhook_event_id: webhookEventId,
      success: true,
      error: null,
      dry_run: false,
      category: "bug",
      priority: "high",
      applied_labels: ["bug"],
      skipped_unknown_labels: ["nonexistent-label", "priority: high"]
    });
    expect(typeof run?.details["duration_ms"]).toBe("number");
  });

  it("enforces DRY_RUN=true without writing GitHub labels, comments, or Slack webhooks", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);
    const clusterId = seedCluster(dbClient.db);

    const addIssueLabels = vi.fn(async () => undefined);
    const createIssueComment = vi.fn(async () => undefined);
    const mockGitHub: GitHubTriageClient = {
      listRepoLabels: async () => ["bug"],
      listIssueComments: async () => [],
      addIssueLabels,
      createIssueComment
    };
    const slackSpy = vi.fn<typeof fetch>(async () => new Response("ok", { status: 200 }));

    const cfgRes = loadConfig({
      NODE_ENV: "test",
      GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
      SLACK_WEBHOOK_URL: "https://hooks.slack.test/services/T111/B222/DRY",
      DRY_RUN: "true",
      DEMO_RECORDED_FALLBACK: "false",
      DEMO_CACHE_DIR: TEST_DEMO_CACHE_DIR
    });
    if (!cfgRes.ok) throw new Error(cfgRes.error);

    const built = await buildServer({
      config: cfgRes.value,
      dbClient,
      llmClient: makeMockLlm(),
      triageGitHubClient: mockGitHub,
      slackFetch: slackSpy
    });
    if (!built.ok) throw built.error;
    const app = built.value;
    openApps.push(app);

    await app.inject({
      method: "POST",
      url: "/api/v1/automations/deploy",
      payload: { cluster_id: clusterId, type: GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE }
    });

    await sendSignedGitHubWebhook(app, "issues", "triage-dry-001", buildOpenedIssuePayload());
    await app.webhookProcessor.onIdle();

    expect(addIssueLabels).not.toHaveBeenCalled();
    expect(createIssueComment).not.toHaveBeenCalled();
    expect(slackSpy).not.toHaveBeenCalled();

    const runsRes = listAutomationRuns(dbClient.db, { limit: 10 });
    expect(runsRes.ok).toBe(true);
    if (!runsRes.ok) return;
    expect(runsRes.value[0]?.minutesSaved).toBe(0);
    expect(runsRes.value[0]?.slackNotified).toBe(false);
    expect(runsRes.value[0]?.details).toMatchObject({
      dry_run: true,
      success: true,
      error: null,
      would_add_labels: ["bug"]
    });
  });

  it("skips issues opened by bots and prevents looping on existing auto-triage comments", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);
    const clusterId = seedCluster(dbClient.db);

    const chatJsonSpy = vi.fn();
    const baseLlm = makeMockLlm();
    const addIssueLabels = vi.fn(async () => undefined);
    const createIssueComment = vi.fn(async () => undefined);

    let existingComments: Array<{ body: string }> = [];
    const mockGitHub: GitHubTriageClient = {
      listRepoLabels: async () => ["bug"],
      listIssueComments: async () => existingComments,
      addIssueLabels,
      createIssueComment
    };

    const cfgRes = loadConfig({
      NODE_ENV: "test",
      GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
      DEMO_RECORDED_FALLBACK: "false",
      DEMO_CACHE_DIR: TEST_DEMO_CACHE_DIR
    });
    if (!cfgRes.ok) throw new Error(cfgRes.error);

    const built = await buildServer({
      config: cfgRes.value,
      dbClient,
      llmClient: makeMockLlm({
        chatJson(messages, zodSchema, opts) {
          chatJsonSpy(messages);
          return baseLlm.chatJson(messages, zodSchema, opts);
        }
      }),
      triageGitHubClient: mockGitHub
    });
    if (!built.ok) throw built.error;
    const app = built.value;
    openApps.push(app);

    await app.inject({
      method: "POST",
      url: "/api/v1/automations/deploy",
      payload: { cluster_id: clusterId, type: GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE }
    });

    // 1. Bot-authored issue
    const botBody = buildOpenedIssuePayload({
      sender: { login: "dependabot[bot]", type: "Bot" },
      issue: {
        id: 5001,
        number: 201,
        title: "Bump vite from 5.1.0 to 5.2.0",
        body: "Automated dependency update.",
        state: "open",
        created_at: "2026-10-20T10:00:00Z",
        user: { login: "dependabot[bot]", type: "Bot" }
      }
    });
    await sendSignedGitHubWebhook(app, "issues", "triage-bot-001", botBody);

    // 2. Human issue that already carries an auto-triage comment (comment loop guard)
    existingComments = [{ body: `Summary...\n${AUTOSTEP_TRIAGE_COMMENT_MARKER}` }];
    const loopBody = buildOpenedIssuePayload({
      issue: {
        id: 5002,
        number: 202,
        title: "Duplicate comment loop guard test",
        body: "Should skip when auto-triage marker already exists on comments.",
        state: "open",
        created_at: "2026-10-20T11:00:00Z",
        user: { login: "maya-patel", type: "User" }
      }
    });
    await sendSignedGitHubWebhook(app, "issues", "triage-loop-001", loopBody);

    await app.webhookProcessor.onIdle();

    expect(chatJsonSpy).not.toHaveBeenCalled();
    expect(addIssueLabels).not.toHaveBeenCalled();
    expect(createIssueComment).not.toHaveBeenCalled();

    const runsRes = listAutomationRuns(dbClient.db, { limit: 10 });
    expect(runsRes.ok).toBe(true);
    if (!runsRes.ok) return;
    expect(runsRes.value).toHaveLength(2);
    expect(runsRes.value.every((r) => r.status === "duplicate_skipped")).toBe(true);
    expect(runsRes.value.every((r) => r.minutesSaved === 0)).toBe(true);
    const reasons = runsRes.value.map((r) => r.details["reason"]);
    expect(reasons).toContain("bot_issue_skipped");
    expect(reasons).toContain("comment_loop_prevented");
  });

  it("records failed run with error details and 0 minutes_saved when Groq or GitHub API fails", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);
    const clusterId = seedCluster(dbClient.db);

    const failingLlm = makeMockLlm({
      async chatJson() {
        return err(new Error("Groq upstream rate limit gsk_secret_token_should_stay_safe"));
      }
    });
    const mockGitHub: GitHubTriageClient = {
      listRepoLabels: async () => ["bug"],
      listIssueComments: async () => [],
      addIssueLabels: async () => undefined,
      createIssueComment: async () => undefined
    };

    const cfgRes = loadConfig({
      NODE_ENV: "test",
      GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
      DEMO_RECORDED_FALLBACK: "false",
      DEMO_CACHE_DIR: TEST_DEMO_CACHE_DIR
    });
    if (!cfgRes.ok) throw new Error(cfgRes.error);

    const built = await buildServer({
      config: cfgRes.value,
      dbClient,
      llmClient: failingLlm,
      triageGitHubClient: mockGitHub
    });
    if (!built.ok) throw built.error;
    const app = built.value;
    openApps.push(app);

    await app.inject({
      method: "POST",
      url: "/api/v1/automations/deploy",
      payload: { cluster_id: clusterId, type: GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE }
    });

    await sendSignedGitHubWebhook(app, "issues", "triage-fail-001", buildOpenedIssuePayload());
    await app.webhookProcessor.onIdle();

    const runsRes = listAutomationRuns(dbClient.db, { limit: 10 });
    expect(runsRes.ok).toBe(true);
    if (!runsRes.ok) return;
    expect(runsRes.value).toHaveLength(1);
    expect(runsRes.value[0]?.status).toBe("failed");
    expect(runsRes.value[0]?.minutesSaved).toBe(0);
    expect(runsRes.value[0]?.details).toMatchObject({
      success: false,
      dry_run: false
    });
    expect(String(runsRes.value[0]?.details["error"])).toContain(
      "Groq triage classification failed"
    );
  });

  it("replays the last triage classification in recorded mode and skips writes", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);
    const clusterId = seedCluster(dbClient.db);
    const cacheDir = mkdtempSync(join(tmpdir(), "autostep-recorded-triage-"));

    const addIssueLabels = vi.fn(async () => undefined);
    const createIssueComment = vi.fn(async () => undefined);
    const mockGitHub: GitHubTriageClient = {
      listRepoLabels: async () => ["bug"],
      listIssueComments: async () => [],
      addIssueLabels,
      createIssueComment
    };

    const cfgRes = loadConfig({
      NODE_ENV: "test",
      GITHUB_WEBHOOK_SECRET: WEBHOOK_SECRET,
      DEMO_RECORDED_FALLBACK: "true",
      DEMO_CACHE_DIR: cacheDir
    });
    if (!cfgRes.ok) throw new Error(cfgRes.error);

    // First, a live triage primes the recorded fixture.
    const liveBuilt = await buildServer({
      config: cfgRes.value,
      dbClient,
      llmClient: makeMockLlm(),
      triageGitHubClient: mockGitHub
    });
    if (!liveBuilt.ok) throw liveBuilt.error;
    const liveApp = liveBuilt.value;
    openApps.push(liveApp);

    await liveApp.inject({
      method: "POST",
      url: "/api/v1/automations/deploy",
      payload: { cluster_id: clusterId, type: GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE }
    });
    await sendSignedGitHubWebhook(liveApp, "issues", "recorded-live-001", buildOpenedIssuePayload());
    await liveApp.webhookProcessor.onIdle();

    expect(createIssueComment).toHaveBeenCalledTimes(1);
    addIssueLabels.mockClear();
    createIssueComment.mockClear();

    // Then Groq is unavailable: the cached classification is replayed and writes stop.
    const failingLlm = makeMockLlm({
      async chatJson() {
        return err(new Error("fetch failed: network offline"));
      }
    });
    const offlineBuilt = await buildServer({
      config: cfgRes.value,
      dbClient,
      llmClient: failingLlm,
      triageGitHubClient: mockGitHub
    });
    if (!offlineBuilt.ok) throw offlineBuilt.error;
    const offlineApp = offlineBuilt.value;
    openApps.push(offlineApp);

    await sendSignedGitHubWebhook(
      offlineApp,
      "issues",
      "recorded-offline-002",
      buildOpenedIssuePayload()
    );
    await offlineApp.webhookProcessor.onIdle();

    expect(addIssueLabels).not.toHaveBeenCalled();
    expect(createIssueComment).not.toHaveBeenCalled();

    const runsRes = listAutomationRuns(dbClient.db, { limit: 10 });
    expect(runsRes.ok).toBe(true);
    if (!runsRes.ok) return;
    const recordedRun = runsRes.value.find((run) => run.details["recorded"] === true);
    expect(recordedRun?.status).toBe("executed");
    expect(recordedRun?.minutesSaved).toBe(0);
    expect(recordedRun?.details["comment_posted"]).toBe(false);
  });
});

describe("sanitizeTriageSummary", () => {
  it("strips markup, mentions, and the idempotency marker from LLM output", () => {
    const dirty =
      "Urgent @team please fix <b>login</b> <!-- autostep-auto-triage -->\n\nsee <https://evil.test>";
    const clean = sanitizeTriageSummary(dirty);

    expect(clean).toBe("Urgent team please fix login see");
    expect(clean).not.toContain("@");
    expect(clean).not.toContain("autostep-auto-triage");
    expect(clean).not.toContain("http");
  });

  it("falls back when the summary contains only markup and caps length", () => {
    expect(sanitizeTriageSummary("<div></div>@")).toBe("Automated triage summary unavailable.");
    expect(sanitizeTriageSummary("a".repeat(500)).length).toBe(300);
  });
});

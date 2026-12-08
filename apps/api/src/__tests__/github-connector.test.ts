import { describe, expect, it } from "vitest";
import { loadConfig, type AppConfig } from "../config.js";
import {
  createGitHubConnector,
  estimateCommitMinutes,
  estimateIssueMinutes,
  estimatePullRequestMinutes,
  estimateReviewCommentMinutes
} from "../connectors/github.js";
import { openDatabase } from "../db/client.js";
import { applyMigrations } from "../db/migrator.js";
import { queryActivitiesPage } from "../db/repositories/activities.repo.js";
import { buildServer } from "../server.js";
import {
  COMMITS_PAGE_1,
  FIXTURE_REPO,
  FIXTURE_SECOND_REPO,
  ISSUES_PAGE_1,
  ISSUES_PAGE_2,
  PULL_REQUESTS_PAGE_1,
  REVIEW_COMMENTS_PAGE_1,
  SECOND_REPO_COMMITS
} from "./fixtures/github-fixtures.js";

const TEST_LOGGER = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined
};

function setupTestDb() {
  const opened = openDatabase(":memory:");
  if (!opened.ok) {
    throw opened.error;
  }
  const migrated = applyMigrations(opened.value.db);
  if (!migrated.ok) {
    throw migrated.error;
  }
  return opened.value;
}

function makeTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    nodeEnv: "test",
    logLevel: "silent",
    apiPort: 4000,
    webOrigins: ["http://localhost:3000"],
    databasePath: ":memory:",
    mlServiceUrl: "http://127.0.0.1:8000",
    mlTimeoutMs: 5000,
    mlMaxRetries: 1,
    groqModel: "llama-3.3-70b-versatile",
    githubRepos: [FIXTURE_REPO],
    githubToken: "github_pat_test_secret_token_do_not_leak",
    scoring: {
      automationEfficiency: 0.8,
      easeWeights: { 1: 0.2, 2: 0.4, 3: 0.6, 4: 0.8, 5: 1.0 },
      frequencyScale: 10,
      avgMinutesScale: 90
    },
    roi: {
      hourlyRate: 75,
      buildHours: 8
    },
    demoRecordedFallback: false,
    demoCacheDir: "data/demo-cache",
    ...overrides
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-ratelimit-remaining": "4990",
      "x-ratelimit-reset": "1791000000",
      ...headers
    }
  });
}

describe("GitHub duration estimation formulas", () => {
  it("estimates issue, PR, review comment, and commit durations within documented bounds", () => {
    // 6-hour closed issue: round(10 + 12 * ln(1 + 6)) = round(10 + 23.35) = 33
    expect(estimateIssueMinutes("2026-10-01T09:00:00Z", "2026-10-01T15:00:00Z")).toBe(33);
    expect(estimateIssueMinutes("2026-10-01T09:00:00Z", null)).toBe(15);
    expect(estimateIssueMinutes("2026-01-01T00:00:00Z", "2028-01-01T00:00:00Z")).toBe(120);

    // 8-hour merged PR: round(15 + 18 * ln(1 + 8)) = round(15 + 39.55) = 55
    expect(
      estimatePullRequestMinutes(
        "2026-10-02T09:00:00Z",
        "2026-10-02T17:00:00Z",
        "2026-10-02T17:00:00Z"
      )
    ).toBe(55);
    expect(estimatePullRequestMinutes("2026-10-02T09:00:00Z", null, null)).toBe(25);
    expect(
      estimatePullRequestMinutes(
        "2026-01-01T00:00:00Z",
        "2028-01-01T00:00:00Z",
        "2028-01-01T00:00:00Z"
      )
    ).toBe(180);

    expect(estimateReviewCommentMinutes("LGTM")).toBe(5);
    expect(estimateReviewCommentMinutes("x".repeat(2000))).toBe(20);

    expect(estimateCommitMinutes("chore: tiny fix")).toBe(13);
    expect(estimateCommitMinutes("line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8")).toBe(
      30
    );
  });
});

describe("GitHub config validation", () => {
  it("parses GITHUB_TOKEN and comma-separated GITHUB_REPOS and rejects malformed repos", () => {
    const valid = loadConfig({
      NODE_ENV: "test",
      GITHUB_TOKEN: "github_pat_example",
      GITHUB_REPOS: " acme/ops-automation , acme/billing-sync , acme/ops-automation "
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.value.githubToken).toBe("github_pat_example");
      expect(valid.value.githubRepos).toEqual(["acme/ops-automation", "acme/billing-sync"]);
    }

    const invalid = loadConfig({
      NODE_ENV: "test",
      GITHUB_REPOS: "acme-only-no-slash"
    });
    expect(invalid.ok).toBe(false);
  });
});

describe("GitHub connector with recorded fixtures", () => {
  it("paginates issues, filters PR duplicates from /issues, fetches PRs/reviews/commits, and persists estimated activities", async () => {
    const dbClient = setupTestDb();
    try {
      const requestedUrls: string[] = [];
      const fetchMock: typeof fetch = async (input) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        );
        requestedUrls.push(`${url.pathname}${url.search}`);
        const page = url.searchParams.get("page") ?? "1";

        if (url.pathname === `/repos/${FIXTURE_REPO}/issues`) {
          if (page === "1") {
            return jsonResponse(ISSUES_PAGE_1, 200, {
              link: `<https://api.github.com/repos/${FIXTURE_REPO}/issues?page=2>; rel="next"`
            });
          }
          return jsonResponse(ISSUES_PAGE_2, 200);
        }
        if (url.pathname === `/repos/${FIXTURE_REPO}/pulls`) {
          return jsonResponse(PULL_REQUESTS_PAGE_1, 200);
        }
        if (url.pathname === `/repos/${FIXTURE_REPO}/pulls/comments`) {
          return jsonResponse(REVIEW_COMMENTS_PAGE_1, 200);
        }
        if (url.pathname === `/repos/${FIXTURE_REPO}/commits`) {
          return jsonResponse(COMMITS_PAGE_1, 200, {
            "x-ratelimit-remaining": "4982",
            "x-ratelimit-reset": "1791000600"
          });
        }
        return jsonResponse([], 200);
      };

      const connector = createGitHubConnector({
        db: dbClient.db,
        token: "github_pat_fixture_token",
        repos: [FIXTURE_REPO],
        logger: TEST_LOGGER,
        fetchImpl: fetchMock,
        nowImpl: () => new Date("2026-10-03T00:00:00.000Z")
      });

      const syncRes = await connector.sync();
      expect(syncRes.ok).toBe(true);
      if (!syncRes.ok) return;

      // 2 issues (PR #102 excluded from /issues), 2 PRs, 1 review comment, 1 commit = 6
      expect(syncRes.value.fetched).toBe(6);
      expect(syncRes.value.inserted).toBe(6);
      expect(syncRes.value.skipped).toBe(0);
      expect(syncRes.value.breakdown).toEqual([
        {
          repo: FIXTURE_REPO,
          issues: 2,
          pull_requests: 2,
          review_comments: 1,
          commits: 1
        }
      ]);
      expect(syncRes.value.rate_limit.remaining).toBe(4982);
      expect(requestedUrls.some((u) => u.includes("/issues") && u.includes("page=2"))).toBe(true);

      const storedRes = queryActivitiesPage(dbClient.db, {
        toolSource: "GitHub",
        limit: 20,
        offset: 0
      });
      expect(storedRes.ok).toBe(true);
      if (!storedRes.ok) return;
      const items = storedRes.value.items;
      expect(items).toHaveLength(6);
      expect(items.every((row) => row.minutesEstimated === true)).toBe(true);
      expect(items.every((row) => row.team === FIXTURE_REPO)).toBe(true);
      expect(items.every((row) => row.toolSource === "GitHub")).toBe(true);

      const closedIssue = items.find((row) => row.id === "gh_issue_acme_ops-automation_101");
      expect(closedIssue?.minutesSpent).toBe(33);
      expect(closedIssue?.person).toBe("maya-patel");

      const statusRes = connector.getStatus();
      expect(statusRes.ok).toBe(true);
      if (!statusRes.ok) return;
      expect(statusRes.value.status).toBe("ok");
      expect(statusRes.value.last_synced_at).toBe("2026-10-03T00:00:00.000Z");
      expect(statusRes.value.total_items_synced).toBe(6);
      expect(statusRes.value.rate_limit_remaining).toBe(4982);
    } finally {
      dbClient.sqlite.close();
    }
  });

  it("supports incremental sync with persisted `since` and stops PR pagination at older items without duplicating rows", async () => {
    const dbClient = setupTestDb();
    try {
      const seenSinceParams: Array<string | null> = [];
      let currentTime = "2026-10-02T15:00:00.000Z";

      const fetchMock: typeof fetch = async (input) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        );
        if (url.searchParams.has("since")) {
          seenSinceParams.push(url.searchParams.get("since"));
        }

        if (url.pathname === `/repos/${FIXTURE_REPO}/issues`) {
          return jsonResponse([ISSUES_PAGE_1[0]], 200);
        }
        if (url.pathname === `/repos/${FIXTURE_REPO}/pulls`) {
          // Includes #102 (2026-10-02T17:00Z) and #88 (2026-09-10T12:00Z)
          return jsonResponse(PULL_REQUESTS_PAGE_1, 200);
        }
        if (url.pathname === `/repos/${FIXTURE_REPO}/pulls/comments`) {
          return jsonResponse(REVIEW_COMMENTS_PAGE_1, 200);
        }
        if (url.pathname === `/repos/${FIXTURE_REPO}/commits`) {
          return jsonResponse(COMMITS_PAGE_1, 200);
        }
        return jsonResponse([], 200);
      };

      const connector = createGitHubConnector({
        db: dbClient.db,
        token: "github_pat_fixture_token",
        repos: [FIXTURE_REPO],
        logger: TEST_LOGGER,
        fetchImpl: fetchMock,
        nowImpl: () => new Date(currentTime)
      });

      // Explicit initial since after #88 (2026-09-10) filters out PR #88 cleanly.
      const first = await connector.sync({ since: "2026-10-01T00:00:00Z" });
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(first.value.since).toBe("2026-10-01T00:00:00.000Z");
      expect(first.value.breakdown[0]?.pull_requests).toBe(1);
      expect(first.value.inserted).toBe(4);
      expect(seenSinceParams).toContain("2026-10-01T00:00:00.000Z");

      // Second sync without explicit `since` inherits persisted last_synced_at (`2026-10-02T15:00:00.000Z`)
      // and deduplicates already-inserted items.
      seenSinceParams.length = 0;
      currentTime = "2026-10-03T10:00:00.000Z";
      const second = await connector.sync();
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.value.since).toBe("2026-10-02T15:00:00.000Z");
      expect(seenSinceParams.every((value) => value === "2026-10-02T15:00:00.000Z")).toBe(true);
      expect(second.value.inserted).toBe(0);
      expect(second.value.skipped).toBe(second.value.fetched);
    } finally {
      dbClient.sqlite.close();
    }
  });

  it("backs off on 429 retry-after and low x-ratelimit-remaining headers without leaking GITHUB_TOKEN", async () => {
    const dbClient = setupTestDb();
    const secretToken = "github_pat_super_secret_987654321";
    try {
      let issuesAttempts = 0;
      const sleepCalls: number[] = [];

      const fetchMock: typeof fetch = async (input) => {
        const url = new URL(
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        );
        if (url.pathname === `/repos/${FIXTURE_SECOND_REPO}/issues`) {
          issuesAttempts += 1;
          if (issuesAttempts === 1) {
            return jsonResponse(
              { message: `API rate limit exceeded using token ${secretToken}` },
              429,
              {
                "retry-after": "2",
                "x-ratelimit-remaining": "0",
                "x-ratelimit-reset": "1700000100"
              }
            );
          }
          // Low remaining quota triggers proactive bounded wait until reset
          return jsonResponse([], 200, {
            "x-ratelimit-remaining": "2",
            "x-ratelimit-reset": "1700000003"
          });
        }
        if (url.pathname === `/repos/${FIXTURE_SECOND_REPO}/commits`) {
          return jsonResponse(SECOND_REPO_COMMITS, 200);
        }
        return jsonResponse([], 200);
      };

      const connector = createGitHubConnector({
        db: dbClient.db,
        token: secretToken,
        repos: [FIXTURE_SECOND_REPO],
        logger: TEST_LOGGER,
        fetchImpl: fetchMock,
        lowRateLimitThreshold: 5,
        maxRateLimitWaitMs: 30_000,
        sleepImpl: async (ms) => {
          sleepCalls.push(ms);
        },
        nowImpl: () => new Date(1700000000 * 1000)
      });

      const syncRes = await connector.sync();
      expect(syncRes.ok).toBe(true);
      if (!syncRes.ok) return;
      expect(issuesAttempts).toBe(2);
      expect(sleepCalls).toEqual([2000, 3000]);
      expect(syncRes.value.inserted).toBe(1);

      // Verify persistent rate-limit error scrubs secrets when wait exceeds ceiling
      const failFetch: typeof fetch = async () =>
        jsonResponse({ message: `API rate limit exceeded for token ${secretToken}` }, 403, {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": "1700003600"
        });

      const failConnector = createGitHubConnector({
        db: dbClient.db,
        token: secretToken,
        repos: [FIXTURE_SECOND_REPO],
        logger: TEST_LOGGER,
        fetchImpl: failFetch,
        maxRateLimitWaitMs: 5000,
        nowImpl: () => new Date(1700000000 * 1000)
      });

      const failed = await failConnector.sync();
      expect(failed.ok).toBe(false);
      if (failed.ok) return;
      expect(failed.error.kind).toBe("rate_limited");
      expect(failed.error.message).not.toContain(secretToken);

      const status = failConnector.getStatus();
      expect(status.ok).toBe(true);
      if (!status.ok) return;
      expect(status.value.status).toBe("error");
      expect(status.value.last_error).not.toContain(secretToken);
      expect(JSON.stringify(status.value)).not.toContain(secretToken);
    } finally {
      dbClient.sqlite.close();
    }
  });
});

describe("GitHub connector HTTP routes", () => {
  it("exposes GET /api/v1/connectors/github/status and POST /api/v1/connectors/github/sync cleanly", async () => {
    const dbClient = setupTestDb();
    const fetchMock: typeof fetch = async (input) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      );
      if (url.pathname === `/repos/${FIXTURE_REPO}/commits`) {
        return jsonResponse(COMMITS_PAGE_1, 200, { "x-ratelimit-remaining": "4950" });
      }
      return jsonResponse([], 200, { "x-ratelimit-remaining": "4950" });
    };

    const serverRes = await buildServer({
      config: makeTestConfig(),
      dbClient,
      githubFetch: fetchMock
    });
    expect(serverRes.ok).toBe(true);
    if (!serverRes.ok) return;
    const app = serverRes.value;

    try {
      const statusBefore = await app.inject({
        method: "GET",
        url: "/api/v1/connectors/github/status"
      });
      expect(statusBefore.statusCode).toBe(200);
      const beforeBody = statusBefore.json();
      expect(beforeBody.configured).toBe(true);
      expect(beforeBody.token_configured).toBe(true);
      expect(beforeBody.status).toBe("idle");
      expect(JSON.stringify(beforeBody)).not.toContain("github_pat_test_secret_token_do_not_leak");

      const badSync = await app.inject({
        method: "POST",
        url: "/api/v1/connectors/github/sync",
        payload: { since: "not-a-date" }
      });
      expect(badSync.statusCode).toBe(400);

      const syncResp = await app.inject({
        method: "POST",
        url: "/api/v1/connectors/github/sync",
        payload: {}
      });
      expect(syncResp.statusCode).toBe(200);
      const syncBody = syncResp.json();
      expect(syncBody.inserted).toBe(1);
      expect(syncBody.rate_limit.remaining).toBe(4950);

      const activitiesResp = await app.inject({
        method: "GET",
        url: "/api/v1/activities?source=GitHub"
      });
      expect(activitiesResp.statusCode).toBe(200);
      const activitiesBody = activitiesResp.json();
      expect(activitiesBody.total).toBe(1);
      expect(activitiesBody.items[0].tool_source).toBe("GitHub");
      expect(activitiesBody.items[0].minutes_estimated).toBe(true);
    } finally {
      await app.close();
      dbClient.sqlite.close();
    }
  });

  it("returns 400 CONNECTOR_NOT_CONFIGURED when GITHUB_TOKEN or GITHUB_REPOS is unset", async () => {
    const dbClient = setupTestDb();
    const configWithoutToken = makeTestConfig();
    const strippedConfig: AppConfig = {
      nodeEnv: configWithoutToken.nodeEnv,
      logLevel: configWithoutToken.logLevel,
      apiPort: configWithoutToken.apiPort,
      webOrigins: configWithoutToken.webOrigins,
      databasePath: configWithoutToken.databasePath,
      mlServiceUrl: configWithoutToken.mlServiceUrl,
      mlTimeoutMs: configWithoutToken.mlTimeoutMs,
      mlMaxRetries: configWithoutToken.mlMaxRetries,
      groqModel: configWithoutToken.groqModel,
      githubRepos: [],
      scoring: configWithoutToken.scoring,
      roi: configWithoutToken.roi,
      demoRecordedFallback: configWithoutToken.demoRecordedFallback,
      demoCacheDir: configWithoutToken.demoCacheDir
    };

    const serverRes = await buildServer({
      config: strippedConfig,
      dbClient
    });
    expect(serverRes.ok).toBe(true);
    if (!serverRes.ok) return;
    const app = serverRes.value;

    try {
      const statusResp = await app.inject({
        method: "GET",
        url: "/api/v1/connectors/github/status"
      });
      expect(statusResp.statusCode).toBe(200);
      expect(statusResp.json().configured).toBe(false);

      const syncResp = await app.inject({
        method: "POST",
        url: "/api/v1/connectors/github/sync"
      });
      expect(syncResp.statusCode).toBe(400);
      expect(syncResp.json().error.code).toBe("CONNECTOR_NOT_CONFIGURED");
    } finally {
      await app.close();
      dbClient.sqlite.close();
    }
  });
});

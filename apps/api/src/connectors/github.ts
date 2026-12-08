import { Octokit } from "@octokit/rest";
import type { Db } from "../db/client.js";
import type { NewActivity } from "../db/models.js";
import { importActivitiesTransactional } from "../db/repositories/activities.repo.js";
import {
  getConnectorSyncState,
  markConnectorSyncError,
  markConnectorSyncStarted,
  markConnectorSyncSuccess
} from "../db/repositories/connectors.repo.js";
import { err, ok, type Result } from "../result.js";
import { computeActivityDedupHash } from "../services/activity-import.js";

export const GITHUB_CONNECTOR_NAME = "github";

const DEFAULT_PER_PAGE = 100;
const DEFAULT_MAX_PAGES_PER_ENDPOINT = 50;
const DEFAULT_LOW_RATE_LIMIT_THRESHOLD = 5;
const DEFAULT_MAX_RATE_LIMIT_WAIT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_RETRY_DELAY_MS = 500;
const MAX_DESCRIPTION_LENGTH = 500;
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

export interface LoggerLike {
  info(obj: Record<string, unknown>, msg?: string): void;
  warn(obj: Record<string, unknown>, msg?: string): void;
  error(obj: Record<string, unknown>, msg?: string): void;
}

export interface GitHubRateLimitInfo {
  readonly remaining: number | null;
  readonly resetAt: string | null;
}

export interface GitHubResponseHeaders {
  readonly [key: string]: string | number | undefined;
}

export interface GitHubPagedResponse<T> {
  readonly data: readonly T[];
  readonly headers: GitHubResponseHeaders;
}

export interface GitHubIssueItem {
  readonly id: number;
  readonly number: number;
  readonly title: string;
  readonly body?: string | null;
  readonly state: string;
  readonly html_url?: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly closed_at: string | null;
  readonly user?: { readonly login?: string | null } | null;
  readonly labels?: ReadonlyArray<string | { readonly name?: string }>;
  readonly pull_request?: unknown;
}

export interface GitHubPullRequestItem {
  readonly id: number;
  readonly number: number;
  readonly title: string;
  readonly body?: string | null;
  readonly state: string;
  readonly html_url?: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly closed_at: string | null;
  readonly merged_at: string | null;
  readonly user?: { readonly login?: string | null } | null;
  readonly labels?: ReadonlyArray<string | { readonly name?: string }>;
}

export interface GitHubReviewCommentItem {
  readonly id: number;
  readonly body: string;
  readonly path?: string;
  readonly html_url?: string;
  readonly pull_request_url?: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly user?: { readonly login?: string | null } | null;
}

export interface GitHubCommitItem {
  readonly sha: string;
  readonly html_url?: string;
  readonly author?: { readonly login?: string | null } | null;
  readonly commit: {
    readonly message: string;
    readonly author?: {
      readonly name?: string | null;
      readonly date?: string | null;
    } | null;
  };
}

export interface OctokitClientLike {
  readonly rest: {
    readonly issues: {
      listForRepo(params: {
        owner: string;
        repo: string;
        state: "all";
        sort: "updated";
        direction: "desc";
        per_page: number;
        page: number;
        since?: string;
      }): Promise<GitHubPagedResponse<GitHubIssueItem>>;
    };
    readonly pulls: {
      list(params: {
        owner: string;
        repo: string;
        state: "all";
        sort: "updated";
        direction: "desc";
        per_page: number;
        page: number;
      }): Promise<GitHubPagedResponse<GitHubPullRequestItem>>;
      listReviewCommentsForRepo(params: {
        owner: string;
        repo: string;
        sort: "updated";
        direction: "desc";
        per_page: number;
        page: number;
        since?: string;
      }): Promise<GitHubPagedResponse<GitHubReviewCommentItem>>;
    };
    readonly repos: {
      listCommits(params: {
        owner: string;
        repo: string;
        per_page: number;
        page: number;
        since?: string;
      }): Promise<GitHubPagedResponse<GitHubCommitItem>>;
    };
  };
}

export interface GitHubSyncError {
  readonly kind:
    | "not_configured"
    | "invalid_input"
    | "in_progress"
    | "rate_limited"
    | "auth_error"
    | "upstream_error"
    | "db_error";
  readonly message: string;
}

export interface GitHubRepoSyncCounts {
  readonly repo: string;
  readonly issues: number;
  readonly pull_requests: number;
  readonly review_comments: number;
  readonly commits: number;
}

export interface GitHubSyncResult {
  readonly connector: "github";
  readonly synced_at: string;
  readonly since: string | null;
  readonly repositories: readonly string[];
  readonly fetched: number;
  readonly inserted: number;
  readonly skipped: number;
  readonly breakdown: readonly GitHubRepoSyncCounts[];
  readonly rate_limit: {
    readonly remaining: number | null;
    readonly reset_at: string | null;
  };
}

export interface GitHubConnectorStatus {
  readonly connector: "github";
  readonly configured: boolean;
  readonly token_configured: boolean;
  readonly repos: readonly string[];
  readonly status: "idle" | "syncing" | "ok" | "error";
  readonly last_synced_at: string | null;
  readonly last_error: string | null;
  readonly total_items_synced: number;
  readonly rate_limit_remaining: number | null;
  readonly rate_limit_reset_at: string | null;
  readonly updated_at: string | null;
}

export const GITHUB_SYNC_KINDS = ["issues", "pull_requests", "review_comments", "commits"] as const;
export type GitHubSyncKind = (typeof GITHUB_SYNC_KINDS)[number];

export interface GitHubSyncRequest {
  readonly since?: string;
  readonly repos?: readonly string[];
  readonly kinds?: readonly GitHubSyncKind[];
}

export interface GitHubConnector {
  sync(request?: GitHubSyncRequest): Promise<Result<GitHubSyncResult, GitHubSyncError>>;
  getStatus(): Result<GitHubConnectorStatus, GitHubSyncError>;
}

export interface CreateGitHubConnectorOptions {
  readonly db: Db;
  readonly token?: string;
  readonly repos: readonly string[];
  readonly logger: LoggerLike;
  readonly octokitFactory?: (token: string) => OctokitClientLike;
  readonly fetchImpl?: typeof fetch;
  readonly perPage?: number;
  readonly maxPagesPerEndpoint?: number;
  readonly lowRateLimitThreshold?: number;
  readonly maxRateLimitWaitMs?: number;
  readonly maxRetries?: number;
  readonly baseRetryDelayMs?: number;
  readonly sleepImpl?: (ms: number) => Promise<void>;
  readonly nowImpl?: () => Date;
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)));
}

/**
 * Duration-to-effort estimation rules for GitHub activities (marked with `minutes_estimated = true`).
 *
 * Raw wall-clock open-to-close time includes review queues, weekends, and idle waiting, so we
 * compress elapsed hours logarithmically and cap within realistic active-work bounds:
 *
 * 1. Issues:
 *    - Closed: clamp(round(10 + 12 * ln(1 + openHours)), 10, 120) minutes
 *    - Open (still in progress): 15 minutes baseline
 *
 * 2. Pull requests:
 *    - Closed/merged: clamp(round(15 + 18 * ln(1 + openHours)), 15, 180) minutes
 *    - Open: 25 minutes baseline
 *
 * 3. Review comments (point-in-time):
 *    - clamp(round(5 + trimmedBodyLength / 80), 5, 20) minutes
 *
 * 4. Commits (point-in-time):
 *    - clamp(round(10 + min(20, nonEmptyMessageLines * 3)), 10, 30) minutes
 */
export function estimateIssueMinutes(createdAt: string, closedAt: string | null): number {
  if (closedAt === null) {
    return 15;
  }
  const createdMs = Date.parse(createdAt);
  const closedMs = Date.parse(closedAt);
  if (Number.isNaN(createdMs) || Number.isNaN(closedMs)) {
    return 15;
  }
  const openHours = Math.max(0, (closedMs - createdMs) / 3_600_000);
  return clampInt(10 + 12 * Math.log1p(openHours), 10, 120);
}

export function estimatePullRequestMinutes(
  createdAt: string,
  closedAt: string | null,
  mergedAt: string | null
): number {
  const endAt = mergedAt ?? closedAt;
  if (endAt === null) {
    return 25;
  }
  const createdMs = Date.parse(createdAt);
  const endMs = Date.parse(endAt);
  if (Number.isNaN(createdMs) || Number.isNaN(endMs)) {
    return 25;
  }
  const openHours = Math.max(0, (endMs - createdMs) / 3_600_000);
  return clampInt(15 + 18 * Math.log1p(openHours), 15, 180);
}

export function estimateReviewCommentMinutes(body: string): number {
  const length = body.trim().length;
  return clampInt(5 + length / 80, 5, 20);
}

export function estimateCommitMinutes(message: string): number {
  const lines = message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0).length;
  return clampInt(10 + Math.min(20, Math.max(1, lines) * 3), 10, 30);
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function sanitizeSecret(message: string, secret?: string): string {
  let clean = message;
  if (secret !== undefined && secret.length > 0) {
    clean = clean.split(secret).join("[REDACTED]");
  }
  return clean.replace(/\bgh[psuor]_[A-Za-z0-9_]+\b/g, "[REDACTED]");
}

function normalizeIsoTimestamp(value: string | null | undefined, fallbackIso: string): string {
  if (value !== undefined && value !== null) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return fallbackIso;
}

function repoSlug(repoFullName: string): string {
  return repoFullName.replace(/[^A-Za-z0-9_-]+/g, "_");
}

function truncateText(text: string, maxLength: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLength - 3)}...`;
}

function extractLabels(
  labels: ReadonlyArray<string | { readonly name?: string }> | undefined
): string[] {
  if (labels === undefined) {
    return [];
  }
  const names: string[] = [];
  for (const label of labels) {
    const raw = typeof label === "string" ? label : label.name;
    if (typeof raw === "string" && raw.trim().length > 0) {
      names.push(raw.trim());
    }
  }
  return names;
}

function extractPrNumberFromUrl(pullRequestUrl: string | undefined): string | null {
  if (pullRequestUrl === undefined) {
    return null;
  }
  const match = /\/pulls\/(\d+)$/.exec(pullRequestUrl);
  return match?.[1] ?? null;
}

function buildDescription(parts: ReadonlyArray<string | undefined>): string {
  const filtered = parts
    .map((part) => (part !== undefined ? part.trim() : ""))
    .filter((part) => part.length > 0);
  const joined = filtered.join(" | ");
  return truncateText(joined.length > 0 ? joined : "GitHub activity item", MAX_DESCRIPTION_LENGTH);
}

export function mapIssueToActivity(
  repoFullName: string,
  issue: GitHubIssueItem,
  fallbackIso: string
): NewActivity {
  const labels = extractLabels(issue.labels);
  const labelPrefix = labels.length > 0 ? `Labels: ${labels.join(", ")}` : undefined;
  const bodySnippet =
    typeof issue.body === "string" && issue.body.trim().length > 0
      ? truncateText(issue.body, 280)
      : undefined;

  return {
    id: `gh_issue_${repoSlug(repoFullName)}_${issue.number}`,
    timestamp: normalizeIsoTimestamp(issue.closed_at ?? issue.created_at, fallbackIso),
    team: repoFullName,
    person: issue.user?.login?.trim() || "github-user",
    toolSource: "GitHub",
    title: `Issue #${issue.number}: ${issue.title.trim() || "(untitled)"}`,
    description: buildDescription([
      `State: ${issue.state}`,
      labelPrefix,
      bodySnippet,
      issue.html_url
    ]),
    minutesSpent: estimateIssueMinutes(issue.created_at, issue.closed_at),
    minutesEstimated: true
  };
}

export function mapPullRequestToActivity(
  repoFullName: string,
  pr: GitHubPullRequestItem,
  fallbackIso: string
): NewActivity {
  const labels = extractLabels(pr.labels);
  const effectiveState = pr.merged_at !== null ? "merged" : pr.state;
  const labelPrefix = labels.length > 0 ? `Labels: ${labels.join(", ")}` : undefined;
  const bodySnippet =
    typeof pr.body === "string" && pr.body.trim().length > 0
      ? truncateText(pr.body, 280)
      : undefined;

  return {
    id: `gh_pr_${repoSlug(repoFullName)}_${pr.number}`,
    timestamp: normalizeIsoTimestamp(pr.merged_at ?? pr.closed_at ?? pr.created_at, fallbackIso),
    team: repoFullName,
    person: pr.user?.login?.trim() || "github-user",
    toolSource: "GitHub",
    title: `PR #${pr.number}: ${pr.title.trim() || "(untitled)"}`,
    description: buildDescription([
      `State: ${effectiveState}`,
      labelPrefix,
      bodySnippet,
      pr.html_url
    ]),
    minutesSpent: estimatePullRequestMinutes(pr.created_at, pr.closed_at, pr.merged_at),
    minutesEstimated: true
  };
}

export function mapReviewCommentToActivity(
  repoFullName: string,
  comment: GitHubReviewCommentItem,
  fallbackIso: string
): NewActivity {
  const prNum = extractPrNumberFromUrl(comment.pull_request_url);
  const pathPart = comment.path ? ` on ${comment.path}` : "";
  const titleTarget = prNum !== null ? `PR #${prNum}${pathPart}` : `PR review${pathPart}`;

  return {
    id: `gh_review_${repoSlug(repoFullName)}_${comment.id}`,
    timestamp: normalizeIsoTimestamp(comment.created_at, fallbackIso),
    team: repoFullName,
    person: comment.user?.login?.trim() || "github-reviewer",
    toolSource: "GitHub",
    title: `Review comment on ${titleTarget}`,
    description: buildDescription([truncateText(comment.body, 320), comment.html_url]),
    minutesSpent: estimateReviewCommentMinutes(comment.body),
    minutesEstimated: true
  };
}

export function mapCommitToActivity(
  repoFullName: string,
  commitItem: GitHubCommitItem,
  fallbackIso: string
): NewActivity {
  const lines = commitItem.commit.message
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const firstLine = lines[0] ?? "(no commit message)";
  const restLines = lines.slice(1).join(" ");
  const person =
    commitItem.author?.login?.trim() ||
    commitItem.commit.author?.name?.trim() ||
    "github-committer";

  return {
    id: `gh_commit_${repoSlug(repoFullName)}_${commitItem.sha.slice(0, 12)}`,
    timestamp: normalizeIsoTimestamp(commitItem.commit.author?.date, fallbackIso),
    team: repoFullName,
    person,
    toolSource: "GitHub",
    title: `Commit ${commitItem.sha.slice(0, 7)}: ${truncateText(firstLine, 140)}`,
    description: buildDescription([
      restLines.length > 0 ? truncateText(restLines, 260) : firstLine,
      commitItem.html_url
    ]),
    minutesSpent: estimateCommitMinutes(commitItem.commit.message),
    minutesEstimated: true
  };
}

function getHeaderValue(
  headers: GitHubResponseHeaders | undefined,
  key: string
): string | undefined {
  if (headers === undefined) {
    return undefined;
  }
  const target = key.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target && v !== undefined) {
      return String(v);
    }
  }
  return undefined;
}

function parseRateLimitHeaders(headers: GitHubResponseHeaders | undefined): GitHubRateLimitInfo {
  const remainingRaw = getHeaderValue(headers, "x-ratelimit-remaining");
  const resetRaw = getHeaderValue(headers, "x-ratelimit-reset");

  let remaining: number | null = null;
  if (remainingRaw !== undefined && /^\d+$/.test(remainingRaw.trim())) {
    remaining = Number(remainingRaw.trim());
  }

  let resetAt: string | null = null;
  if (resetRaw !== undefined && /^\d+$/.test(resetRaw.trim())) {
    const epochSeconds = Number(resetRaw.trim());
    if (Number.isFinite(epochSeconds) && epochSeconds > 0) {
      resetAt = new Date(epochSeconds * 1000).toISOString();
    }
  }

  return { remaining, resetAt };
}

function parseRetryAfterMs(
  headers: GitHubResponseHeaders | undefined,
  nowMs: number
): number | null {
  const retryAfterRaw = getHeaderValue(headers, "retry-after");
  if (retryAfterRaw === undefined) {
    return null;
  }
  const trimmed = retryAfterRaw.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.max(0, Number(trimmed) * 1000);
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }
  return null;
}

function hasNextPage(
  headers: GitHubResponseHeaders | undefined,
  pageLength: number,
  perPage: number
): boolean {
  if (pageLength === 0) {
    return false;
  }
  const link = getHeaderValue(headers, "link");
  if (link !== undefined) {
    return /rel=["']?next["']?/i.test(link);
  }
  return pageLength >= perPage;
}

interface HttpErrorShape {
  readonly status?: number;
  readonly message?: string;
  readonly response?: {
    readonly headers?: GitHubResponseHeaders;
  };
}

function asHttpErrorShape(cause: unknown): HttpErrorShape {
  if (typeof cause === "object" && cause !== null) {
    return cause as HttpErrorShape;
  }
  return {};
}

export function createGitHubConnector(options: CreateGitHubConnectorOptions): GitHubConnector {
  const perPage = options.perPage ?? DEFAULT_PER_PAGE;
  const maxPagesPerEndpoint = options.maxPagesPerEndpoint ?? DEFAULT_MAX_PAGES_PER_ENDPOINT;
  const lowRateLimitThreshold = options.lowRateLimitThreshold ?? DEFAULT_LOW_RATE_LIMIT_THRESHOLD;
  const maxRateLimitWaitMs = options.maxRateLimitWaitMs ?? DEFAULT_MAX_RATE_LIMIT_WAIT_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseRetryDelayMs = options.baseRetryDelayMs ?? DEFAULT_BASE_RETRY_DELAY_MS;
  const sleepImpl = options.sleepImpl ?? defaultSleep;
  const nowImpl = options.nowImpl ?? (() => new Date());

  let inFlightSync = false;

  function buildClient(): Result<OctokitClientLike, GitHubSyncError> {
    if (options.token === undefined || options.token.trim().length === 0) {
      return err({
        kind: "not_configured",
        message: "GITHUB_TOKEN is not configured; set a fine-grained read-only token in environment"
      });
    }

    if (options.octokitFactory !== undefined) {
      return ok(options.octokitFactory(options.token));
    }

    const client = new Octokit({
      auth: options.token,
      userAgent: "autostep-mini-github-connector/1.0",
      ...(options.fetchImpl !== undefined ? { request: { fetch: options.fetchImpl } } : {})
    });
    return ok(client as unknown as OctokitClientLike);
  }

  function resolveRepos(overrideRepos?: readonly string[]): Result<string[], GitHubSyncError> {
    const candidate = overrideRepos !== undefined ? [...overrideRepos] : [...options.repos];
    if (candidate.length === 0) {
      return err({
        kind: "not_configured",
        message: "GITHUB_REPOS is empty; configure comma-separated owner/repo entries or pass repos"
      });
    }

    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const raw of candidate) {
      const repo = raw.trim();
      if (!GITHUB_REPO_PATTERN.test(repo)) {
        return err({
          kind: "invalid_input",
          message: `Invalid repository "${raw}"; expected "owner/repo" format`
        });
      }
      if (!seen.has(repo)) {
        seen.add(repo);
        deduped.push(repo);
      }
    }

    return ok(deduped);
  }

  async function requestWithRateLimit<T>(
    label: string,
    latestRateLimit: { remaining: number | null; resetAt: string | null },
    fn: () => Promise<GitHubPagedResponse<T>>
  ): Promise<Result<GitHubPagedResponse<T>, GitHubSyncError>> {
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      try {
        const res = await fn();
        const rateInfo = parseRateLimitHeaders(res.headers);
        if (rateInfo.remaining !== null) {
          latestRateLimit.remaining = rateInfo.remaining;
        }
        if (rateInfo.resetAt !== null) {
          latestRateLimit.resetAt = rateInfo.resetAt;
        }

        // Proactively pace requests when remaining GitHub quota approaches exhaustion.
        if (
          rateInfo.remaining !== null &&
          rateInfo.remaining <= lowRateLimitThreshold &&
          rateInfo.resetAt !== null
        ) {
          const resetMs = Date.parse(rateInfo.resetAt);
          const nowMs = nowImpl().getTime();
          const waitMs = Math.max(0, resetMs - nowMs);
          if (waitMs > 0) {
            if (rateInfo.remaining === 0 && waitMs > maxRateLimitWaitMs) {
              return err({
                kind: "rate_limited",
                message: `GitHub API rate limit exhausted during ${label}; resets at ${rateInfo.resetAt}`
              });
            }
            const boundedWait = Math.min(waitMs, maxRateLimitWaitMs);
            options.logger.warn(
              {
                connector: GITHUB_CONNECTOR_NAME,
                remaining: rateInfo.remaining,
                waitMs: boundedWait
              },
              "GitHub rate limit low; backing off before next request"
            );
            await sleepImpl(boundedWait);
          }
        }

        return ok(res);
      } catch (cause: unknown) {
        const httpErr = asHttpErrorShape(cause);
        const status = httpErr.status;
        const headers = httpErr.response?.headers;
        const rawMsg = cause instanceof Error ? cause.message : String(cause);
        const cleanMsg = sanitizeSecret(rawMsg, options.token);

        const rateInfo = parseRateLimitHeaders(headers);
        if (rateInfo.remaining !== null) {
          latestRateLimit.remaining = rateInfo.remaining;
        }
        if (rateInfo.resetAt !== null) {
          latestRateLimit.resetAt = rateInfo.resetAt;
        }

        if (
          status === 401 ||
          (status === 403 && rateInfo.remaining !== 0 && !/rate limit/i.test(cleanMsg))
        ) {
          return err({
            kind: "auth_error",
            message: `GitHub authentication/permission error (${status}) during ${label}: ${cleanMsg}`
          });
        }

        const isRateLimited =
          status === 429 ||
          (status === 403 && (rateInfo.remaining === 0 || /rate limit/i.test(cleanMsg)));
        const isTransient = status !== undefined && status >= 500;

        if ((isRateLimited || isTransient) && attempt < maxRetries) {
          const nowMs = nowImpl().getTime();
          const retryAfterMs = parseRetryAfterMs(headers, nowMs);
          let waitMs = baseRetryDelayMs * Math.pow(2, attempt);
          if (retryAfterMs !== null) {
            waitMs = retryAfterMs;
          } else if (isRateLimited && rateInfo.resetAt !== null) {
            waitMs = Math.max(waitMs, Date.parse(rateInfo.resetAt) - nowMs);
          }

          if (waitMs > maxRateLimitWaitMs) {
            return err({
              kind: isRateLimited ? "rate_limited" : "upstream_error",
              message: `GitHub wait (${Math.ceil(waitMs / 1000)}s) exceeds max wait window during ${label}: ${cleanMsg}`
            });
          }

          options.logger.warn(
            {
              connector: GITHUB_CONNECTOR_NAME,
              label,
              status,
              attempt: attempt + 1,
              waitMs
            },
            "Retrying GitHub request after rate-limit or transient failure"
          );
          await sleepImpl(waitMs);
          continue;
        }

        if (isRateLimited) {
          return err({
            kind: "rate_limited",
            message: `GitHub API rate limit exceeded during ${label}: ${cleanMsg}`
          });
        }

        return err({
          kind: "upstream_error",
          message: `GitHub API error during ${label}: ${cleanMsg}`
        });
      }
    }

    return err({
      kind: "upstream_error",
      message: `GitHub API request exhausted retries during ${label}`
    });
  }

  async function sync(
    request?: GitHubSyncRequest
  ): Promise<Result<GitHubSyncResult, GitHubSyncError>> {
    if (inFlightSync) {
      return err({
        kind: "in_progress",
        message: "GitHub sync is already in progress"
      });
    }

    const clientRes = buildClient();
    if (!clientRes.ok) {
      return err(clientRes.error);
    }

    const reposRes = resolveRepos(request?.repos);
    if (!reposRes.ok) {
      return err(reposRes.error);
    }

    let explicitSince: string | undefined;
    if (request?.since !== undefined) {
      const parsedMs = Date.parse(request.since);
      if (Number.isNaN(parsedMs)) {
        return err({
          kind: "invalid_input",
          message: `Invalid "since" timestamp "${request.since}"; expected ISO-8601 date/time`
        });
      }
      explicitSince = new Date(parsedMs).toISOString();
    }

    const stateRes = getConnectorSyncState(options.db, GITHUB_CONNECTOR_NAME);
    if (!stateRes.ok) {
      return err({ kind: "db_error", message: stateRes.error.message });
    }

    const effectiveSince = explicitSince ?? stateRes.value?.lastSyncedAt ?? null;
    const repos = reposRes.value;
    const octokit = clientRes.value;
    const syncStartedAt = nowImpl().toISOString();
    const latestRateLimit: { remaining: number | null; resetAt: string | null } = {
      remaining: stateRes.value?.rateLimitRemaining ?? null,
      resetAt: stateRes.value?.rateLimitResetAt ?? null
    };

    inFlightSync = true;
    markConnectorSyncStarted(options.db, GITHUB_CONNECTOR_NAME, {
      repos,
      since: effectiveSince
    });

    try {
      const enabledKinds = new Set<GitHubSyncKind>(request?.kinds ?? GITHUB_SYNC_KINDS);
      const candidates: NewActivity[] = [];
      const breakdown: GitHubRepoSyncCounts[] = [];

      for (const fullRepo of repos) {
        const [owner = "", repo = ""] = fullRepo.split("/");
        let issueCount = 0;
        let prCount = 0;
        let reviewCommentCount = 0;
        let commitCount = 0;

        // 1. Issues (GitHub's /issues endpoint includes PRs, so exclude items with pull_request set)
        if (enabledKinds.has("issues")) {
          for (let page = 1; page <= maxPagesPerEndpoint; page += 1) {
            const pageRes = await requestWithRateLimit(
              `issues(${fullRepo},p${page})`,
              latestRateLimit,
              () =>
                octokit.rest.issues.listForRepo({
                  owner,
                  repo,
                  state: "all",
                  sort: "updated",
                  direction: "desc",
                  per_page: perPage,
                  page,
                  ...(effectiveSince !== null ? { since: effectiveSince } : {})
                })
            );
            if (!pageRes.ok) {
              markConnectorSyncError(options.db, {
                connector: GITHUB_CONNECTOR_NAME,
                errorMessage: pageRes.error.message,
                rateLimitRemaining: latestRateLimit.remaining,
                rateLimitResetAt: latestRateLimit.resetAt
              });
              return err(pageRes.error);
            }

            for (const issue of pageRes.value.data) {
              if (issue.pull_request !== undefined) {
                continue;
              }
              candidates.push(mapIssueToActivity(fullRepo, issue, syncStartedAt));
              issueCount += 1;
            }

            if (!hasNextPage(pageRes.value.headers, pageRes.value.data.length, perPage)) {
              break;
            }
          }
        }

        // 2. Pull requests (/pulls has no `since` query param, so stop descending pagination once updated_at < since)
        if (enabledKinds.has("pull_requests")) {
          const sinceMs = effectiveSince !== null ? Date.parse(effectiveSince) : null;
          for (let page = 1; page <= maxPagesPerEndpoint; page += 1) {
            const pageRes = await requestWithRateLimit(
              `pulls(${fullRepo},p${page})`,
              latestRateLimit,
              () =>
                octokit.rest.pulls.list({
                  owner,
                  repo,
                  state: "all",
                  sort: "updated",
                  direction: "desc",
                  per_page: perPage,
                  page
                })
            );
            if (!pageRes.ok) {
              markConnectorSyncError(options.db, {
                connector: GITHUB_CONNECTOR_NAME,
                errorMessage: pageRes.error.message,
                rateLimitRemaining: latestRateLimit.remaining,
                rateLimitResetAt: latestRateLimit.resetAt
              });
              return err(pageRes.error);
            }

            let reachedOlderThanSince = false;
            for (const pr of pageRes.value.data) {
              if (sinceMs !== null) {
                const updatedMs = Date.parse(pr.updated_at);
                if (!Number.isNaN(updatedMs) && updatedMs < sinceMs) {
                  reachedOlderThanSince = true;
                  break;
                }
              }
              candidates.push(mapPullRequestToActivity(fullRepo, pr, syncStartedAt));
              prCount += 1;
            }

            if (
              reachedOlderThanSince ||
              !hasNextPage(pageRes.value.headers, pageRes.value.data.length, perPage)
            ) {
              break;
            }
          }
        }

        // 3. Pull request review comments
        if (enabledKinds.has("review_comments")) {
          for (let page = 1; page <= maxPagesPerEndpoint; page += 1) {
            const pageRes = await requestWithRateLimit(
              `reviewComments(${fullRepo},p${page})`,
              latestRateLimit,
              () =>
                octokit.rest.pulls.listReviewCommentsForRepo({
                  owner,
                  repo,
                  sort: "updated",
                  direction: "desc",
                  per_page: perPage,
                  page,
                  ...(effectiveSince !== null ? { since: effectiveSince } : {})
                })
            );
            if (!pageRes.ok) {
              markConnectorSyncError(options.db, {
                connector: GITHUB_CONNECTOR_NAME,
                errorMessage: pageRes.error.message,
                rateLimitRemaining: latestRateLimit.remaining,
                rateLimitResetAt: latestRateLimit.resetAt
              });
              return err(pageRes.error);
            }

            for (const comment of pageRes.value.data) {
              candidates.push(mapReviewCommentToActivity(fullRepo, comment, syncStartedAt));
              reviewCommentCount += 1;
            }

            if (!hasNextPage(pageRes.value.headers, pageRes.value.data.length, perPage)) {
              break;
            }
          }
        }

        // 4. Commits
        if (enabledKinds.has("commits")) {
          for (let page = 1; page <= maxPagesPerEndpoint; page += 1) {
            const pageRes = await requestWithRateLimit(
              `commits(${fullRepo},p${page})`,
              latestRateLimit,
              () =>
                octokit.rest.repos.listCommits({
                  owner,
                  repo,
                  per_page: perPage,
                  page,
                  ...(effectiveSince !== null ? { since: effectiveSince } : {})
                })
            );
            if (!pageRes.ok) {
              markConnectorSyncError(options.db, {
                connector: GITHUB_CONNECTOR_NAME,
                errorMessage: pageRes.error.message,
                rateLimitRemaining: latestRateLimit.remaining,
                rateLimitResetAt: latestRateLimit.resetAt
              });
              return err(pageRes.error);
            }

            for (const commit of pageRes.value.data) {
              candidates.push(mapCommitToActivity(fullRepo, commit, syncStartedAt));
              commitCount += 1;
            }

            if (!hasNextPage(pageRes.value.headers, pageRes.value.data.length, perPage)) {
              break;
            }
          }
        }

        breakdown.push({
          repo: fullRepo,
          issues: issueCount,
          pull_requests: prCount,
          review_comments: reviewCommentCount,
          commits: commitCount
        });
      }

      const importRes = importActivitiesTransactional(
        options.db,
        candidates,
        computeActivityDedupHash
      );
      if (!importRes.ok) {
        markConnectorSyncError(options.db, {
          connector: GITHUB_CONNECTOR_NAME,
          errorMessage: importRes.error.message,
          rateLimitRemaining: latestRateLimit.remaining,
          rateLimitResetAt: latestRateLimit.resetAt
        });
        return err({ kind: "db_error", message: importRes.error.message });
      }

      const finishedAt = nowImpl().toISOString();
      const saveStateRes = markConnectorSyncSuccess(options.db, {
        connector: GITHUB_CONNECTOR_NAME,
        lastSyncedAt: finishedAt,
        itemsDelta: importRes.value.inserted,
        rateLimitRemaining: latestRateLimit.remaining,
        rateLimitResetAt: latestRateLimit.resetAt,
        metadata: {
          repos,
          since: effectiveSince,
          lastFetched: candidates.length,
          lastInserted: importRes.value.inserted,
          lastSkipped: importRes.value.skipped
        }
      });
      if (!saveStateRes.ok) {
        return err({ kind: "db_error", message: saveStateRes.error.message });
      }

      options.logger.info(
        {
          connector: GITHUB_CONNECTOR_NAME,
          repos,
          since: effectiveSince,
          fetched: candidates.length,
          inserted: importRes.value.inserted,
          skipped: importRes.value.skipped,
          rateLimitRemaining: latestRateLimit.remaining
        },
        "GitHub connector sync completed"
      );

      return ok({
        connector: "github",
        synced_at: finishedAt,
        since: effectiveSince,
        repositories: repos,
        fetched: candidates.length,
        inserted: importRes.value.inserted,
        skipped: importRes.value.skipped,
        breakdown,
        rate_limit: {
          remaining: latestRateLimit.remaining,
          reset_at: latestRateLimit.resetAt
        }
      });
    } finally {
      inFlightSync = false;
    }
  }

  function getStatus(): Result<GitHubConnectorStatus, GitHubSyncError> {
    const stateRes = getConnectorSyncState(options.db, GITHUB_CONNECTOR_NAME);
    if (!stateRes.ok) {
      return err({ kind: "db_error", message: stateRes.error.message });
    }

    const row = stateRes.value;
    const tokenConfigured = options.token !== undefined && options.token.trim().length > 0;
    const configured = tokenConfigured && options.repos.length > 0;

    return ok({
      connector: "github",
      configured,
      token_configured: tokenConfigured,
      repos: [...options.repos],
      status: inFlightSync ? "syncing" : (row?.status ?? "idle"),
      last_synced_at: row?.lastSyncedAt ?? null,
      last_error: row?.lastError ?? null,
      total_items_synced: row?.totalItemsSynced ?? 0,
      rate_limit_remaining: row?.rateLimitRemaining ?? null,
      rate_limit_reset_at: row?.rateLimitResetAt ?? null,
      updated_at: row?.updatedAt ?? null
    });
  }

  return {
    sync,
    getStatus
  };
}

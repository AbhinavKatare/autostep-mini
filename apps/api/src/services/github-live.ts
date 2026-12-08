import type {
  RepoActivitySummaryResponse,
  RepoIssueItem,
  RepoIssuesResponse
} from "@autostep-mini/tools";
import { Octokit } from "@octokit/rest";
import { and, eq, gte } from "drizzle-orm";
import {
  estimateCommitMinutes,
  estimateIssueMinutes,
  estimatePullRequestMinutes
} from "../connectors/github.js";
import type { Db } from "../db/client.js";
import { activities, clusters } from "../db/schema.js";
import type { AppError } from "../errors.js";
import { err, ok, type Result } from "../result.js";
import {
  noteRecordedFallback,
  readRecordedJson,
  recordedCacheKey,
  writeRecordedJson
} from "./demo-recorded.js";

const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_SUMMARY_PAGES_PER_KIND = 3;
const MAX_ISSUE_PAGES = 5;

export interface GitHubLiveClient {
  listRepoIssues(params: {
    readonly repo: string;
    readonly state?: "open" | "closed" | "all";
    readonly label?: string;
    readonly limit?: number;
  }): Promise<Result<RepoIssuesResponse, AppError>>;
  summarizeRecentActivity(params: {
    readonly repo: string;
    readonly days: number;
  }): Promise<Result<RepoActivitySummaryResponse, AppError>>;
}

export interface CreateGitHubLiveServiceOptions {
  readonly db: Db;
  readonly token?: string;
  readonly fetchImpl?: typeof fetch;
  readonly nowImpl?: () => Date;
  readonly cacheDir?: string;
  readonly recordedFallback?: boolean;
}

interface HttpErrorShape {
  readonly status?: number;
  readonly message?: string;
  readonly response?: {
    readonly headers?: Readonly<Record<string, string | number | undefined>>;
  };
}

function sanitizeGitHubError(rawMessage: string, token?: string): string {
  let clean = rawMessage;
  if (token !== undefined && token.length > 0) {
    clean = clean.split(token).join("[REDACTED]");
  }
  return clean
    .replace(/\bgh[psuor]_[A-Za-z0-9_]+\b/g, "[REDACTED]")
    .replace(/github_pat_[A-Za-z0-9_]+/g, "[REDACTED]");
}

function parseRepoSlug(
  rawRepo: string
): Result<{ readonly owner: string; readonly repo: string }, AppError> {
  const trimmed = rawRepo.trim();
  if (!GITHUB_REPO_PATTERN.test(trimmed)) {
    return err({
      statusCode: 400,
      code: "VALIDATION_ERROR",
      message: `Invalid repository "${rawRepo}"; expected "owner/repo" format`
    });
  }
  const [owner = "", repo = ""] = trimmed.split("/");
  return ok({ owner, repo });
}

function mapGitHubApiError(cause: unknown, action: string, token?: string): AppError {
  const shape =
    typeof cause === "object" && cause !== null
      ? (cause as HttpErrorShape)
      : ({} as HttpErrorShape);
  const status = shape.status;
  const rawMessage = cause instanceof Error ? cause.message : String(cause);
  const cleanMessage = sanitizeGitHubError(rawMessage, token);

  if (status === 404) {
    return {
      statusCode: 404,
      code: "NOT_FOUND",
      message: `GitHub resource not found during ${action}: ${cleanMessage}`
    };
  }
  if (status === 429) {
    return {
      statusCode: 429,
      code: "UPSTREAM_ERROR",
      message: `GitHub API rate limit exceeded during ${action}: ${cleanMessage}`
    };
  }
  if (status === 401 || status === 403) {
    const remaining = shape.response?.headers?.["x-ratelimit-remaining"];
    if (remaining === "0" || remaining === 0 || /rate limit/i.test(cleanMessage)) {
      return {
        statusCode: 429,
        code: "UPSTREAM_ERROR",
        message: `GitHub API rate limit exceeded during ${action}: ${cleanMessage}`
      };
    }
    return {
      statusCode: 502,
      code: "UPSTREAM_ERROR",
      message: `GitHub authentication/permission error (${status}) during ${action}: ${cleanMessage}`
    };
  }
  return {
    statusCode: 502,
    code: "UPSTREAM_ERROR",
    message: `GitHub API error during ${action}: ${cleanMessage}`
  };
}

function extractLabelNames(
  labels: ReadonlyArray<string | { readonly name?: string | null }> | undefined
): string[] {
  if (!labels) return [];
  const out: string[] = [];
  for (const label of labels) {
    if (typeof label === "string") {
      const trimmed = label.trim();
      if (trimmed.length > 0) out.push(trimmed);
    } else if (typeof label.name === "string" && label.name.trim().length > 0) {
      out.push(label.name.trim());
    }
  }
  return out;
}

function formatCommitHeadline(message: string): string {
  const firstLine = message.split(/\r?\n/, 1)[0]?.trim() ?? "";
  return firstLine.length > 140
    ? `${firstLine.slice(0, 137)}...`
    : firstLine || "(no commit message)";
}

function incrementCount(map: Map<string, number>, key: string): void {
  if (key.trim().length === 0) return;
  map.set(key, (map.get(key) ?? 0) + 1);
}

function readSyncedDbContext(
  db: Db,
  repoFullName: string,
  windowStartIso: string
): RepoActivitySummaryResponse["synced_db_context"] {
  const rows = db
    .select({
      clusterId: activities.clusterId,
      clusterLabel: clusters.label
    })
    .from(activities)
    .leftJoin(clusters, eq(activities.clusterId, clusters.id))
    .where(and(eq(activities.team, repoFullName), gte(activities.timestamp, windowStartIso)))
    .all();

  const clusterCounts = new Map<number, { readonly label: string; count: number }>();
  for (const row of rows) {
    if (row.clusterId !== null && row.clusterLabel !== null) {
      const existing = clusterCounts.get(row.clusterId);
      if (existing) {
        existing.count += 1;
      } else {
        clusterCounts.set(row.clusterId, { label: row.clusterLabel, count: 1 });
      }
    }
  }

  const topClusters = [...clusterCounts.entries()]
    .map(([clusterId, entry]) => ({
      cluster_id: clusterId,
      label: entry.label,
      count: entry.count
    }))
    .sort((a, b) => b.count - a.count || a.cluster_id - b.cluster_id)
    .slice(0, 5);

  return {
    activities_in_window: rows.length,
    top_clusters: topClusters
  };
}

export function createGitHubLiveService(options: CreateGitHubLiveServiceOptions): GitHubLiveClient {
  const nowImpl = options.nowImpl ?? (() => new Date());
  const recordedFallback = options.recordedFallback === true;

  function buildOctokit(): Octokit {
    const token = options.token?.trim();
    return new Octokit({
      ...(token && token.length > 0 ? { auth: token } : {}),
      userAgent: "autostep-mini-github-live/1.0",
      ...(options.fetchImpl !== undefined ? { request: { fetch: options.fetchImpl } } : {})
    });
  }

  return {
    async listRepoIssues(params): Promise<Result<RepoIssuesResponse, AppError>> {
      const parsedRepo = parseRepoSlug(params.repo);
      if (!parsedRepo.ok) {
        return parsedRepo;
      }

      const state = params.state ?? "open";
      const limit = Math.max(1, Math.min(100, params.limit ?? 20));
      const label = params.label?.trim();
      const octokit = buildOctokit();
      const perPage = Math.min(100, Math.max(limit * 2, 20));
      const items: RepoIssueItem[] = [];
      const cacheKey = recordedCacheKey([
        "github-live-issues",
        params.repo,
        state,
        label ?? "",
        limit
      ]);

      try {
        for (let page = 1; page <= MAX_ISSUE_PAGES && items.length < limit; page += 1) {
          const res = await octokit.rest.issues.listForRepo({
            owner: parsedRepo.value.owner,
            repo: parsedRepo.value.repo,
            state,
            ...(label && label.length > 0 ? { labels: label } : {}),
            sort: "updated",
            direction: "desc",
            per_page: perPage,
            page
          });

          for (const raw of res.data) {
            if (raw.pull_request !== undefined) {
              continue;
            }
            items.push({
              number: raw.number,
              title: raw.title,
              state: raw.state,
              author: raw.user?.login?.trim() || "unknown",
              labels: extractLabelNames(raw.labels),
              comments_count: typeof raw.comments === "number" ? raw.comments : 0,
              created_at: raw.created_at,
              updated_at: raw.updated_at,
              closed_at: raw.closed_at ?? null,
              url:
                raw.html_url ??
                `https://github.com/${parsedRepo.value.owner}/${parsedRepo.value.repo}/issues/${raw.number}`
            });
            if (items.length >= limit) {
              break;
            }
          }

          if (res.data.length < perPage) {
            break;
          }
        }
      } catch (cause: unknown) {
        const cached = recordedFallback
          ? await readRecordedJson<RepoIssuesResponse>(options.cacheDir, cacheKey)
          : undefined;
        if (cached !== undefined) {
          noteRecordedFallback("github", `listRepoIssues(${params.repo})`);
          return ok(cached);
        }
        return err(mapGitHubApiError(cause, `listRepoIssues(${params.repo})`, options.token));
      }

      const response: RepoIssuesResponse = {
        repo: `${parsedRepo.value.owner}/${parsedRepo.value.repo}`,
        state,
        label: label && label.length > 0 ? label : null,
        total: items.length,
        items
      };
      await writeRecordedJson(options.cacheDir, cacheKey, response);
      return ok(response);
    },

    async summarizeRecentActivity(params): Promise<Result<RepoActivitySummaryResponse, AppError>> {
      const parsedRepo = parseRepoSlug(params.repo);
      if (!parsedRepo.ok) {
        return parsedRepo;
      }

      const days = Math.max(1, Math.min(90, Math.round(params.days)));
      const windowEnd = nowImpl();
      const windowStartMs = windowEnd.getTime() - days * 86_400_000;
      const windowStartIso = new Date(windowStartMs).toISOString();
      const windowEndIso = windowEnd.toISOString();
      const fullRepo = `${parsedRepo.value.owner}/${parsedRepo.value.repo}`;
      const octokit = buildOctokit();
      const cacheKey = recordedCacheKey(["github-live-summary", params.repo, days]);

      const contributorCounts = new Map<string, number>();
      const labelCounts = new Map<string, number>();
      const highlights: RepoActivitySummaryResponse["recent_highlights"][number][] = [];

      let issuesUpdated = 0;
      let issuesOpened = 0;
      let issuesClosed = 0;
      let pullsUpdated = 0;
      let pullsOpened = 0;
      let pullsMerged = 0;
      let commitsCount = 0;
      let estimatedActiveMinutes = 0;

      try {
        // 1. Issues updated in lookback window (excluding pull requests)
        for (let page = 1; page <= MAX_SUMMARY_PAGES_PER_KIND; page += 1) {
          const res = await octokit.rest.issues.listForRepo({
            owner: parsedRepo.value.owner,
            repo: parsedRepo.value.repo,
            state: "all",
            sort: "updated",
            direction: "desc",
            since: windowStartIso,
            per_page: 100,
            page
          });

          for (const issue of res.data) {
            if (issue.pull_request !== undefined) {
              continue;
            }
            const updatedMs = Date.parse(issue.updated_at);
            if (!Number.isNaN(updatedMs) && updatedMs < windowStartMs) {
              continue;
            }

            issuesUpdated += 1;
            const createdMs = Date.parse(issue.created_at);
            if (!Number.isNaN(createdMs) && createdMs >= windowStartMs) {
              issuesOpened += 1;
            }
            const closedMs = issue.closed_at !== null ? Date.parse(issue.closed_at) : Number.NaN;
            if (!Number.isNaN(closedMs) && closedMs >= windowStartMs) {
              issuesClosed += 1;
            }

            const author = issue.user?.login?.trim() || "unknown";
            incrementCount(contributorCounts, author);
            for (const label of extractLabelNames(issue.labels)) {
              incrementCount(labelCounts, label);
            }
            estimatedActiveMinutes += estimateIssueMinutes(issue.created_at, issue.closed_at);
            highlights.push({
              kind: "issue",
              ref: `#${issue.number}`,
              title: issue.title,
              author,
              state: issue.state,
              timestamp: issue.updated_at,
              url: issue.html_url ?? `https://github.com/${fullRepo}/issues/${issue.number}`
            });
          }

          if (res.data.length < 100) {
            break;
          }
        }

        // 2. Pull requests updated in lookback window
        for (let page = 1; page <= MAX_SUMMARY_PAGES_PER_KIND; page += 1) {
          const res = await octokit.rest.pulls.list({
            owner: parsedRepo.value.owner,
            repo: parsedRepo.value.repo,
            state: "all",
            sort: "updated",
            direction: "desc",
            per_page: 100,
            page
          });

          let reachedOlder = false;
          for (const pr of res.data) {
            const updatedMs = Date.parse(pr.updated_at);
            if (!Number.isNaN(updatedMs) && updatedMs < windowStartMs) {
              reachedOlder = true;
              break;
            }

            pullsUpdated += 1;
            const createdMs = Date.parse(pr.created_at);
            if (!Number.isNaN(createdMs) && createdMs >= windowStartMs) {
              pullsOpened += 1;
            }
            const mergedMs = pr.merged_at !== null ? Date.parse(pr.merged_at) : Number.NaN;
            if (!Number.isNaN(mergedMs) && mergedMs >= windowStartMs) {
              pullsMerged += 1;
            }

            const author = pr.user?.login?.trim() || "unknown";
            incrementCount(contributorCounts, author);
            for (const label of extractLabelNames(pr.labels)) {
              incrementCount(labelCounts, label);
            }
            estimatedActiveMinutes += estimatePullRequestMinutes(
              pr.created_at,
              pr.closed_at,
              pr.merged_at
            );
            highlights.push({
              kind: "pull_request",
              ref: `#${pr.number}`,
              title: pr.title,
              author,
              state: pr.merged_at !== null ? "merged" : pr.state,
              timestamp: pr.updated_at,
              url: pr.html_url ?? `https://github.com/${fullRepo}/pull/${pr.number}`
            });
          }

          if (reachedOlder || res.data.length < 100) {
            break;
          }
        }

        // 3. Commits in lookback window
        for (let page = 1; page <= MAX_SUMMARY_PAGES_PER_KIND; page += 1) {
          const res = await octokit.rest.repos.listCommits({
            owner: parsedRepo.value.owner,
            repo: parsedRepo.value.repo,
            since: windowStartIso,
            until: windowEndIso,
            per_page: 100,
            page
          });

          for (const commit of res.data) {
            const commitTs = commit.commit.author?.date ?? windowEndIso;
            commitsCount += 1;
            const author =
              commit.author?.login?.trim() || commit.commit.author?.name?.trim() || "unknown";
            incrementCount(contributorCounts, author);
            estimatedActiveMinutes += estimateCommitMinutes(commit.commit.message);
            highlights.push({
              kind: "commit",
              ref: commit.sha.slice(0, 7),
              title: formatCommitHeadline(commit.commit.message),
              author,
              state: "committed",
              timestamp: commitTs,
              url: commit.html_url ?? `https://github.com/${fullRepo}/commit/${commit.sha}`
            });
          }

          if (res.data.length < 100) {
            break;
          }
        }
      } catch (cause: unknown) {
        const cached = recordedFallback
          ? await readRecordedJson<RepoActivitySummaryResponse>(options.cacheDir, cacheKey)
          : undefined;
        if (cached !== undefined) {
          noteRecordedFallback("github", `summarizeRecentActivity(${fullRepo})`);
          return ok(cached);
        }
        return err(mapGitHubApiError(cause, `summarizeRecentActivity(${fullRepo})`, options.token));
      }

      const topContributors = [...contributorCounts.entries()]
        .map(([login, items]) => ({ login, items }))
        .sort((a, b) => b.items - a.items || a.login.localeCompare(b.login))
        .slice(0, 5);

      const topLabels = [...labelCounts.entries()]
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        .slice(0, 8);

      const recentHighlights = highlights
        .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
        .slice(0, 8);

      const response: RepoActivitySummaryResponse = {
        repo: fullRepo,
        days,
        window_start: windowStartIso,
        window_end: windowEndIso,
        totals: {
          issues_updated: issuesUpdated,
          issues_opened: issuesOpened,
          issues_closed: issuesClosed,
          pull_requests_updated: pullsUpdated,
          pull_requests_opened: pullsOpened,
          pull_requests_merged: pullsMerged,
          commits: commitsCount,
          estimated_active_minutes: estimatedActiveMinutes,
          unique_contributors: contributorCounts.size
        },
        top_contributors: topContributors,
        top_labels: topLabels,
        recent_highlights: recentHighlights,
        synced_db_context: readSyncedDbContext(options.db, fullRepo, windowStartIso)
      };
      await writeRecordedJson(options.cacheDir, cacheKey, response);
      return ok(response);
    }
  };
}

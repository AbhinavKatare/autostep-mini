import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { GITHUB_SYNC_KINDS, type GitHubSyncError } from "../../connectors/github.js";
import { CONNECTOR_SYNC_STATUSES } from "../../db/schema.js";
import { formatErrorEnvelope, OPENAPI_ERROR_RESPONSE_SCHEMA } from "../../errors.js";

const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const GitHubRepoIssuesQuerySchema = z.object({
  repo: z.string().trim().regex(GITHUB_REPO_PATTERN, 'repo must match "owner/repo" format'),
  state: z.enum(["open", "closed", "all"]).default("open"),
  label: z.preprocess(
    (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
    z.string().trim().min(1).max(100).optional()
  ),
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

const GitHubActivitySummaryQuerySchema = z.object({
  repo: z.string().trim().regex(GITHUB_REPO_PATTERN, 'repo must match "owner/repo" format'),
  days: z.coerce.number().int().min(1).max(90)
});

const SyncGitHubBodySchema = z
  .object({
    since: z
      .string()
      .trim()
      .min(1, "since must not be empty")
      .refine((val) => !Number.isNaN(Date.parse(val)), {
        message: "since must be a valid ISO-8601 date/time string"
      })
      .optional(),
    repos: z
      .array(z.string().trim().regex(GITHUB_REPO_PATTERN, 'repo must match "owner/repo" format'))
      .min(1, "repos must contain at least one repository when provided")
      .max(25)
      .optional(),
    kinds: z
      .array(z.enum(GITHUB_SYNC_KINDS))
      .min(1, "kinds must contain at least one item type when provided")
      .max(4)
      .optional()
  })
  .strict();

function sendGitHubError(reply: FastifyReply, syncError: GitHubSyncError): FastifyReply {
  switch (syncError.kind) {
    case "not_configured":
      return reply
        .status(400)
        .send(formatErrorEnvelope("CONNECTOR_NOT_CONFIGURED", syncError.message));
    case "invalid_input":
      return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", syncError.message));
    case "in_progress":
      return reply.status(409).send(formatErrorEnvelope("SYNC_IN_PROGRESS", syncError.message));
    case "rate_limited":
      return reply.status(429).send(formatErrorEnvelope("GITHUB_RATE_LIMITED", syncError.message));
    case "auth_error":
      return reply.status(502).send(formatErrorEnvelope("GITHUB_AUTH_ERROR", syncError.message));
    case "upstream_error":
      return reply
        .status(502)
        .send(formatErrorEnvelope("GITHUB_UPSTREAM_ERROR", syncError.message));
    case "db_error":
      return reply.status(500).send(formatErrorEnvelope("INTERNAL_ERROR", syncError.message));
  }
}

const OPENAPI_GITHUB_STATUS_SCHEMA = {
  type: "object" as const,
  required: [
    "connector",
    "configured",
    "token_configured",
    "repos",
    "status",
    "last_synced_at",
    "last_error",
    "total_items_synced",
    "rate_limit_remaining",
    "rate_limit_reset_at",
    "updated_at"
  ],
  additionalProperties: false,
  properties: {
    connector: { type: "string" as const, enum: ["github"] },
    configured: { type: "boolean" as const },
    token_configured: { type: "boolean" as const },
    repos: { type: "array" as const, items: { type: "string" as const } },
    status: { type: "string" as const, enum: [...CONNECTOR_SYNC_STATUSES] },
    last_synced_at: { type: "string" as const, nullable: true },
    last_error: { type: "string" as const, nullable: true },
    total_items_synced: { type: "integer" as const, minimum: 0 },
    rate_limit_remaining: { type: "integer" as const, nullable: true },
    rate_limit_reset_at: { type: "string" as const, nullable: true },
    updated_at: { type: "string" as const, nullable: true }
  }
};

const OPENAPI_GITHUB_SYNC_RESPONSE_SCHEMA = {
  type: "object" as const,
  required: [
    "connector",
    "synced_at",
    "since",
    "repositories",
    "fetched",
    "inserted",
    "skipped",
    "breakdown",
    "rate_limit"
  ],
  additionalProperties: false,
  properties: {
    connector: { type: "string" as const, enum: ["github"] },
    synced_at: { type: "string" as const },
    since: { type: "string" as const, nullable: true },
    repositories: { type: "array" as const, items: { type: "string" as const } },
    fetched: { type: "integer" as const, minimum: 0 },
    inserted: { type: "integer" as const, minimum: 0 },
    skipped: { type: "integer" as const, minimum: 0 },
    breakdown: {
      type: "array" as const,
      items: {
        type: "object" as const,
        required: ["repo", "issues", "pull_requests", "review_comments", "commits"],
        additionalProperties: false,
        properties: {
          repo: { type: "string" as const },
          issues: { type: "integer" as const, minimum: 0 },
          pull_requests: { type: "integer" as const, minimum: 0 },
          review_comments: { type: "integer" as const, minimum: 0 },
          commits: { type: "integer" as const, minimum: 0 }
        }
      }
    },
    rate_limit: {
      type: "object" as const,
      required: ["remaining", "reset_at"],
      additionalProperties: false,
      properties: {
        remaining: { type: "integer" as const, nullable: true },
        reset_at: { type: "string" as const, nullable: true }
      }
    }
  }
};

export default async function connectorsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    "/github/status",
    {
      schema: {
        tags: ["connectors"],
        summary: "Get GitHub connector configuration, rate limit, and last sync status",
        response: {
          200: OPENAPI_GITHUB_STATUS_SCHEMA,
          500: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (_request, reply) => {
      const statusRes = app.githubConnector.getStatus();
      if (!statusRes.ok) {
        return sendGitHubError(reply, statusRes.error);
      }
      return reply.status(200).send(statusRes.value);
    }
  );

  app.post(
    "/github/sync",
    {
      schema: {
        tags: ["connectors"],
        summary:
          "Sync issues, pull requests, review comments, and commits from GitHub repositories",
        response: {
          200: OPENAPI_GITHUB_SYNC_RESPONSE_SCHEMA,
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          409: OPENAPI_ERROR_RESPONSE_SCHEMA,
          429: OPENAPI_ERROR_RESPONSE_SCHEMA,
          502: OPENAPI_ERROR_RESPONSE_SCHEMA,
          500: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const rawBody = request.body ?? {};
      const parsed = SyncGitHubBodySchema.safeParse(rawBody);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const syncRes = await app.githubConnector.sync({
        ...(parsed.data.since !== undefined ? { since: parsed.data.since } : {}),
        ...(parsed.data.repos !== undefined ? { repos: parsed.data.repos } : {}),
        ...(parsed.data.kinds !== undefined ? { kinds: parsed.data.kinds } : {})
      });
      if (!syncRes.ok) {
        return sendGitHubError(reply, syncRes.error);
      }
      return reply.status(200).send(syncRes.value);
    }
  );

  app.get(
    "/github/issues",
    {
      schema: {
        tags: ["connectors"],
        summary: "Read-only live listing of GitHub issues (excluding PRs) for owner/repo",
        response: {
          200: {
            type: "object" as const,
            required: ["repo", "state", "label", "total", "items"],
            additionalProperties: false,
            properties: {
              repo: { type: "string" as const },
              state: { type: "string" as const, enum: ["open", "closed", "all"] },
              label: { type: "string" as const, nullable: true },
              total: { type: "integer" as const, minimum: 0 },
              items: {
                type: "array" as const,
                items: { type: "object" as const, additionalProperties: true }
              }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          404: OPENAPI_ERROR_RESPONSE_SCHEMA,
          429: OPENAPI_ERROR_RESPONSE_SCHEMA,
          502: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsed = GitHubRepoIssuesQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const issuesRes = await app.githubLive.listRepoIssues({
        repo: parsed.data.repo,
        state: parsed.data.state,
        ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
        limit: parsed.data.limit
      });
      if (!issuesRes.ok) {
        const status =
          issuesRes.error.statusCode === 400 ||
          issuesRes.error.statusCode === 404 ||
          issuesRes.error.statusCode === 429
            ? issuesRes.error.statusCode
            : 502;
        return reply
          .status(status)
          .send(formatErrorEnvelope(issuesRes.error.code, issuesRes.error.message));
      }
      return reply.status(200).send(issuesRes.value);
    }
  );

  app.get(
    "/github/activity-summary",
    {
      schema: {
        tags: ["connectors"],
        summary:
          "Read-only live summary of GitHub issues, PRs, commits, and synced cluster context over recent days",
        response: {
          200: {
            type: "object" as const,
            required: [
              "repo",
              "days",
              "window_start",
              "window_end",
              "totals",
              "top_contributors",
              "top_labels",
              "recent_highlights",
              "synced_db_context"
            ],
            additionalProperties: false,
            properties: {
              repo: { type: "string" as const },
              days: { type: "integer" as const, minimum: 1 },
              window_start: { type: "string" as const },
              window_end: { type: "string" as const },
              totals: { type: "object" as const, additionalProperties: true },
              top_contributors: {
                type: "array" as const,
                items: { type: "object" as const, additionalProperties: true }
              },
              top_labels: {
                type: "array" as const,
                items: { type: "object" as const, additionalProperties: true }
              },
              recent_highlights: {
                type: "array" as const,
                items: { type: "object" as const, additionalProperties: true }
              },
              synced_db_context: { type: "object" as const, additionalProperties: true }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          404: OPENAPI_ERROR_RESPONSE_SCHEMA,
          429: OPENAPI_ERROR_RESPONSE_SCHEMA,
          502: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsed = GitHubActivitySummaryQuerySchema.safeParse(request.query);
      if (!parsed.success) {
        const message = parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const summaryRes = await app.githubLive.summarizeRecentActivity({
        repo: parsed.data.repo,
        days: parsed.data.days
      });
      if (!summaryRes.ok) {
        const status =
          summaryRes.error.statusCode === 400 ||
          summaryRes.error.statusCode === 404 ||
          summaryRes.error.statusCode === 429
            ? summaryRes.error.statusCode
            : 502;
        return reply
          .status(status)
          .send(formatErrorEnvelope(summaryRes.error.code, summaryRes.error.message));
      }
      return reply.status(200).send(summaryRes.value);
    }
  );
}

import type { FastifyBaseLogger } from "fastify";
import { z } from "zod";
import { mapIssueToActivity, mapPullRequestToActivity } from "../connectors/github.js";
import type { Db } from "../db/client.js";
import type { WebhookEvent } from "../db/models.js";
import { importActivitiesTransactional } from "../db/repositories/activities.repo.js";
import { computeActivityDedupHash } from "./activity-import.js";

const HANDLED_ISSUE_ACTIONS = new Set(["opened", "reopened"]);
const HANDLED_PR_ACTIONS = new Set(["opened", "ready_for_review"]);

const GitHubUserSchema = z
  .object({
    login: z.string().optional().nullable()
  })
  .passthrough();

const GitHubLabelSchema = z.union([
  z.string(),
  z
    .object({
      name: z.string().optional()
    })
    .passthrough()
]);

const GitHubRepoSchema = z
  .object({
    full_name: z.string().min(1)
  })
  .passthrough();

const GitHubPingPayloadSchema = z
  .object({
    zen: z.string().optional(),
    hook_id: z.number().optional(),
    repository: GitHubRepoSchema.optional()
  })
  .passthrough();

const GitHubIssueWebhookPayloadSchema = z
  .object({
    action: z.string().min(1),
    repository: GitHubRepoSchema,
    issue: z
      .object({
        id: z.number().int(),
        number: z.number().int(),
        title: z.string(),
        body: z.string().nullable().optional(),
        state: z.string(),
        html_url: z.string().optional(),
        created_at: z.string(),
        updated_at: z.string().optional(),
        closed_at: z.string().nullable().optional(),
        user: GitHubUserSchema.nullable().optional(),
        labels: z.array(GitHubLabelSchema).optional()
      })
      .passthrough()
  })
  .passthrough();

const GitHubPullRequestWebhookPayloadSchema = z
  .object({
    action: z.string().min(1),
    repository: GitHubRepoSchema,
    pull_request: z
      .object({
        id: z.number().int(),
        number: z.number().int(),
        title: z.string(),
        body: z.string().nullable().optional(),
        state: z.string(),
        html_url: z.string().optional(),
        created_at: z.string(),
        updated_at: z.string().optional(),
        closed_at: z.string().nullable().optional(),
        merged_at: z.string().nullable().optional(),
        user: GitHubUserSchema.nullable().optional(),
        labels: z.array(GitHubLabelSchema).optional()
      })
      .passthrough()
  })
  .passthrough();

function inferGitHubEventType(payload: unknown): string {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return "unknown";
  }
  const rec = payload as Record<string, unknown>;
  if ("zen" in rec) return "ping";
  if ("pull_request" in rec) return "pull_request";
  if ("issue" in rec) return "issues";
  return "unknown";
}

function normalizeUserLogin(
  user: { readonly login?: string | null | undefined } | null | undefined
): { readonly login: string } | null {
  const login = user?.login?.trim();
  return login ? { login } : null;
}

function normalizeLabels(
  labels: ReadonlyArray<string | { readonly name?: string | undefined }> | undefined
): string[] {
  if (labels === undefined) return [];
  return labels
    .map((label) => (typeof label === "string" ? label.trim() : (label.name ?? "").trim()))
    .filter((name) => name.length > 0);
}

function readOptionalAction(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return null;
  }
  const action = (payload as Record<string, unknown>)["action"];
  return typeof action === "string" && action.trim().length > 0 ? action.trim() : null;
}

export function processGitHubWebhookPayload(params: {
  readonly db: Db;
  readonly logger: FastifyBaseLogger;
  readonly event: WebhookEvent;
  readonly githubEventType?: string;
}): Record<string, unknown> {
  const eventType = params.githubEventType ?? inferGitHubEventType(params.event.payload);
  const deliveryId = params.event.deliveryId ?? null;
  const fallbackIso = new Date().toISOString();

  if (eventType === "ping") {
    const parsed = GitHubPingPayloadSchema.safeParse(params.event.payload);
    if (!parsed.success) {
      return {
        status: "failed",
        event: "ping",
        delivery_id: deliveryId,
        error: "Malformed GitHub ping webhook payload"
      };
    }

    params.logger.info(
      {
        eventId: params.event.id,
        deliveryId,
        repository: parsed.data.repository?.full_name ?? null,
        hookId: parsed.data.hook_id ?? null
      },
      "Processed GitHub ping webhook"
    );

    return {
      status: "handled",
      event: "ping",
      delivery_id: deliveryId,
      zen: parsed.data.zen ?? null,
      hook_id: parsed.data.hook_id ?? null,
      repository: parsed.data.repository?.full_name ?? null
    };
  }

  if (eventType === "issues") {
    const parsed = GitHubIssueWebhookPayloadSchema.safeParse(params.event.payload);
    if (!parsed.success) {
      return {
        status: "failed",
        event: "issues",
        delivery_id: deliveryId,
        error: "Malformed GitHub issues webhook payload"
      };
    }

    const { action, repository, issue } = parsed.data;
    if (!HANDLED_ISSUE_ACTIONS.has(action)) {
      return {
        status: "ignored",
        event: "issues",
        action,
        delivery_id: deliveryId,
        repository: repository.full_name,
        reason: `Ignored issues action "${action}"`
      };
    }

    const activity = mapIssueToActivity(
      repository.full_name,
      {
        id: issue.id,
        number: issue.number,
        title: issue.title,
        body: issue.body ?? null,
        state: issue.state,
        ...(issue.html_url !== undefined ? { html_url: issue.html_url } : {}),
        created_at: issue.created_at,
        updated_at: issue.updated_at ?? issue.created_at,
        closed_at: issue.closed_at ?? null,
        user: normalizeUserLogin(issue.user),
        labels: normalizeLabels(issue.labels)
      },
      fallbackIso
    );

    const importRes = importActivitiesTransactional(
      params.db,
      [activity],
      computeActivityDedupHash
    );
    if (!importRes.ok) {
      return {
        status: "failed",
        event: "issues",
        action,
        delivery_id: deliveryId,
        error: importRes.error.message
      };
    }

    params.logger.info(
      {
        eventId: params.event.id,
        deliveryId,
        repository: repository.full_name,
        issueNumber: issue.number,
        action,
        inserted: importRes.value.inserted
      },
      "Processed GitHub issues webhook"
    );

    return {
      status: "handled",
      event: "issues",
      action,
      delivery_id: deliveryId,
      repository: repository.full_name,
      issue_number: issue.number,
      activity_id: activity.id,
      activity_inserted: importRes.value.inserted > 0
    };
  }

  if (eventType === "pull_request") {
    const parsed = GitHubPullRequestWebhookPayloadSchema.safeParse(params.event.payload);
    if (!parsed.success) {
      return {
        status: "failed",
        event: "pull_request",
        delivery_id: deliveryId,
        error: "Malformed GitHub pull_request webhook payload"
      };
    }

    const { action, repository, pull_request: pr } = parsed.data;
    if (!HANDLED_PR_ACTIONS.has(action)) {
      return {
        status: "ignored",
        event: "pull_request",
        action,
        delivery_id: deliveryId,
        repository: repository.full_name,
        reason: `Ignored pull_request action "${action}"`
      };
    }

    const activity = mapPullRequestToActivity(
      repository.full_name,
      {
        id: pr.id,
        number: pr.number,
        title: pr.title,
        body: pr.body ?? null,
        state: pr.state,
        ...(pr.html_url !== undefined ? { html_url: pr.html_url } : {}),
        created_at: pr.created_at,
        updated_at: pr.updated_at ?? pr.created_at,
        closed_at: pr.closed_at ?? null,
        merged_at: pr.merged_at ?? null,
        user: normalizeUserLogin(pr.user),
        labels: normalizeLabels(pr.labels)
      },
      fallbackIso
    );

    const importRes = importActivitiesTransactional(
      params.db,
      [activity],
      computeActivityDedupHash
    );
    if (!importRes.ok) {
      return {
        status: "failed",
        event: "pull_request",
        action,
        delivery_id: deliveryId,
        error: importRes.error.message
      };
    }

    params.logger.info(
      {
        eventId: params.event.id,
        deliveryId,
        repository: repository.full_name,
        prNumber: pr.number,
        action,
        inserted: importRes.value.inserted
      },
      "Processed GitHub pull_request webhook"
    );

    return {
      status: "handled",
      event: "pull_request",
      action,
      delivery_id: deliveryId,
      repository: repository.full_name,
      pr_number: pr.number,
      activity_id: activity.id,
      activity_inserted: importRes.value.inserted > 0
    };
  }

  const action = readOptionalAction(params.event.payload);
  params.logger.info(
    { eventId: params.event.id, deliveryId, eventType, action },
    "Ignored unsupported GitHub webhook event"
  );
  return {
    status: "ignored",
    event: eventType,
    action,
    delivery_id: deliveryId,
    reason: `Ignored unsupported GitHub event "${eventType}"`
  };
}

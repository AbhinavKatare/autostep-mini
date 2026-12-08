import type { TriageRunItem, TriageRunsResponse } from "@autostep-mini/tools";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Db } from "../../db/client.js";
import type { AutomationRun } from "../../db/models.js";
import {
  listAutomationRuns,
  listRunsByAutomationType
} from "../../db/repositories/automation-runs.repo.js";
import { listAutomations } from "../../db/repositories/automations.repo.js";
import { listLeads } from "../../db/repositories/leads.repo.js";
import {
  formatErrorEnvelope,
  OPENAPI_ERROR_RESPONSE_SCHEMA,
  repoErrorToAppError,
  type AppError
} from "../../errors.js";
import { err, ok, type Result } from "../../result.js";
import { deployAutomationForCluster } from "../../services/automation-deployer.js";
import { GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE } from "../../services/github-issue-triage.js";
import { serializeClusterRoiReport } from "./roi.routes.js";

const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const DeployAutomationBodySchema = z
  .object({
    cluster_id: z.coerce.number().int().positive().optional(),
    name: z.string().trim().min(1).max(200).optional(),
    type: z.string().trim().min(1).max(100).optional(),
    source: z.enum(["generic", "slack", "github"]).optional(),
    minutes_saved_per_run: z.coerce.number().positive().max(1440).optional(),
    slack_webhook_url: z.preprocess(
      (val) => (typeof val === "string" && val.trim() === "" ? undefined : val),
      z.string().url().optional()
    )
  })
  .optional();

const ListAutomationsQuerySchema = z.object({
  cluster_id: z.coerce.number().int().positive().optional(),
  enabled: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional()
});

const ListRunsQuerySchema = z.object({
  automation_id: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50)
});

const ListTriageRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

const RetriageIssueBodySchema = z
  .object({
    repo: z.string().trim().regex(GITHUB_REPO_PATTERN, 'repo must match "owner/repo" format'),
    issue_number: z.coerce.number().int().positive(),
    confirm: z.boolean()
  })
  .strict();

function readNullableString(details: Record<string, unknown>, key: string): string | null {
  const val = details[key];
  return typeof val === "string" && val.trim().length > 0 ? val : null;
}

function readNullableNumber(details: Record<string, unknown>, key: string): number | null {
  const val = details[key];
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function readStringArray(details: Record<string, unknown>, key: string): string[] {
  const val = details[key];
  if (!Array.isArray(val)) return [];
  return val.filter((entry): entry is string => typeof entry === "string");
}

function serializeTriageRun(run: AutomationRun): TriageRunItem {
  const d = run.details;
  const issueNum = readNullableNumber(d, "issue_number");
  const applied = readStringArray(d, "applied_labels");
  // Dry-run rows record the labels they WOULD apply instead of the applied ones.
  const wouldApply = readStringArray(d, "would_add_labels");
  const skippedUnknown = readStringArray(d, "skipped_unknown_labels");
  return {
    id: run.id,
    automation_id: run.automationId,
    webhook_event_id: run.webhookEventId,
    status: run.status,
    repository: readNullableString(d, "repository"),
    issue_number: issueNum !== null && Number.isInteger(issueNum) && issueNum > 0 ? issueNum : null,
    category: readNullableString(d, "category"),
    priority: readNullableString(d, "priority"),
    one_line_summary: readNullableString(d, "one_line_summary"),
    applied_labels: applied.length > 0 ? applied : wouldApply,
    skipped_unknown_labels: skippedUnknown,
    comment_posted: d["comment_posted"] === true,
    slack_notified: run.slackNotified,
    dry_run: d["dry_run"] === true,
    duration_ms: readNullableNumber(d, "duration_ms"),
    minutes_saved: run.minutesSaved,
    error: readNullableString(d, "error"),
    reason: readNullableString(d, "reason"),
    ran_at: run.ranAt
  };
}

export function buildTriageRunsPayload(db: Db, limit = 20): Result<TriageRunsResponse, AppError> {
  const runsRes = listRunsByAutomationType(db, GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE, limit);
  if (!runsRes.ok) {
    return err(repoErrorToAppError(runsRes.error));
  }

  const items = runsRes.value.map(serializeTriageRun);
  let executed = 0;
  let failed = 0;
  let skipped = 0;
  let totalMinutesSaved = 0;

  for (const item of items) {
    if (item.status === "executed") executed += 1;
    else if (item.status === "failed") failed += 1;
    else skipped += 1;
    totalMinutesSaved += item.minutes_saved;
  }

  return ok({
    total: items.length,
    summary: {
      executed,
      failed,
      skipped,
      total_minutes_saved: Math.round(totalMinutesSaved * 100) / 100
    },
    items
  });
}

const ListLeadsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100)
});

function sendAppError(reply: FastifyReply, appError: AppError): FastifyReply {
  return reply
    .status(appError.statusCode)
    .send(formatErrorEnvelope(appError.code, appError.message));
}

function redactAutomationConfig(config: Record<string, unknown>): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (key === "slack_webhook_url") {
      sanitized["slack_webhook_configured"] = typeof value === "string" && value.trim().length > 0;
      continue;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

function serializeAutomation(row: {
  readonly id: number;
  readonly clusterId: number;
  readonly name: string;
  readonly type: string;
  readonly config: Record<string, unknown>;
  readonly enabled: boolean;
  readonly deployedAt: string | null;
}): Record<string, unknown> {
  return {
    id: row.id,
    cluster_id: row.clusterId,
    name: row.name,
    type: row.type,
    config: redactAutomationConfig(row.config),
    enabled: row.enabled,
    deployed_at: row.deployedAt
  };
}

export default async function automationsRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/deploy",
    {
      schema: {
        tags: ["automations"],
        summary: "Create and deploy an automation for a cluster (defaults to top ranked cluster)",
        response: {
          201: {
            type: "object" as const,
            required: ["automation", "baseline_minutes_per_run", "cluster", "roi"],
            additionalProperties: false,
            properties: {
              automation: { type: "object" as const, additionalProperties: true },
              baseline_minutes_per_run: { type: "number" as const },
              cluster: { type: "object" as const, additionalProperties: true },
              roi: { type: "object" as const, additionalProperties: true }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          404: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const rawBody = request.body === null ? undefined : request.body;
      const parsedBody = DeployAutomationBodySchema.safeParse(rawBody);
      if (!parsedBody.success) {
        const message = parsedBody.error.issues
          .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const body = parsedBody.data;
      const defaultTriageMinutes =
        body?.type === GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE &&
        body.minutes_saved_per_run === undefined &&
        app.config.githubTriageMinutesSaved !== undefined
          ? app.config.githubTriageMinutesSaved
          : body?.minutes_saved_per_run;

      const deployedRes = deployAutomationForCluster(
        app.db,
        {
          ...(body?.cluster_id !== undefined ? { clusterId: body.cluster_id } : {}),
          ...(body?.name !== undefined ? { name: body.name } : {}),
          ...(body?.type !== undefined ? { type: body.type } : {}),
          ...(body?.source !== undefined ? { source: body.source } : {}),
          ...(defaultTriageMinutes !== undefined
            ? { minutesSavedPerRun: defaultTriageMinutes }
            : {}),
          ...(body?.slack_webhook_url !== undefined
            ? { slackWebhookUrl: body.slack_webhook_url }
            : {})
        },
        app.config.roi
      );

      if (!deployedRes.ok) {
        return sendAppError(reply, deployedRes.error);
      }

      const outcome = deployedRes.value;
      return reply.status(201).send({
        automation: serializeAutomation(outcome.automation),
        baseline_minutes_per_run: outcome.baselineMinutesPerRun,
        cluster: {
          id: outcome.cluster.id,
          label: outcome.cluster.label,
          status: outcome.cluster.status,
          task_count: outcome.cluster.taskCount,
          total_minutes: outcome.cluster.totalMinutes,
          weekly_hours: outcome.cluster.weeklyHours
        },
        roi: serializeClusterRoiReport(outcome.roiReport)
      });
    }
  );

  app.get(
    "/",
    {
      schema: {
        tags: ["automations"],
        summary: "List configured automations",
        response: {
          200: {
            type: "object" as const,
            required: ["items", "total"],
            additionalProperties: false,
            properties: {
              items: {
                type: "array" as const,
                items: { type: "object" as const, additionalProperties: true }
              },
              total: { type: "integer" as const, minimum: 0 }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = ListAutomationsQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        const message = parsedQuery.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const listRes = listAutomations(app.db, {
        ...(parsedQuery.data.cluster_id !== undefined
          ? { clusterId: parsedQuery.data.cluster_id }
          : {}),
        ...(parsedQuery.data.enabled !== undefined ? { enabled: parsedQuery.data.enabled } : {})
      });
      if (!listRes.ok) {
        return sendAppError(reply, repoErrorToAppError(listRes.error));
      }

      return reply.status(200).send({
        items: listRes.value.map(serializeAutomation),
        total: listRes.value.length
      });
    }
  );

  app.get(
    "/runs",
    {
      schema: {
        tags: ["automations"],
        summary: "List automation execution logs with minutes_saved",
        response: {
          200: {
            type: "object" as const,
            required: ["items", "total"],
            additionalProperties: false,
            properties: {
              items: {
                type: "array" as const,
                items: { type: "object" as const, additionalProperties: true }
              },
              total: { type: "integer" as const, minimum: 0 }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = ListRunsQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        const message = parsedQuery.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const runsRes = listAutomationRuns(app.db, {
        ...(parsedQuery.data.automation_id !== undefined
          ? { automationId: parsedQuery.data.automation_id }
          : {}),
        limit: parsedQuery.data.limit
      });
      if (!runsRes.ok) {
        return sendAppError(reply, repoErrorToAppError(runsRes.error));
      }

      return reply.status(200).send({
        items: runsRes.value.map((run) => ({
          id: run.id,
          automation_id: run.automationId,
          webhook_event_id: run.webhookEventId,
          lead_id: run.leadId,
          status: run.status,
          minutes_saved: run.minutesSaved,
          slack_notified: run.slackNotified,
          details: run.details,
          ran_at: run.ranAt
        })),
        total: runsRes.value.length
      });
    }
  );

  app.get(
    "/leads",
    {
      schema: {
        tags: ["automations"],
        summary: "List leads persisted to the mock CRM table",
        response: {
          200: {
            type: "object" as const,
            required: ["items", "total"],
            additionalProperties: false,
            properties: {
              items: {
                type: "array" as const,
                items: { type: "object" as const, additionalProperties: true }
              },
              total: { type: "integer" as const, minimum: 0 }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = ListLeadsQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        const message = parsedQuery.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const leadsRes = listLeads(app.db, parsedQuery.data.limit);
      if (!leadsRes.ok) {
        return sendAppError(reply, repoErrorToAppError(leadsRes.error));
      }

      return reply.status(200).send({
        items: leadsRes.value.map((lead) => ({
          id: lead.id,
          email: lead.email,
          name: lead.name,
          company: lead.company,
          phone: lead.phone,
          source: lead.source,
          notes: lead.notes,
          external_id: lead.externalId,
          created_at: lead.createdAt
        })),
        total: leadsRes.value.length
      });
    }
  );

  app.get(
    "/triage-runs",
    {
      schema: {
        tags: ["automations"],
        summary: "List recent GitHub issue auto-triage automation runs",
        response: {
          200: {
            type: "object" as const,
            required: ["total", "summary", "items"],
            additionalProperties: false,
            properties: {
              total: { type: "integer" as const, minimum: 0 },
              summary: { type: "object" as const, additionalProperties: true },
              items: {
                type: "array" as const,
                items: { type: "object" as const, additionalProperties: true }
              }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = ListTriageRunsQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        const message = parsedQuery.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const payloadRes = buildTriageRunsPayload(app.db, parsedQuery.data.limit);
      if (!payloadRes.ok) {
        return sendAppError(reply, payloadRes.error);
      }
      return reply.status(200).send(payloadRes.value);
    }
  );

  app.post(
    "/retriage-issue",
    {
      schema: {
        tags: ["automations"],
        summary:
          "Manually re-triage a GitHub issue via Groq + GitHub API (requires explicit confirm: true)",
        response: {
          200: {
            type: "object" as const,
            required: [
              "repo",
              "issue_number",
              "issue_title",
              "issue_url",
              "dry_run",
              "category",
              "priority",
              "one_line_summary",
              "applied_labels",
              "skipped_unknown_labels",
              "comment_posted",
              "slack_notified",
              "minutes_saved",
              "duration_ms",
              "automation_run_id"
            ],
            additionalProperties: false,
            properties: {
              repo: { type: "string" as const },
              issue_number: { type: "integer" as const },
              issue_title: { type: "string" as const },
              issue_url: { type: "string" as const, nullable: true },
              dry_run: { type: "boolean" as const },
              category: { type: "string" as const, enum: ["bug", "feature", "question", "docs"] },
              priority: { type: "string" as const, enum: ["low", "medium", "high"] },
              one_line_summary: { type: "string" as const },
              applied_labels: { type: "array" as const, items: { type: "string" as const } },
              skipped_unknown_labels: {
                type: "array" as const,
                items: { type: "string" as const }
              },
              comment_posted: { type: "boolean" as const },
              slack_notified: { type: "boolean" as const },
              minutes_saved: { type: "number" as const },
              duration_ms: { type: "integer" as const },
              automation_run_id: { type: "integer" as const, nullable: true }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          404: OPENAPI_ERROR_RESPONSE_SCHEMA,
          502: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedBody = RetriageIssueBodySchema.safeParse(request.body ?? {});
      if (!parsedBody.success) {
        const message = parsedBody.error.issues
          .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      if (parsedBody.data.confirm !== true) {
        return reply
          .status(400)
          .send(
            formatErrorEnvelope(
              "CONFIRMATION_REQUIRED",
              "Confirmation required: pass confirm: true to re-triage a GitHub issue"
            )
          );
      }

      const retriageRes = await app.retriageIssueRunner.retriage({
        repo: parsedBody.data.repo,
        issueNumber: parsedBody.data.issue_number,
        confirm: true
      });
      if (!retriageRes.ok) {
        return sendAppError(reply, retriageRes.error);
      }
      return reply.status(200).send(retriageRes.value);
    }
  );
}

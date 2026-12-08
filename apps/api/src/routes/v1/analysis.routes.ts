import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { ANALYSIS_RUN_STATUSES, TOOL_SOURCES, type AnalysisRun } from "../../db/models.js";
import {
  GITHUB_ACTIVITY_KINDS,
  type AnalysisScopeFilter,
  type GitHubActivityKind
} from "../../db/repositories/activities.repo.js";
import { getAnalysisRun, listAnalysisRuns } from "../../db/repositories/analysis-runs.repo.js";
import {
  formatErrorEnvelope,
  OPENAPI_ERROR_RESPONSE_SCHEMA,
  repoErrorToAppError,
  type AppError
} from "../../errors.js";
import type { RunAnalysisOptions } from "../../services/analysis-pipeline.js";
import { computeDataQualitySummary } from "../../services/data-quality.js";

const RunBodySchema = z
  .object({
    distance_threshold: z.number().gt(0).lt(2).optional(),
    min_cluster_size: z.number().int().min(2).max(100).optional(),
    embedding_batch_size: z.number().int().min(1).max(512).optional(),
    teams: z.array(z.string().trim().min(1)).min(1).max(50).optional(),
    sources: z.array(z.enum(TOOL_SOURCES)).min(1).max(10).optional(),
    github_kinds: z.array(z.enum(GITHUB_ACTIVITY_KINDS)).min(1).max(4).optional()
  })
  .optional();

const DataQualityQuerySchema = z.object({
  teams: z.string().trim().optional(),
  sources: z.string().trim().optional(),
  github_kinds: z.string().trim().optional()
});

function parseCsvList(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const items = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return items.length > 0 ? Array.from(new Set(items)) : undefined;
}

const RunIdParamsSchema = z.object({
  id: z.coerce.number().int().positive()
});

const ListRunsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20)
});

function serializeAnalysisRun(run: AnalysisRun): Record<string, unknown> {
  return {
    id: run.id,
    status: run.status,
    started_at: run.startedAt,
    finished_at: run.finishedAt,
    params: run.params
  };
}

function sendAppError(reply: FastifyReply, appError: AppError): FastifyReply {
  return reply
    .status(appError.statusCode)
    .send(formatErrorEnvelope(appError.code, appError.message));
}

const OPENAPI_ANALYSIS_RUN_SCHEMA = {
  type: "object" as const,
  required: ["id", "status", "started_at", "finished_at", "params"],
  additionalProperties: false,
  properties: {
    id: { type: "integer" as const, minimum: 1 },
    status: { type: "string" as const, enum: [...ANALYSIS_RUN_STATUSES] },
    started_at: { type: "string" as const },
    finished_at: { type: "string" as const, nullable: true },
    params: { type: "object" as const, additionalProperties: true }
  }
};

export default async function analysisRoutes(app: FastifyInstance): Promise<void> {
  app.post(
    "/run",
    {
      schema: {
        tags: ["analysis"],
        summary: "Enqueue a background analysis run (embed, cluster, label, rank)",
        response: {
          202: OPENAPI_ANALYSIS_RUN_SCHEMA,
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const rawBody = request.body === null ? undefined : request.body;
      const parsedBody = RunBodySchema.safeParse(rawBody);
      if (!parsedBody.success) {
        const message = parsedBody.error.issues
          .map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const body = parsedBody.data;
      const runOptions: RunAnalysisOptions = {
        ...(body?.distance_threshold !== undefined
          ? { distanceThreshold: body.distance_threshold }
          : {}),
        ...(body?.min_cluster_size !== undefined ? { minClusterSize: body.min_cluster_size } : {}),
        ...(body?.embedding_batch_size !== undefined
          ? { embeddingBatchSize: body.embedding_batch_size }
          : {}),
        ...(body?.teams !== undefined ? { teams: body.teams } : {}),
        ...(body?.sources !== undefined ? { sources: body.sources } : {}),
        ...(body?.github_kinds !== undefined ? { githubKinds: body.github_kinds } : {})
      };

      const enqueued = app.analysisRunner.enqueueRun(runOptions);
      if (!enqueued.ok) {
        return sendAppError(reply, enqueued.error);
      }

      return reply.status(202).send(serializeAnalysisRun(enqueued.value));
    }
  );

  app.get(
    "/runs/:id",
    {
      schema: {
        tags: ["analysis"],
        summary: "Poll status and progress of an analysis run by ID",
        response: {
          200: OPENAPI_ANALYSIS_RUN_SCHEMA,
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          404: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedParams = RunIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        return reply
          .status(400)
          .send(formatErrorEnvelope("VALIDATION_ERROR", "Run ID must be a positive integer"));
      }

      const found = getAnalysisRun(app.db, parsedParams.data.id);
      if (!found.ok) {
        return sendAppError(reply, repoErrorToAppError(found.error));
      }

      return reply.status(200).send(serializeAnalysisRun(found.value));
    }
  );

  app.get(
    "/runs",
    {
      schema: {
        tags: ["analysis"],
        summary: "List recent analysis runs",
        response: {
          200: {
            type: "object" as const,
            required: ["items"],
            additionalProperties: false,
            properties: {
              items: { type: "array" as const, items: OPENAPI_ANALYSIS_RUN_SCHEMA }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = ListRunsQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        return reply
          .status(400)
          .send(formatErrorEnvelope("VALIDATION_ERROR", "Invalid limit parameter"));
      }

      const runs = listAnalysisRuns(app.db, { limit: parsedQuery.data.limit });
      if (!runs.ok) {
        return sendAppError(reply, repoErrorToAppError(runs.error));
      }

      return reply.status(200).send({
        items: runs.value.map(serializeAnalysisRun)
      });
    }
  );

  app.get(
    "/data-quality",
    {
      schema: {
        tags: ["analysis"],
        summary:
          "Summarize dataset quality: item count, date range, estimated time share, and cluster sizing",
        response: {
          200: {
            type: "object" as const,
            additionalProperties: true
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = DataQualityQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        return reply
          .status(400)
          .send(formatErrorEnvelope("VALIDATION_ERROR", "Invalid data-quality query parameters"));
      }

      const teamsList = parseCsvList(parsedQuery.data.teams);
      const sourcesRaw = parseCsvList(parsedQuery.data.sources);
      const githubKindsRaw = parseCsvList(parsedQuery.data.github_kinds);

      let validatedSources: readonly (typeof TOOL_SOURCES)[number][] | undefined;
      if (sourcesRaw !== undefined) {
        const parsedSources = z.array(z.enum(TOOL_SOURCES)).safeParse(sourcesRaw);
        if (!parsedSources.success) {
          return reply
            .status(400)
            .send(
              formatErrorEnvelope(
                "VALIDATION_ERROR",
                `Invalid sources parameter; expected comma-separated subset of ${TOOL_SOURCES.join(", ")}`
              )
            );
        }
        validatedSources = parsedSources.data;
      }

      let validatedGithubKinds: readonly GitHubActivityKind[] | undefined;
      if (githubKindsRaw !== undefined) {
        const parsedKinds = z.array(z.enum(GITHUB_ACTIVITY_KINDS)).safeParse(githubKindsRaw);
        if (!parsedKinds.success) {
          return reply
            .status(400)
            .send(
              formatErrorEnvelope(
                "VALIDATION_ERROR",
                `Invalid github_kinds parameter; expected comma-separated subset of ${GITHUB_ACTIVITY_KINDS.join(", ")}`
              )
            );
        }
        validatedGithubKinds = parsedKinds.data;
      }

      const scope: AnalysisScopeFilter = {
        ...(teamsList !== undefined ? { teams: teamsList } : {}),
        ...(validatedSources !== undefined ? { sources: validatedSources } : {}),
        ...(validatedGithubKinds !== undefined ? { githubKinds: validatedGithubKinds } : {})
      };

      const summaryRes = computeDataQualitySummary(app.db, scope);
      if (!summaryRes.ok) {
        return sendAppError(reply, repoErrorToAppError(summaryRes.error));
      }

      return reply.status(200).send(summaryRes.value);
    }
  );
}

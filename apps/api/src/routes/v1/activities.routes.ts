import type { SimilarTasksResponse } from "@autostep-mini/tools";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { MlClient } from "../../clients/ml-client.js";
import type { Db } from "../../db/client.js";
import { TOOL_SOURCES } from "../../db/models.js";
import {
  listActivitiesByIds,
  queryActivitiesPage,
  type ActivityPageQuery,
  type ActivityRow
} from "../../db/repositories/activities.repo.js";
import { findSimilarActivities } from "../../db/repositories/similarity.js";
import {
  formatErrorEnvelope,
  mlErrorToAppError,
  OPENAPI_ERROR_RESPONSE_SCHEMA,
  repoErrorToAppError,
  type AppError
} from "../../errors.js";
import { err, ok, type Result } from "../../result.js";
import {
  importActivityRecords,
  loadSampleActivitiesFromFile,
  parseUploadedActivities
} from "../../services/activity-import.js";

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function normalizeFilterTimestamp(raw: string, bound: "start" | "end"): Result<string, string> {
  const trimmed = raw.trim();
  if (DATE_ONLY_REGEX.test(trimmed)) {
    const suffix = bound === "start" ? "T00:00:00.000Z" : "T23:59:59.999Z";
    const candidate = `${trimmed}${suffix}`;
    if (Number.isNaN(Date.parse(candidate))) {
      return err(`Invalid date "${raw}"`);
    }
    return ok(new Date(candidate).toISOString());
  }

  if (Number.isNaN(Date.parse(trimmed))) {
    return err(`Invalid date/timestamp "${raw}"`);
  }
  return ok(new Date(trimmed).toISOString());
}

const SimilarActivitiesQuerySchema = z.object({
  query: z
    .string()
    .trim()
    .min(1, "query is required")
    .max(2000, "query must be <= 2000 characters"),
  limit: z.coerce.number().int().min(1).max(50).default(10),
  cluster_id: z.coerce.number().int().positive().optional(),
  min_score: z.coerce.number().min(-1).max(1).optional()
});

const RawListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).optional(),
  team: z.string().trim().min(1).optional(),
  source: z.enum(TOOL_SOURCES).optional(),
  tool_source: z.enum(TOOL_SOURCES).optional(),
  from: z.string().trim().min(1).optional(),
  to: z.string().trim().min(1).optional(),
  cluster_id: z.coerce.number().int().positive().optional()
});

interface ParsedListQuery {
  readonly repoQuery: ActivityPageQuery;
  readonly page: number;
}

function parseListActivitiesQuery(rawQuery: unknown): Result<ParsedListQuery, string> {
  const parsed = RawListQuerySchema.safeParse(rawQuery);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
      .join("; ");
    return err(details);
  }

  const q = parsed.data;
  const limit = q.limit;
  const offset = q.offset ?? ((q.page ?? 1) - 1) * limit;
  const page = Math.floor(offset / limit) + 1;
  const toolSource = q.source ?? q.tool_source;

  let fromIso: string | undefined;
  if (q.from !== undefined) {
    const fromRes = normalizeFilterTimestamp(q.from, "start");
    if (!fromRes.ok) {
      return err(`from: ${fromRes.error}`);
    }
    fromIso = fromRes.value;
  }

  let toIso: string | undefined;
  if (q.to !== undefined) {
    const toRes = normalizeFilterTimestamp(q.to, "end");
    if (!toRes.ok) {
      return err(`to: ${toRes.error}`);
    }
    toIso = toRes.value;
  }

  if (fromIso !== undefined && toIso !== undefined && fromIso > toIso) {
    return err(`Invalid date range: from (${fromIso}) must be <= to (${toIso})`);
  }

  return ok({
    page,
    repoQuery: {
      limit,
      offset,
      ...(q.team !== undefined ? { team: q.team } : {}),
      ...(toolSource !== undefined ? { toolSource } : {}),
      ...(fromIso !== undefined ? { fromIso } : {}),
      ...(toIso !== undefined ? { toIso } : {}),
      ...(q.cluster_id !== undefined ? { clusterId: q.cluster_id } : {})
    }
  });
}

function serializeActivityRow(row: ActivityRow): Record<string, unknown> {
  return {
    id: row.id,
    timestamp: row.timestamp,
    team: row.team,
    person: row.person,
    tool_source: row.toolSource,
    title: row.title,
    description: row.description,
    minutes_spent: row.minutesSpent,
    minutes_estimated: row.minutesEstimated,
    cluster_id: row.clusterId
  };
}

function sendAppError(reply: FastifyReply, appError: AppError): FastifyReply {
  return reply
    .status(appError.statusCode)
    .send(formatErrorEnvelope(appError.code, appError.message));
}

const OPENAPI_IMPORT_SUMMARY_SCHEMA = {
  type: "object" as const,
  required: ["inserted", "skipped", "errors"],
  additionalProperties: false,
  properties: {
    inserted: { type: "integer" as const, minimum: 0 },
    skipped: { type: "integer" as const, minimum: 0 },
    errors: {
      type: "array" as const,
      items: {
        type: "object" as const,
        required: ["row", "reason"],
        additionalProperties: false,
        properties: {
          row: { type: "integer" as const, minimum: 1 },
          reason: { type: "string" as const }
        }
      }
    }
  }
};

const OPENAPI_ACTIVITY_ITEM_SCHEMA = {
  type: "object" as const,
  required: [
    "id",
    "timestamp",
    "team",
    "person",
    "tool_source",
    "title",
    "description",
    "minutes_spent",
    "minutes_estimated",
    "cluster_id"
  ],
  additionalProperties: false,
  properties: {
    id: { type: "string" as const },
    timestamp: { type: "string" as const, format: "date-time" },
    team: { type: "string" as const },
    person: { type: "string" as const },
    tool_source: { type: "string" as const, enum: [...TOOL_SOURCES] },
    title: { type: "string" as const },
    description: { type: "string" as const },
    minutes_spent: { type: "integer" as const, minimum: 1 },
    minutes_estimated: { type: "boolean" as const },
    cluster_id: { type: "integer" as const, nullable: true }
  }
};

const OPENAPI_ACTIVITIES_PAGE_SCHEMA = {
  type: "object" as const,
  required: ["items", "total", "page", "limit", "offset"],
  additionalProperties: false,
  properties: {
    items: { type: "array" as const, items: OPENAPI_ACTIVITY_ITEM_SCHEMA },
    total: { type: "integer" as const, minimum: 0 },
    page: { type: "integer" as const, minimum: 1 },
    limit: { type: "integer" as const, minimum: 1 },
    offset: { type: "integer" as const, minimum: 0 }
  }
};

async function readMultipartUpload(
  request: FastifyRequest
): Promise<Result<{ content: string; filename?: string; mimeType?: string }, string>> {
  if (!request.isMultipart()) {
    return err("Expected multipart/form-data upload containing a CSV or JSON file");
  }

  try {
    const filePart = await request.file();
    if (filePart === undefined) {
      return err("Multipart upload must include a CSV or JSON file part");
    }

    const buffer = await filePart.toBuffer();
    return ok({
      content: buffer.toString("utf8"),
      ...(filePart.filename ? { filename: filePart.filename } : {}),
      ...(filePart.mimetype ? { mimeType: filePart.mimetype } : {})
    });
  } catch (cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return err(`Failed reading multipart upload: ${detail}`);
  }
}

export async function executeSimilarActivitiesSearch(
  db: Db,
  mlClient: MlClient,
  params: {
    readonly query: string;
    readonly limit: number;
    readonly clusterId?: number;
    readonly minScore?: number;
  }
): Promise<Result<SimilarTasksResponse, AppError>> {
  const embedRes = await mlClient.embed({ texts: [params.query], batchSize: 1 });
  if (!embedRes.ok) {
    return err(mlErrorToAppError(embedRes.error));
  }

  const queryVector = embedRes.value.embeddings[0];
  if (queryVector === undefined) {
    return err({
      statusCode: 502,
      code: "UPSTREAM_ERROR",
      message: "ML service returned no embedding"
    });
  }

  const similarRes = findSimilarActivities(db, queryVector, {
    k: params.limit,
    ...(params.clusterId !== undefined ? { clusterId: params.clusterId } : {}),
    ...(params.minScore !== undefined ? { minScore: params.minScore } : {})
  });
  if (!similarRes.ok) {
    return err(repoErrorToAppError(similarRes.error));
  }

  const matchedIds = similarRes.value.map((item) => item.activityId);
  const rowsRes = listActivitiesByIds(db, matchedIds);
  if (!rowsRes.ok) {
    return err(repoErrorToAppError(rowsRes.error));
  }
  const rowById = new Map(rowsRes.value.map((row) => [row.id, row]));

  const items = similarRes.value.map((hit) => {
    const full = rowById.get(hit.activityId);
    return {
      activity_id: hit.activityId,
      title: full?.title ?? hit.title,
      description: full?.description ?? "",
      team: full?.team ?? "",
      person: full?.person ?? "",
      tool_source: full?.toolSource ?? "Email",
      timestamp: full?.timestamp ?? "",
      minutes_spent: full?.minutesSpent ?? 0,
      minutes_estimated: full?.minutesEstimated ?? false,
      cluster_id: hit.clusterId,
      score: Math.round(hit.score * 10000) / 10000
    };
  });

  return ok({
    query: params.query,
    total: items.length,
    items
  });
}

export default async function activitiesRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    "/",
    {
      schema: {
        tags: ["activities"],
        summary: "List activities with pagination and team/source/date filters",
        response: {
          200: OPENAPI_ACTIVITIES_PAGE_SCHEMA,
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = parseListActivitiesQuery(request.query);
      if (!parsedQuery.ok) {
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", parsedQuery.error));
      }

      const pageResult = queryActivitiesPage(app.db, parsedQuery.value.repoQuery);
      if (!pageResult.ok) {
        return sendAppError(reply, repoErrorToAppError(pageResult.error));
      }

      return reply.status(200).send({
        items: pageResult.value.items.map(serializeActivityRow),
        total: pageResult.value.total,
        page: parsedQuery.value.page,
        limit: parsedQuery.value.repoQuery.limit,
        offset: parsedQuery.value.repoQuery.offset
      });
    }
  );

  app.post(
    "/import",
    {
      schema: {
        tags: ["activities"],
        summary: "Import activities via multipart CSV or JSON upload",
        response: {
          200: OPENAPI_IMPORT_SUMMARY_SCHEMA,
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const uploaded = await readMultipartUpload(request);
      if (!uploaded.ok) {
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", uploaded.error));
      }

      const parsedRows = parseUploadedActivities(uploaded.value.content, {
        ...(uploaded.value.filename !== undefined ? { filename: uploaded.value.filename } : {}),
        ...(uploaded.value.mimeType !== undefined ? { mimeType: uploaded.value.mimeType } : {})
      });
      if (!parsedRows.ok) {
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", parsedRows.error));
      }

      const imported = importActivityRecords(app.db, parsedRows.value);
      if (!imported.ok) {
        return sendAppError(reply, repoErrorToAppError(imported.error));
      }

      return reply.status(200).send(imported.value);
    }
  );

  app.post(
    "/load-sample",
    {
      schema: {
        tags: ["activities"],
        summary: "Load sample activities from /data/activity.json",
        response: {
          200: OPENAPI_IMPORT_SUMMARY_SCHEMA,
          404: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (_request, reply) => {
      const loaded = await loadSampleActivitiesFromFile(app.db, app.sampleDataPath);
      if (!loaded.ok) {
        return sendAppError(reply, loaded.error);
      }

      return reply.status(200).send(loaded.value);
    }
  );

  app.get(
    "/similar",
    {
      schema: {
        tags: ["activities"],
        summary: "Search similar activities by semantic embedding cosine similarity",
        response: {
          200: {
            type: "object" as const,
            required: ["query", "items", "total"],
            additionalProperties: false,
            properties: {
              query: { type: "string" as const },
              total: { type: "integer" as const, minimum: 0 },
              items: {
                type: "array" as const,
                items: {
                  type: "object" as const,
                  required: [
                    "activity_id",
                    "title",
                    "description",
                    "team",
                    "person",
                    "tool_source",
                    "timestamp",
                    "minutes_spent",
                    "minutes_estimated",
                    "cluster_id",
                    "score"
                  ],
                  additionalProperties: false,
                  properties: {
                    activity_id: { type: "string" as const },
                    title: { type: "string" as const },
                    description: { type: "string" as const },
                    team: { type: "string" as const },
                    person: { type: "string" as const },
                    tool_source: { type: "string" as const, enum: [...TOOL_SOURCES] },
                    timestamp: { type: "string" as const },
                    minutes_spent: { type: "integer" as const },
                    minutes_estimated: { type: "boolean" as const },
                    cluster_id: { type: "integer" as const, nullable: true },
                    score: { type: "number" as const }
                  }
                }
              }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          502: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = SimilarActivitiesQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        const message = parsedQuery.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const { query, limit, cluster_id: clusterId, min_score: minScore } = parsedQuery.data;
      const searchRes = await executeSimilarActivitiesSearch(app.db, app.mlClient, {
        query,
        limit,
        ...(clusterId !== undefined ? { clusterId } : {}),
        ...(minScore !== undefined ? { minScore } : {})
      });
      if (!searchRes.ok) {
        return sendAppError(reply, searchRes.error);
      }

      return reply.status(200).send(searchRes.value);
    }
  );
}

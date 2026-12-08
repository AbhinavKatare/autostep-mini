import type {
  OpportunitiesListResponse,
  OpportunityDetail,
  OpportunityItem
} from "@autostep-mini/tools";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { CLUSTER_STATUSES, TOOL_SOURCES, type ClusterStatus } from "../../db/models.js";
import type { Db } from "../../db/client.js";
import {
  listActivitiesByCluster,
  listClusterIdsByTeam,
  summarizeClusterActivitiesMetadata,
  type ActivityRow,
  type ClusterActivityMetadata
} from "../../db/repositories/activities.repo.js";
import {
  getOpportunityById,
  listOpportunities,
  listOpportunitiesByRun,
  type OpportunityWithCluster
} from "../../db/repositories/opportunities.repo.js";
import {
  formatErrorEnvelope,
  OPENAPI_ERROR_RESPONSE_SCHEMA,
  repoErrorToAppError,
  type AppError
} from "../../errors.js";
import { err, ok, type Result } from "../../result.js";
import {
  buildBreakdownFromPersistedCohort,
  type OpportunityScoreBreakdown,
  type ScoringWeightsConfig
} from "../../services/opportunity-scoring.js";

const SAMPLE_ACTIVITIES_LIMIT = 8;

const ListOpportunitiesQuerySchema = z.object({
  run_id: z.coerce.number().int().positive().optional(),
  status: z.enum(CLUSTER_STATUSES).optional(),
  team: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
});

const OpportunityIdParamsSchema = z.object({
  id: z.coerce.number().int().positive()
});

function serializeBreakdown(b: OpportunityScoreBreakdown): OpportunityItem["score_breakdown"] {
  return {
    frequency_per_week: b.frequencyPerWeek,
    normalized_frequency: b.normalizedFrequency,
    frequency_denominator: b.frequencyDenominator,
    avg_minutes: b.avgMinutes,
    normalized_avg_minutes: b.normalizedAvgMinutes,
    avg_minutes_denominator: b.avgMinutesDenominator,
    ease_score: b.easeScore,
    ease_weight: b.easeWeight,
    automation_efficiency: b.automationEfficiency,
    observation_weeks: b.observationWeeks,
    formula: b.formula,
    summary_reason: b.summaryReason
  };
}

function parseClusterRationale(rationale: string): {
  readonly easeRationale: string;
  readonly suggestedAutomation: string;
  readonly risks: string[];
} {
  const lines = rationale
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const easeLines: string[] = [];
  let suggestedAutomation = "";
  let risks: string[] = [];

  for (const line of lines) {
    if (line.toLowerCase().startsWith("suggested automation:")) {
      suggestedAutomation = line.slice("suggested automation:".length).trim();
    } else if (line.toLowerCase().startsWith("risks:")) {
      const rawRisks = line.slice("risks:".length).trim();
      if (rawRisks.length > 0 && rawRisks.toLowerCase() !== "none identified") {
        risks = rawRisks
          .split(/\s*;\s*/)
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
      }
    } else {
      easeLines.push(line);
    }
  }

  const easeRationale = easeLines.join(" ") || rationale.trim();
  if (suggestedAutomation.length === 0) {
    suggestedAutomation = easeRationale;
  }

  return {
    easeRationale,
    suggestedAutomation,
    risks
  };
}

function serializeOpportunityWithCluster(
  entry: OpportunityWithCluster,
  breakdown: OpportunityScoreBreakdown,
  metadata?: ClusterActivityMetadata
): OpportunityItem {
  const parsedRationale = parseClusterRationale(entry.cluster.rationale);

  return {
    id: entry.opportunity.id,
    cluster_id: entry.opportunity.clusterId,
    rank: entry.opportunity.rank,
    score: entry.opportunity.score,
    frequency_per_week: entry.opportunity.frequencyPerWeek,
    avg_minutes: entry.opportunity.avgMinutes,
    estimated_weekly_savings_hours: entry.opportunity.estimatedWeeklySavingsHours,
    score_breakdown: serializeBreakdown(breakdown),
    cluster: {
      id: entry.cluster.id,
      label: entry.cluster.label,
      summary: entry.cluster.summary,
      task_count: entry.cluster.taskCount,
      total_minutes: entry.cluster.totalMinutes,
      weekly_hours: entry.cluster.weeklyHours,
      ease_score: entry.cluster.easeScore,
      rationale: entry.cluster.rationale,
      status: entry.cluster.status,
      created_at: entry.cluster.createdAt,
      analysis_run_id: entry.cluster.analysisRunId
    },
    tools_involved: metadata?.toolsInvolved ?? [],
    teams: metadata?.teams ?? [],
    weekly_frequency: metadata?.weeklyFrequency ?? [],
    ease_rationale: parsedRationale.easeRationale,
    suggested_automation: parsedRationale.suggestedAutomation,
    risks: parsedRationale.risks
  };
}

function serializeSampleActivity(row: ActivityRow): OpportunityDetail["sample_activities"][number] {
  return {
    id: row.id,
    timestamp: row.timestamp,
    team: row.team,
    person: row.person,
    tool_source: row.toolSource,
    title: row.title,
    description: row.description,
    minutes_spent: row.minutesSpent,
    minutes_estimated: row.minutesEstimated
  };
}

export function buildOpportunitiesListPayload(
  db: Db,
  scoringConfig: ScoringWeightsConfig,
  filters: {
    readonly runId?: number;
    readonly status?: ClusterStatus;
    readonly team?: string;
    readonly limit?: number;
  } = {}
): Result<OpportunitiesListResponse, AppError> {
  const listRes = listOpportunities(db, {
    ...(filters.runId !== undefined ? { runId: filters.runId } : {}),
    ...(filters.status !== undefined ? { status: filters.status } : {})
  });
  if (!listRes.ok) {
    return err(repoErrorToAppError(listRes.error));
  }

  let filteredEntries = listRes.value;
  if (filters.team !== undefined) {
    const teamClustersRes = listClusterIdsByTeam(db, filters.team);
    if (!teamClustersRes.ok) {
      return err(repoErrorToAppError(teamClustersRes.error));
    }
    filteredEntries = filteredEntries.filter((entry) =>
      teamClustersRes.value.has(entry.cluster.id)
    );
  }

  const cohortMetrics = listRes.value.map((entry) => ({
    frequencyPerWeek: entry.opportunity.frequencyPerWeek,
    avgMinutes: entry.opportunity.avgMinutes
  }));

  const limitedEntries =
    filters.limit !== undefined ? filteredEntries.slice(0, filters.limit) : filteredEntries;

  const metadataRes = summarizeClusterActivitiesMetadata(
    db,
    limitedEntries.map((entry) => entry.cluster.id)
  );
  const metadataByCluster = metadataRes.ok
    ? metadataRes.value
    : new Map<number, ClusterActivityMetadata>();

  const items = limitedEntries.map((entry) => {
    const breakdown = buildBreakdownFromPersistedCohort({
      target: {
        frequencyPerWeek: entry.opportunity.frequencyPerWeek,
        avgMinutes: entry.opportunity.avgMinutes,
        estimatedWeeklySavingsHours: entry.opportunity.estimatedWeeklySavingsHours,
        easeScore: entry.cluster.easeScore,
        taskCount: entry.cluster.taskCount
      },
      cohort: cohortMetrics,
      config: scoringConfig
    });
    return serializeOpportunityWithCluster(
      entry,
      breakdown,
      metadataByCluster.get(entry.cluster.id)
    );
  });

  return ok({
    items,
    total: items.length
  });
}

export function buildOpportunityDetailPayload(
  db: Db,
  scoringConfig: ScoringWeightsConfig,
  opportunityId: number
): Result<OpportunityDetail, AppError> {
  const oppRes = getOpportunityById(db, opportunityId);
  if (!oppRes.ok) {
    return err(repoErrorToAppError(oppRes.error));
  }

  const entry = oppRes.value;
  const cohortRes = listOpportunitiesByRun(db, entry.cluster.analysisRunId);
  const cohortMetrics = cohortRes.ok
    ? cohortRes.value.map((row) => ({
        frequencyPerWeek: row.opportunity.frequencyPerWeek,
        avgMinutes: row.opportunity.avgMinutes
      }))
    : [
        {
          frequencyPerWeek: entry.opportunity.frequencyPerWeek,
          avgMinutes: entry.opportunity.avgMinutes
        }
      ];

  const breakdown = buildBreakdownFromPersistedCohort({
    target: {
      frequencyPerWeek: entry.opportunity.frequencyPerWeek,
      avgMinutes: entry.opportunity.avgMinutes,
      estimatedWeeklySavingsHours: entry.opportunity.estimatedWeeklySavingsHours,
      easeScore: entry.cluster.easeScore,
      taskCount: entry.cluster.taskCount
    },
    cohort: cohortMetrics,
    config: scoringConfig
  });

  const activitiesRes = listActivitiesByCluster(db, entry.cluster.id);
  const sampleActivities = activitiesRes.ok
    ? activitiesRes.value.slice(0, SAMPLE_ACTIVITIES_LIMIT).map(serializeSampleActivity)
    : [];

  const metadataRes = summarizeClusterActivitiesMetadata(db, [entry.cluster.id]);
  const metadata = metadataRes.ok ? metadataRes.value.get(entry.cluster.id) : undefined;

  return ok({
    ...serializeOpportunityWithCluster(entry, breakdown, metadata),
    sample_activities: sampleActivities
  });
}

function sendAppError(reply: FastifyReply, appError: AppError): FastifyReply {
  return reply
    .status(appError.statusCode)
    .send(formatErrorEnvelope(appError.code, appError.message));
}

const OPENAPI_SCORE_BREAKDOWN_SCHEMA = {
  type: "object" as const,
  required: [
    "frequency_per_week",
    "normalized_frequency",
    "frequency_denominator",
    "avg_minutes",
    "normalized_avg_minutes",
    "avg_minutes_denominator",
    "ease_score",
    "ease_weight",
    "automation_efficiency",
    "observation_weeks",
    "formula",
    "summary_reason"
  ],
  additionalProperties: false,
  properties: {
    frequency_per_week: { type: "number" as const },
    normalized_frequency: { type: "number" as const },
    frequency_denominator: { type: "number" as const },
    avg_minutes: { type: "number" as const },
    normalized_avg_minutes: { type: "number" as const },
    avg_minutes_denominator: { type: "number" as const },
    ease_score: { type: "integer" as const },
    ease_weight: { type: "number" as const },
    automation_efficiency: { type: "number" as const },
    observation_weeks: { type: "integer" as const },
    formula: { type: "string" as const },
    summary_reason: { type: "string" as const }
  }
};

const OPENAPI_CLUSTER_SUMMARY_SCHEMA = {
  type: "object" as const,
  required: [
    "id",
    "label",
    "summary",
    "task_count",
    "total_minutes",
    "weekly_hours",
    "ease_score",
    "rationale",
    "status",
    "created_at",
    "analysis_run_id"
  ],
  additionalProperties: false,
  properties: {
    id: { type: "integer" as const },
    label: { type: "string" as const },
    summary: { type: "string" as const },
    task_count: { type: "integer" as const },
    total_minutes: { type: "integer" as const },
    weekly_hours: { type: "number" as const },
    ease_score: { type: "integer" as const },
    rationale: { type: "string" as const },
    status: { type: "string" as const, enum: [...CLUSTER_STATUSES] },
    created_at: { type: "string" as const },
    analysis_run_id: { type: "integer" as const }
  }
};

const OPENAPI_OPPORTUNITY_ITEM_SCHEMA = {
  type: "object" as const,
  required: [
    "id",
    "cluster_id",
    "rank",
    "score",
    "frequency_per_week",
    "avg_minutes",
    "estimated_weekly_savings_hours",
    "score_breakdown",
    "cluster"
  ],
  additionalProperties: false,
  properties: {
    id: { type: "integer" as const },
    cluster_id: { type: "integer" as const },
    rank: { type: "integer" as const },
    score: { type: "number" as const },
    frequency_per_week: { type: "number" as const },
    avg_minutes: { type: "number" as const },
    estimated_weekly_savings_hours: { type: "number" as const },
    score_breakdown: OPENAPI_SCORE_BREAKDOWN_SCHEMA,
    cluster: OPENAPI_CLUSTER_SUMMARY_SCHEMA,
    tools_involved: { type: "array" as const, items: { type: "string" as const } },
    teams: { type: "array" as const, items: { type: "string" as const } },
    weekly_frequency: {
      type: "array" as const,
      items: {
        type: "object" as const,
        required: ["week_start", "count"],
        additionalProperties: false,
        properties: {
          week_start: { type: "string" as const },
          count: { type: "integer" as const }
        }
      }
    },
    ease_rationale: { type: "string" as const },
    suggested_automation: { type: "string" as const },
    risks: { type: "array" as const, items: { type: "string" as const } }
  }
};

const OPENAPI_SAMPLE_ACTIVITY_SCHEMA = {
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
    "minutes_estimated"
  ],
  additionalProperties: false,
  properties: {
    id: { type: "string" as const },
    timestamp: { type: "string" as const },
    team: { type: "string" as const },
    person: { type: "string" as const },
    tool_source: { type: "string" as const, enum: [...TOOL_SOURCES] },
    title: { type: "string" as const },
    description: { type: "string" as const },
    minutes_spent: { type: "integer" as const },
    minutes_estimated: { type: "boolean" as const }
  }
};

export default async function opportunitiesRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    "/",
    {
      schema: {
        tags: ["opportunities"],
        summary: "List ranked automation opportunities with score breakdown",
        response: {
          200: {
            type: "object" as const,
            required: ["items", "total"],
            additionalProperties: false,
            properties: {
              items: { type: "array" as const, items: OPENAPI_OPPORTUNITY_ITEM_SCHEMA },
              total: { type: "integer" as const, minimum: 0 }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedQuery = ListOpportunitiesQuerySchema.safeParse(request.query);
      if (!parsedQuery.success) {
        const message = parsedQuery.error.issues
          .map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`)
          .join("; ");
        return reply.status(400).send(formatErrorEnvelope("VALIDATION_ERROR", message));
      }

      const payloadRes = buildOpportunitiesListPayload(app.db, app.config.scoring, {
        ...(parsedQuery.data.run_id !== undefined ? { runId: parsedQuery.data.run_id } : {}),
        ...(parsedQuery.data.status !== undefined ? { status: parsedQuery.data.status } : {}),
        ...(parsedQuery.data.team !== undefined ? { team: parsedQuery.data.team } : {}),
        ...(parsedQuery.data.limit !== undefined ? { limit: parsedQuery.data.limit } : {})
      });
      if (!payloadRes.ok) {
        return sendAppError(reply, payloadRes.error);
      }

      return reply.status(200).send(payloadRes.value);
    }
  );

  app.get(
    "/:id",
    {
      schema: {
        tags: ["opportunities"],
        summary: "Get a single automation opportunity with score breakdown and sample activities",
        response: {
          200: {
            type: "object" as const,
            required: [...OPENAPI_OPPORTUNITY_ITEM_SCHEMA.required, "sample_activities"],
            additionalProperties: false,
            properties: {
              ...OPENAPI_OPPORTUNITY_ITEM_SCHEMA.properties,
              sample_activities: {
                type: "array" as const,
                items: OPENAPI_SAMPLE_ACTIVITY_SCHEMA
              }
            }
          },
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          404: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedParams = OpportunityIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        return reply
          .status(400)
          .send(
            formatErrorEnvelope("VALIDATION_ERROR", "Opportunity ID must be a positive integer")
          );
      }

      const detailRes = buildOpportunityDetailPayload(
        app.db,
        app.config.scoring,
        parsedParams.data.id
      );
      if (!detailRes.ok) {
        return sendAppError(reply, detailRes.error);
      }

      return reply.status(200).send(detailRes.value);
    }
  );
}

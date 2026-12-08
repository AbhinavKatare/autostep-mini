import type {
  ClusterRoiReport as ClusterRoiReportDto,
  PortfolioRoiSummary as PortfolioRoiSummaryDto
} from "@autostep-mini/tools";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { CLUSTER_STATUSES, ROI_PERIODS } from "../../db/models.js";
import { formatErrorEnvelope, OPENAPI_ERROR_RESPONSE_SCHEMA, type AppError } from "../../errors.js";
import {
  getPortfolioRoiSummary,
  refreshAndBuildClusterRoiReport,
  type ClusterRoiReport,
  type PortfolioRoiSummary
} from "../../services/roi-calculator.js";

const ClusterIdParamsSchema = z.object({
  id: z.coerce.number().int().positive()
});

export function serializeClusterRoiReport(report: ClusterRoiReport): ClusterRoiReportDto {
  return {
    cluster: {
      id: report.cluster.id,
      label: report.cluster.label,
      summary: report.cluster.summary,
      status: report.cluster.status,
      ease_score: report.cluster.easeScore,
      task_count: report.cluster.taskCount,
      weekly_hours: report.cluster.weeklyHours
    },
    deployed_at: report.deployedAt,
    automation:
      report.automation !== null
        ? {
            id: report.automation.id,
            name: report.automation.name,
            type: report.automation.type,
            enabled: report.automation.enabled,
            deployed_at: report.automation.deployedAt
          }
        : null,
    confidence: report.confidence,
    metrics: {
      before_weeks: report.metrics.beforeWeeks,
      after_weeks: report.metrics.afterWeeks,
      after_weeks_with_activity: report.metrics.afterWeeksWithActivity,
      before_weekly_hours: report.metrics.beforeWeeklyHours,
      after_weekly_hours: report.metrics.afterWeeklyHours,
      weekly_hours_saved: report.metrics.weeklyHoursSaved,
      hours_saved: report.metrics.hoursSaved,
      reduction_pct: report.metrics.reductionPct,
      annualized_hours_saved: report.metrics.annualizedHoursSaved,
      annualized_savings: report.metrics.annualizedSavings,
      realized_value_saved: report.metrics.realizedValueSaved,
      build_cost: report.metrics.buildCost,
      roi: report.metrics.roi,
      automated_runs: report.metrics.automatedRuns,
      runs_per_week: report.metrics.runsPerWeek,
      baseline_minutes_per_run: report.metrics.baselineMinutesPerRun,
      executed_runs: report.metrics.executedRuns,
      failed_runs: report.metrics.failedRuns,
      success_rate: report.metrics.successRate,
      avg_processing_time_ms: report.metrics.avgProcessingTimeMs,
      has_enough_after_data: report.metrics.hasEnoughAfterData,
      comparison_status: report.metrics.comparisonStatus,
      comparison_label: report.metrics.comparisonLabel,
      data_sources: { ...report.metrics.dataSources },
      numbers: { ...report.metrics.numbers }
    },
    time_series: report.timeSeries.map((point) => ({
      week_start: point.weekStart,
      period: point.period,
      task_count: point.taskCount,
      total_minutes: point.totalMinutes,
      hours: point.hours,
      automated_runs: point.automatedRuns
    }))
  };
}

export function serializePortfolioRoiSummary(summary: PortfolioRoiSummary): PortfolioRoiSummaryDto {
  return {
    total_clusters_automated: summary.totalClustersAutomated,
    total_hours_saved: summary.totalHoursSaved,
    total_weekly_hours_saved: summary.totalWeeklyHoursSaved,
    avg_reduction_pct: summary.avgReductionPct,
    total_annualized_savings: summary.totalAnnualizedSavings,
    total_realized_value_saved: summary.totalRealizedValueSaved,
    total_build_cost: summary.totalBuildCost,
    portfolio_roi: summary.portfolioRoi,
    total_automated_runs: summary.totalAutomatedRuns,
    runs_per_week: summary.runsPerWeek,
    success_rate: summary.successRate,
    avg_processing_time_ms: summary.avgProcessingTimeMs,
    confidence: summary.confidence,
    data_sources: { ...summary.dataSources },
    numbers: { ...summary.numbers },
    config: {
      hourly_rate: summary.config.hourlyRate,
      build_hours: summary.config.buildHours
    },
    clusters: summary.clusters.map(serializeClusterRoiReport)
  };
}

function sendAppError(reply: FastifyReply, appError: AppError): FastifyReply {
  return reply
    .status(appError.statusCode)
    .send(formatErrorEnvelope(appError.code, appError.message));
}

const OPENAPI_TIME_SERIES_POINT_SCHEMA = {
  type: "object" as const,
  required: ["week_start", "period", "task_count", "total_minutes", "hours", "automated_runs"],
  additionalProperties: false,
  properties: {
    week_start: { type: "string" as const },
    period: { type: "string" as const, enum: [...ROI_PERIODS] },
    task_count: { type: "integer" as const },
    total_minutes: { type: "integer" as const },
    hours: { type: "number" as const },
    automated_runs: { type: "integer" as const }
  }
};

const OPENAPI_DATA_SOURCE_ENUM = ["measured", "estimated"] as const;

const OPENAPI_CONFIDENCE_SCHEMA = {
  type: "object" as const,
  required: [
    "level",
    "reason",
    "measured_runs",
    "after_weeks_with_activity",
    "has_enough_after_data",
    "comparison_status",
    "comparison_label"
  ],
  additionalProperties: false,
  properties: {
    level: { type: "string" as const, enum: ["none", "low", "medium", "high"] },
    reason: { type: "string" as const },
    measured_runs: { type: "integer" as const },
    after_weeks_with_activity: { type: "integer" as const },
    has_enough_after_data: { type: "boolean" as const },
    comparison_status: { type: "string" as const, enum: ["ready", "not_enough_data"] },
    comparison_label: { type: "string" as const }
  }
};

const OPENAPI_CLUSTER_ROI_REPORT_SCHEMA = {
  type: "object" as const,
  required: ["cluster", "deployed_at", "automation", "confidence", "metrics", "time_series"],
  additionalProperties: false,
  properties: {
    cluster: {
      type: "object" as const,
      required: ["id", "label", "summary", "status", "ease_score", "task_count", "weekly_hours"],
      additionalProperties: false,
      properties: {
        id: { type: "integer" as const },
        label: { type: "string" as const },
        summary: { type: "string" as const },
        status: { type: "string" as const, enum: [...CLUSTER_STATUSES] },
        ease_score: { type: "integer" as const },
        task_count: { type: "integer" as const },
        weekly_hours: { type: "number" as const }
      }
    },
    deployed_at: { type: "string" as const, nullable: true },
    automation: {
      type: "object" as const,
      nullable: true,
      additionalProperties: false,
      required: ["id", "name", "type", "enabled", "deployed_at"],
      properties: {
        id: { type: "integer" as const },
        name: { type: "string" as const },
        type: { type: "string" as const },
        enabled: { type: "boolean" as const },
        deployed_at: { type: "string" as const, nullable: true }
      }
    },
    confidence: OPENAPI_CONFIDENCE_SCHEMA,
    metrics: {
      type: "object" as const,
      required: [
        "before_weeks",
        "after_weeks",
        "after_weeks_with_activity",
        "before_weekly_hours",
        "after_weekly_hours",
        "weekly_hours_saved",
        "hours_saved",
        "reduction_pct",
        "annualized_hours_saved",
        "annualized_savings",
        "realized_value_saved",
        "build_cost",
        "roi",
        "automated_runs",
        "runs_per_week",
        "baseline_minutes_per_run",
        "executed_runs",
        "failed_runs",
        "success_rate",
        "avg_processing_time_ms",
        "has_enough_after_data",
        "comparison_status",
        "comparison_label",
        "data_sources",
        "numbers"
      ],
      additionalProperties: false,
      properties: {
        before_weeks: { type: "integer" as const },
        after_weeks: { type: "integer" as const },
        after_weeks_with_activity: { type: "integer" as const },
        before_weekly_hours: { type: "number" as const },
        after_weekly_hours: { type: "number" as const },
        weekly_hours_saved: { type: "number" as const },
        hours_saved: { type: "number" as const },
        reduction_pct: { type: "number" as const },
        annualized_hours_saved: { type: "number" as const },
        annualized_savings: { type: "number" as const },
        realized_value_saved: { type: "number" as const },
        build_cost: { type: "number" as const },
        roi: { type: "number" as const },
        automated_runs: { type: "integer" as const },
        runs_per_week: { type: "number" as const },
        baseline_minutes_per_run: { type: "number" as const },
        executed_runs: { type: "integer" as const },
        failed_runs: { type: "integer" as const },
        success_rate: { type: "number" as const },
        avg_processing_time_ms: { type: "number" as const, nullable: true },
        has_enough_after_data: { type: "boolean" as const },
        comparison_status: { type: "string" as const, enum: ["ready", "not_enough_data"] },
        comparison_label: { type: "string" as const },
        data_sources: {
          type: "object" as const,
          additionalProperties: { type: "string" as const, enum: [...OPENAPI_DATA_SOURCE_ENUM] }
        },
        numbers: {
          type: "object" as const,
          additionalProperties: {
            type: "object" as const,
            required: ["value", "data_source"],
            properties: {
              value: { type: "number" as const, nullable: true },
              data_source: { type: "string" as const, enum: [...OPENAPI_DATA_SOURCE_ENUM] }
            }
          }
        }
      }
    },
    time_series: { type: "array" as const, items: OPENAPI_TIME_SERIES_POINT_SCHEMA }
  }
};

export default async function roiRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    "/summary",
    {
      schema: {
        tags: ["roi"],
        summary: "Get measured portfolio ROI summary with confidence and data provenance",
        response: {
          200: {
            type: "object" as const,
            required: [
              "total_clusters_automated",
              "total_hours_saved",
              "total_weekly_hours_saved",
              "avg_reduction_pct",
              "total_annualized_savings",
              "total_realized_value_saved",
              "total_build_cost",
              "portfolio_roi",
              "total_automated_runs",
              "runs_per_week",
              "success_rate",
              "avg_processing_time_ms",
              "confidence",
              "data_sources",
              "numbers",
              "config",
              "clusters"
            ],
            additionalProperties: false,
            properties: {
              total_clusters_automated: { type: "integer" as const },
              total_hours_saved: { type: "number" as const },
              total_weekly_hours_saved: { type: "number" as const },
              avg_reduction_pct: { type: "number" as const },
              total_annualized_savings: { type: "number" as const },
              total_realized_value_saved: { type: "number" as const },
              total_build_cost: { type: "number" as const },
              portfolio_roi: { type: "number" as const },
              total_automated_runs: { type: "integer" as const },
              runs_per_week: { type: "number" as const },
              success_rate: { type: "number" as const },
              avg_processing_time_ms: { type: "number" as const, nullable: true },
              confidence: OPENAPI_CONFIDENCE_SCHEMA,
              data_sources: {
                type: "object" as const,
                additionalProperties: {
                  type: "string" as const,
                  enum: [...OPENAPI_DATA_SOURCE_ENUM]
                }
              },
              numbers: {
                type: "object" as const,
                additionalProperties: {
                  type: "object" as const,
                  required: ["value", "data_source"],
                  properties: {
                    value: { type: "number" as const, nullable: true },
                    data_source: { type: "string" as const, enum: [...OPENAPI_DATA_SOURCE_ENUM] }
                  }
                }
              },
              config: {
                type: "object" as const,
                required: ["hourly_rate", "build_hours"],
                additionalProperties: false,
                properties: {
                  hourly_rate: { type: "number" as const },
                  build_hours: { type: "number" as const }
                }
              },
              clusters: { type: "array" as const, items: OPENAPI_CLUSTER_ROI_REPORT_SCHEMA }
            }
          }
        }
      }
    },
    async (_request, reply) => {
      const summaryRes = getPortfolioRoiSummary(app.db, app.config.roi);
      if (!summaryRes.ok) {
        return sendAppError(reply, summaryRes.error);
      }

      return reply.status(200).send(serializePortfolioRoiSummary(summaryRes.value));
    }
  );

  app.get(
    "/clusters/:id",
    {
      schema: {
        tags: ["roi"],
        summary: "Get before/after ROI metrics and weekly time-series for a single cluster",
        response: {
          200: OPENAPI_CLUSTER_ROI_REPORT_SCHEMA,
          400: OPENAPI_ERROR_RESPONSE_SCHEMA,
          404: OPENAPI_ERROR_RESPONSE_SCHEMA
        }
      }
    },
    async (request, reply) => {
      const parsedParams = ClusterIdParamsSchema.safeParse(request.params);
      if (!parsedParams.success) {
        return reply
          .status(400)
          .send(formatErrorEnvelope("VALIDATION_ERROR", "Cluster ID must be a positive integer"));
      }

      const reportRes = refreshAndBuildClusterRoiReport(
        app.db,
        parsedParams.data.id,
        app.config.roi
      );
      if (!reportRes.ok) {
        return sendAppError(reply, reportRes.error);
      }

      return reply.status(200).send(serializeClusterRoiReport(reportRes.value));
    }
  );
}

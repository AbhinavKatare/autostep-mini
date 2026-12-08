import {
  toolBackendErr,
  type AutostepToolsBackend,
  type ToolBackendError,
  type ToolBackendErrorKind
} from "@autostep-mini/tools";
import type { MlClient } from "../clients/ml-client.js";
import type { Db } from "../db/client.js";
import { listWebhookEvents } from "../db/repositories/webhook-events.repo.js";
import { repoErrorToAppError, type AppError } from "../errors.js";
import { err, ok } from "../result.js";
import { executeSimilarActivitiesSearch } from "../routes/v1/activities.routes.js";
import { buildTriageRunsPayload } from "../routes/v1/automations.routes.js";
import {
  buildOpportunitiesListPayload,
  buildOpportunityDetailPayload
} from "../routes/v1/opportunities.routes.js";
import {
  serializeClusterRoiReport,
  serializePortfolioRoiSummary
} from "../routes/v1/roi.routes.js";
import { serializeWebhookEvent } from "../routes/v1/webhooks.routes.js";
import type { RoiConfig } from "../config.js";
import type { RetriageIssueRunner } from "./github-issue-triage.js";
import type { GitHubLiveClient } from "./github-live.js";
import type { ScoringWeightsConfig } from "./opportunity-scoring.js";
import { getPortfolioRoiSummary, refreshAndBuildClusterRoiReport } from "./roi-calculator.js";

export interface ApiToolsBackendDeps {
  readonly db: Db;
  readonly mlClient: MlClient;
  readonly scoringConfig: ScoringWeightsConfig;
  readonly roiConfig: RoiConfig;
  readonly githubLive: GitHubLiveClient;
  readonly retriageRunner: RetriageIssueRunner;
}

function mapAppErrorToToolError(error: AppError): ToolBackendError {
  let kind: ToolBackendErrorKind = "internal";
  if (error.statusCode === 404 || error.code === "NOT_FOUND") {
    kind = "not_found";
  } else if (error.statusCode === 400 || error.code === "VALIDATION_ERROR") {
    kind = "validation";
  } else if (error.statusCode === 504) {
    kind = "timeout";
  } else if (error.statusCode === 502 || error.code === "UPSTREAM_ERROR") {
    kind = "network";
  }

  return toolBackendErr(kind, error.message, {
    statusCode: error.statusCode,
    apiCode: error.code
  });
}

export function createApiToolsBackend(deps: ApiToolsBackendDeps): AutostepToolsBackend {
  return {
    async listOpportunities(params) {
      const res = buildOpportunitiesListPayload(deps.db, deps.scoringConfig, {
        ...(params?.team !== undefined ? { team: params.team } : {}),
        ...(params?.limit !== undefined ? { limit: params.limit } : {})
      });
      if (!res.ok) {
        return err(mapAppErrorToToolError(res.error));
      }
      return ok(res.value);
    },

    async getOpportunityDetails(opportunityId) {
      const res = buildOpportunityDetailPayload(deps.db, deps.scoringConfig, opportunityId);
      if (!res.ok) {
        return err(mapAppErrorToToolError(res.error));
      }
      return ok(res.value);
    },

    async getRoiSummary() {
      const res = getPortfolioRoiSummary(deps.db, deps.roiConfig);
      if (!res.ok) {
        return err(mapAppErrorToToolError(res.error));
      }
      return ok(serializePortfolioRoiSummary(res.value));
    },

    async getClusterRoi(clusterId) {
      const res = refreshAndBuildClusterRoiReport(deps.db, clusterId, deps.roiConfig);
      if (!res.ok) {
        return err(mapAppErrorToToolError(res.error));
      }
      return ok(serializeClusterRoiReport(res.value));
    },

    async searchSimilarTasks(params) {
      const res = await executeSimilarActivitiesSearch(deps.db, deps.mlClient, {
        query: params.query,
        limit: params.limit ?? 5
      });
      if (!res.ok) {
        return err(mapAppErrorToToolError(res.error));
      }
      return ok(res.value);
    },

    async listRecentWebhookEvents(params) {
      const res = listWebhookEvents(deps.db, {
        limit: params?.limit ?? 10
      });
      if (!res.ok) {
        return err(mapAppErrorToToolError(repoErrorToAppError(res.error)));
      }
      const items = res.value.map(serializeWebhookEvent);
      return ok({
        items,
        total: items.length
      });
    },

    async listRepoIssues(params) {
      const res = await deps.githubLive.listRepoIssues(params);
      if (!res.ok) {
        return err(mapAppErrorToToolError(res.error));
      }
      return ok(res.value);
    },

    async summarizeRecentActivity(params) {
      const res = await deps.githubLive.summarizeRecentActivity(params);
      if (!res.ok) {
        return err(mapAppErrorToToolError(res.error));
      }
      return ok(res.value);
    },

    async getTriageRuns(params) {
      const res = buildTriageRunsPayload(deps.db, params?.limit ?? 20);
      if (!res.ok) {
        return err(mapAppErrorToToolError(res.error));
      }
      return ok(res.value);
    },

    async retriageIssue(params) {
      if (params.confirm !== true) {
        return err(
          toolBackendErr("validation", "Confirmation required: pass confirm: true to re-triage", {
            statusCode: 400,
            apiCode: "CONFIRMATION_REQUIRED"
          })
        );
      }
      const res = await deps.retriageRunner.retriage({
        repo: params.repo,
        issueNumber: params.issue_number,
        confirm: true
      });
      if (!res.ok) {
        return err(mapAppErrorToToolError(res.error));
      }
      return ok(res.value);
    }
  };
}

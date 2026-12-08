import type { RoiConfig } from "../config.js";
import type { Db } from "../db/client.js";
import type { Automation, Cluster } from "../db/models.js";
import { getLatestCompletedRun } from "../db/repositories/analysis-runs.repo.js";
import { createAutomation } from "../db/repositories/automations.repo.js";
import { getCluster, listClustersByRun } from "../db/repositories/clusters.repo.js";
import {
  listOpportunities,
  listOpportunitiesByRun
} from "../db/repositories/opportunities.repo.js";
import { createAppError, repoErrorToAppError, type AppError } from "../errors.js";
import { err, ok, type Result } from "../result.js";
import {
  DEFAULT_GITHUB_TRIAGE_MINUTES_SAVED,
  GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE
} from "./github-issue-triage.js";
import {
  DEFAULT_BASELINE_MINUTES_SAVED,
  LEAD_TO_CRM_AUTOMATION_TYPE
} from "./lead-crm-automation.js";
import {
  DEFAULT_ROI_CONFIG,
  deployClusterAutomation,
  type ClusterRoiReport
} from "./roi-calculator.js";

export interface DeployAutomationInput {
  readonly clusterId?: number;
  readonly name?: string;
  readonly type?: string;
  readonly source?: "generic" | "slack" | "github";
  readonly minutesSavedPerRun?: number;
  readonly slackWebhookUrl?: string;
  readonly deployedAt?: string;
}

export interface DeployAutomationOutcome {
  readonly automation: Automation;
  readonly cluster: Cluster;
  readonly baselineMinutesPerRun: number;
  readonly roiReport: ClusterRoiReport;
}

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveTargetClusterForDeploy(
  db: Db,
  requestedClusterId?: number
): Result<{ readonly cluster: Cluster; readonly avgMinutesFromOpportunity?: number }, AppError> {
  if (requestedClusterId !== undefined) {
    const clusterRes = getCluster(db, requestedClusterId);
    if (!clusterRes.ok) {
      return err(repoErrorToAppError(clusterRes.error));
    }

    const oppsRes = listOpportunities(db);
    const matchingOpp = oppsRes.ok
      ? oppsRes.value.find((o) => o.cluster.id === requestedClusterId)
      : undefined;

    return ok({
      cluster: clusterRes.value,
      ...(matchingOpp !== undefined
        ? { avgMinutesFromOpportunity: matchingOpp.opportunity.avgMinutes }
        : {})
    });
  }

  const allOppsRes = listOpportunities(db);
  if (allOppsRes.ok && allOppsRes.value.length > 0) {
    const topOpp = allOppsRes.value[0];
    if (topOpp !== undefined) {
      return ok({
        cluster: topOpp.cluster,
        avgMinutesFromOpportunity: topOpp.opportunity.avgMinutes
      });
    }
  }

  const latestRunRes = getLatestCompletedRun(db);
  if (latestRunRes.ok && latestRunRes.value !== null) {
    const runOppsRes = listOpportunitiesByRun(db, latestRunRes.value.id);
    if (runOppsRes.ok && runOppsRes.value.length > 0) {
      const topRunOpp = runOppsRes.value[0];
      if (topRunOpp !== undefined) {
        return ok({
          cluster: topRunOpp.cluster,
          avgMinutesFromOpportunity: topRunOpp.opportunity.avgMinutes
        });
      }
    }

    const clustersRes = listClustersByRun(db, latestRunRes.value.id);
    if (clustersRes.ok && clustersRes.value.length > 0) {
      const sorted = [...clustersRes.value].sort((a, b) => b.weeklyHours - a.weeklyHours);
      const topCluster = sorted[0];
      if (topCluster !== undefined) {
        return ok({ cluster: topCluster });
      }
    }
  }

  return err(
    createAppError(
      400,
      "VALIDATION_ERROR",
      "No cluster found to deploy automation for; run analysis or specify cluster_id"
    )
  );
}

export function deployAutomationForCluster(
  db: Db,
  input: DeployAutomationInput = {},
  roiConfig: RoiConfig = DEFAULT_ROI_CONFIG
): Result<DeployAutomationOutcome, AppError> {
  const targetRes = resolveTargetClusterForDeploy(db, input.clusterId);
  if (!targetRes.ok) {
    return targetRes;
  }

  const { cluster, avgMinutesFromOpportunity } = targetRes.value;
  const clusterAvgMinutes =
    cluster.taskCount > 0 && cluster.totalMinutes > 0
      ? roundTo2(cluster.totalMinutes / cluster.taskCount)
      : undefined;

  const automationType = input.type ?? LEAD_TO_CRM_AUTOMATION_TYPE;
  const isGitHubTriage = automationType === GITHUB_ISSUE_TRIAGE_AUTOMATION_TYPE;

  const baselineMinutesPerRun = roundTo2(
    input.minutesSavedPerRun ??
      (isGitHubTriage
        ? DEFAULT_GITHUB_TRIAGE_MINUTES_SAVED
        : ((avgMinutesFromOpportunity !== undefined && avgMinutesFromOpportunity > 0
            ? avgMinutesFromOpportunity
            : undefined) ??
          clusterAvgMinutes ??
          DEFAULT_BASELINE_MINUTES_SAVED))
  );

  const automationName =
    input.name ??
    (isGitHubTriage
      ? `GitHub Issue Auto-Triage (${cluster.label})`
      : `Lead Form to CRM (${cluster.label})`);
  const source = input.source ?? (isGitHubTriage ? "github" : "generic");
  const deployedAt = input.deployedAt ?? new Date().toISOString();

  const createdRes = createAutomation(db, {
    clusterId: cluster.id,
    name: automationName,
    type: automationType,
    config: {
      source,
      minutes_saved_per_run: baselineMinutesPerRun,
      ...(input.slackWebhookUrl !== undefined ? { slack_webhook_url: input.slackWebhookUrl } : {})
    },
    enabled: true,
    deployedAt
  });
  if (!createdRes.ok) {
    return err(repoErrorToAppError(createdRes.error));
  }

  const roiRes = deployClusterAutomation(db, createdRes.value.id, deployedAt, roiConfig);
  if (!roiRes.ok) {
    return roiRes;
  }

  const deployedAutomation = roiRes.value.automation ?? createdRes.value;

  return ok({
    automation: deployedAutomation,
    cluster: roiRes.value.cluster,
    baselineMinutesPerRun,
    roiReport: roiRes.value
  });
}

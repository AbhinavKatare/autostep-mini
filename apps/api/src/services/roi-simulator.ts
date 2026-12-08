import type { RoiConfig } from "../config.js";
import type { Db } from "../db/client.js";
import type { Cluster, NewActivity } from "../db/models.js";
import { insertActivities, listActivitiesByCluster } from "../db/repositories/activities.repo.js";
import { createAutomation, listAutomations } from "../db/repositories/automations.repo.js";
import { insertAutomationRun } from "../db/repositories/automation-runs.repo.js";
import { getCluster, listClustersByRun } from "../db/repositories/clusters.repo.js";
import { getLatestCompletedRun } from "../db/repositories/analysis-runs.repo.js";
import { listOpportunitiesByRun } from "../db/repositories/opportunities.repo.js";
import { insertWebhookEvent } from "../db/repositories/webhook-events.repo.js";
import { createAppError, repoErrorToAppError, type AppError } from "../errors.js";
import { err, ok, type Result } from "../result.js";
import {
  deployClusterAutomation,
  refreshAndBuildClusterRoiReport,
  toUtcWeekStart,
  type ClusterRoiReport
} from "./roi-calculator.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface SimulateAfterDataInput {
  readonly clusterId?: number;
  readonly weeks?: number;
  readonly residualRatio?: number;
}

export interface SimulateAfterDataResult {
  readonly illustrative: true;
  readonly dataSource: "illustrative";
  readonly clusterId: number;
  readonly automationId: number;
  readonly deployedAt: string;
  readonly weeksSimulated: number;
  readonly simulatedActivitiesInserted: number;
  readonly simulatedWebhookRunsInserted: number;
  readonly roiReport: ClusterRoiReport;
}

function resolveTargetCluster(db: Db, requestedClusterId?: number): Result<Cluster, AppError> {
  if (requestedClusterId !== undefined) {
    const clusterRes = getCluster(db, requestedClusterId);
    if (!clusterRes.ok) {
      return err(repoErrorToAppError(clusterRes.error));
    }
    return ok(clusterRes.value);
  }

  const latestRunRes = getLatestCompletedRun(db);
  if (!latestRunRes.ok) {
    return err(repoErrorToAppError(latestRunRes.error));
  }
  if (latestRunRes.value === null) {
    return err(
      createAppError(
        400,
        "VALIDATION_ERROR",
        "No completed analysis run found; run analysis before simulating after-data"
      )
    );
  }

  const oppsRes = listOpportunitiesByRun(db, latestRunRes.value.id);
  if (oppsRes.ok && oppsRes.value.length > 0) {
    const firstOpp = oppsRes.value[0];
    if (firstOpp !== undefined) {
      return ok(firstOpp.cluster);
    }
  }

  const clustersRes = listClustersByRun(db, latestRunRes.value.id);
  if (!clustersRes.ok) {
    return err(repoErrorToAppError(clustersRes.error));
  }
  const firstCluster = clustersRes.value[0];
  if (firstCluster === undefined) {
    return err(
      createAppError(
        400,
        "VALIDATION_ERROR",
        "No clusters found; run analysis before simulating after-data"
      )
    );
  }
  return ok(firstCluster);
}

function nextMondayAfter(isoTimestamp: string): number {
  const weekStartStr = toUtcWeekStart(isoTimestamp);
  const mondayMs = Date.parse(`${weekStartStr}T09:00:00.000Z`);
  return mondayMs + 7 * MS_PER_DAY;
}

export function simulateAfterDataForCluster(
  db: Db,
  input: SimulateAfterDataInput,
  roiConfig: RoiConfig
): Result<SimulateAfterDataResult, AppError> {
  const weeks = input.weeks ?? 4;
  const residualRatio = input.residualRatio ?? 0.15;

  const clusterRes = resolveTargetCluster(db, input.clusterId);
  if (!clusterRes.ok) {
    return clusterRes;
  }
  const cluster = clusterRes.value;

  const activitiesRes = listActivitiesByCluster(db, cluster.id);
  if (!activitiesRes.ok) {
    return err(repoErrorToAppError(activitiesRes.error));
  }
  const baselineActivities = activitiesRes.value;
  if (baselineActivities.length === 0) {
    return err(
      createAppError(
        400,
        "VALIDATION_ERROR",
        `Cluster ${cluster.id} has no baseline activities to simulate from`
      )
    );
  }

  const latestBaselineTs = baselineActivities.reduce(
    (maxTs, a) => (a.timestamp > maxTs ? a.timestamp : maxTs),
    baselineActivities[0]?.timestamp ?? new Date().toISOString()
  );

  // Ensure an automation exists and is deployed right after the baseline window
  const existingAutosRes = listAutomations(db, { clusterId: cluster.id });
  if (!existingAutosRes.ok) {
    return err(repoErrorToAppError(existingAutosRes.error));
  }

  let automation = existingAutosRes.value[0];
  if (automation === undefined) {
    const createdAuto = createAutomation(db, {
      clusterId: cluster.id,
      name: `${cluster.label} Automation`,
      type: "simulated_workflow",
      config: { source: "generic", simulated: true },
      enabled: true
    });
    if (!createdAuto.ok) {
      return err(repoErrorToAppError(createdAuto.error));
    }
    automation = createdAuto.value;
  }

  let deployedAt = automation.deployedAt;
  if (deployedAt === null) {
    const defaultDeployMs = nextMondayAfter(latestBaselineTs);
    deployedAt = new Date(defaultDeployMs).toISOString();
    const deployRes = deployClusterAutomation(db, automation.id, deployedAt, roiConfig);
    if (!deployRes.ok) {
      return deployRes;
    }
  }

  // Compute baseline weekly task rate from pre-deployment activities
  const preActivities = baselineActivities.filter((a) => a.timestamp < deployedAt);
  const samplePool = preActivities.length > 0 ? preActivities : baselineActivities;
  const distinctPreWeeks = Math.max(
    1,
    new Set(samplePool.map((a) => toUtcWeekStart(a.timestamp))).size
  );
  const baselineTasksPerWeek = Math.max(1, Math.round(samplePool.length / distinctPreWeeks));
  const residualTasksPerWeek = Math.max(
    0,
    Math.min(baselineTasksPerWeek - 1, Math.round(baselineTasksPerWeek * residualRatio))
  );
  const automatedRunsPerWeek = Math.max(1, baselineTasksPerWeek - residualTasksPerWeek);

  const afterStartMondayMs = Date.parse(`${toUtcWeekStart(deployedAt)}T09:00:00.000Z`);
  const simulatedActivities: NewActivity[] = [];
  let simulatedWebhookRunsInserted = 0;

  for (let weekIdx = 0; weekIdx < weeks; weekIdx++) {
    const weekBaseMs = afterStartMondayMs + weekIdx * 7 * MS_PER_DAY;

    for (let k = 0; k < residualTasksPerWeek; k++) {
      const template = samplePool[(weekIdx + k) % samplePool.length];
      if (template === undefined) continue;
      const eventTs = new Date(
        weekBaseMs + (k % 5) * MS_PER_DAY + 2 * 60 * 60 * 1000
      ).toISOString();
      simulatedActivities.push({
        id: `act_sim_${cluster.id}_w${weekIdx + 1}_${k + 1}`,
        timestamp: eventTs,
        team: template.team,
        person: template.person,
        toolSource: template.toolSource,
        title: `[Illustrative] ${template.title}`,
        description: `Illustrative post-automation exception handling for ${template.title}`,
        minutesSpent: Math.max(5, Math.round(template.minutesSpent * 0.75)),
        minutesEstimated: true,
        clusterId: cluster.id
      });
    }

    const configuredBaseline =
      typeof automation.config["minutes_saved_per_run"] === "number" &&
      automation.config["minutes_saved_per_run"] > 0
        ? automation.config["minutes_saved_per_run"]
        : Math.max(
            5,
            Math.round(
              samplePool.reduce((sum, a) => sum + a.minutesSpent, 0) /
                Math.max(1, samplePool.length)
            )
          );

    for (let r = 0; r < automatedRunsPerWeek; r++) {
      const runTs = new Date(weekBaseMs + (r % 5) * MS_PER_DAY + 30 * 60 * 1000).toISOString();
      const insertedEvent = insertWebhookEvent(db, {
        source: "generic",
        payload: {
          simulated: true,
          illustrative: true,
          cluster_id: cluster.id,
          week: weekIdx + 1,
          run_index: r + 1
        },
        signatureValid: true,
        processedAt: runTs,
        result: {
          status: "processed",
          dispatchedCount: 1,
          dispatches: [
            {
              automationId: automation.id,
              type: automation.type,
              status: "executed",
              details: { simulated: true, illustrative: true }
            }
          ]
        }
      });
      if (insertedEvent.ok) {
        insertAutomationRun(db, {
          automationId: automation.id,
          webhookEventId: insertedEvent.value.id,
          leadId: null,
          status: "executed",
          minutesSaved: configuredBaseline,
          slackNotified: false,
          details: {
            simulated: true,
            illustrative: true,
            duration_ms: 120,
            success: true
          },
          ranAt: runTs
        });
        simulatedWebhookRunsInserted += 1;
      }
    }
  }

  let simulatedActivitiesInserted = 0;
  if (simulatedActivities.length > 0) {
    const insertedRes = insertActivities(db, simulatedActivities, { onConflict: "ignore" });
    if (!insertedRes.ok) {
      return err(repoErrorToAppError(insertedRes.error));
    }
    simulatedActivitiesInserted = insertedRes.value;
  }

  const roiReportRes = refreshAndBuildClusterRoiReport(db, cluster.id, roiConfig);
  if (!roiReportRes.ok) {
    return roiReportRes;
  }

  return ok({
    illustrative: true,
    dataSource: "illustrative",
    clusterId: cluster.id,
    automationId: automation.id,
    deployedAt,
    weeksSimulated: weeks,
    simulatedActivitiesInserted,
    simulatedWebhookRunsInserted,
    roiReport: roiReportRes.value
  });
}

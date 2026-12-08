import type { RoiConfig } from "../config.js";
import type { Db } from "../db/client.js";
import type {
  Automation,
  AutomationRun,
  Cluster,
  NewRoiSnapshot,
  RoiPeriod
} from "../db/models.js";
import { listActivitiesByCluster, type ActivityRow } from "../db/repositories/activities.repo.js";
import { listAutomationRunsByAutomationIds } from "../db/repositories/automation-runs.repo.js";
import {
  listAutomations,
  listDeployedAutomations,
  markAutomationDeployed
} from "../db/repositories/automations.repo.js";
import { getCluster, updateClusterStatus } from "../db/repositories/clusters.repo.js";
import { replaceClusterRoiSnapshots } from "../db/repositories/roi-snapshots.repo.js";
import { repoErrorToAppError, type AppError } from "../errors.js";
import { err, ok, type Result } from "../result.js";

export const DEFAULT_ROI_CONFIG: RoiConfig = {
  hourlyRate: 75,
  buildHours: 8
};

export type MetricDataSource = "measured" | "estimated";
export type RoiConfidenceLevel = "none" | "low" | "medium" | "high";

export interface ProvenanceNumber {
  readonly value: number | null;
  readonly data_source: MetricDataSource;
}

export interface RoiConfidence {
  readonly level: RoiConfidenceLevel;
  readonly reason: string;
  readonly measured_runs: number;
  readonly after_weeks_with_activity: number;
  readonly has_enough_after_data: boolean;
  readonly comparison_status: "ready" | "not_enough_data";
  readonly comparison_label: string;
}

export interface WeeklyRoiBucket {
  readonly weekStart: string;
  readonly period: RoiPeriod;
  readonly taskCount: number;
  readonly totalMinutes: number;
  readonly hours: number;
  readonly automatedRuns: number;
}

export interface ClusterRoiMetrics {
  readonly beforeWeeks: number;
  readonly afterWeeks: number;
  readonly afterWeeksWithActivity: number;
  readonly beforeWeeklyHours: number;
  readonly afterWeeklyHours: number;
  readonly weeklyHoursSaved: number;
  readonly hoursSaved: number;
  readonly reductionPct: number;
  readonly annualizedHoursSaved: number;
  readonly annualizedSavings: number;
  readonly realizedValueSaved: number;
  readonly buildCost: number;
  readonly roi: number;
  readonly automatedRuns: number;
  readonly runsPerWeek: number;
  readonly baselineMinutesPerRun: number;
  readonly executedRuns: number;
  readonly failedRuns: number;
  readonly successRate: number;
  readonly avgProcessingTimeMs: number | null;
  readonly hasEnoughAfterData: boolean;
  readonly comparisonStatus: "ready" | "not_enough_data";
  readonly comparisonLabel: string;
  readonly dataSources: Readonly<Record<string, MetricDataSource>>;
  readonly numbers: Readonly<Record<string, ProvenanceNumber>>;
}

export interface ClusterRoiReport {
  readonly cluster: Cluster;
  readonly deployedAt: string | null;
  readonly automation: Automation | null;
  readonly confidence: RoiConfidence;
  readonly metrics: ClusterRoiMetrics;
  readonly timeSeries: readonly WeeklyRoiBucket[];
}

export interface PortfolioRoiSummary {
  readonly totalClustersAutomated: number;
  readonly totalHoursSaved: number;
  readonly totalWeeklyHoursSaved: number;
  readonly avgReductionPct: number;
  readonly totalAnnualizedSavings: number;
  readonly totalRealizedValueSaved: number;
  readonly totalBuildCost: number;
  readonly portfolioRoi: number;
  readonly totalAutomatedRuns: number;
  readonly runsPerWeek: number;
  readonly successRate: number;
  readonly avgProcessingTimeMs: number | null;
  readonly confidence: RoiConfidence;
  readonly dataSources: Readonly<Record<string, MetricDataSource>>;
  readonly numbers: Readonly<Record<string, ProvenanceNumber>>;
  readonly config: RoiConfig;
  readonly clusters: readonly ClusterRoiReport[];
}

const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

function roundTo4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function toUtcWeekStart(isoTimestamp: string): string {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) {
    return "1970-01-05";
  }
  const mondayOffset = (date.getUTCDay() + 6) % 7;
  const monday = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - mondayOffset)
  );
  return monday.toISOString().slice(0, 10);
}

function isDryRun(run: AutomationRun): boolean {
  return run.details["dry_run"] === true;
}

function readDurationMs(run: AutomationRun): number | null {
  const raw = run.details["duration_ms"];
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

export function buildWeeklyRoiBuckets(params: {
  readonly activities: readonly ActivityRow[];
  readonly automationRuns: readonly AutomationRun[];
  readonly deployedAt: string | null;
}): WeeklyRoiBucket[] {
  interface MutableBucket {
    readonly weekStart: string;
    readonly period: RoiPeriod;
    taskCount: number;
    totalMinutes: number;
    automatedRuns: number;
  }

  const buckets = new Map<string, MutableBucket>();
  const getOrCreate = (period: RoiPeriod, weekStart: string): MutableBucket => {
    const key = `${period}:${weekStart}`;
    const existing = buckets.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created: MutableBucket = {
      weekStart,
      period,
      taskCount: 0,
      totalMinutes: 0,
      automatedRuns: 0
    };
    buckets.set(key, created);
    return created;
  };

  for (const activity of params.activities) {
    const period: RoiPeriod =
      params.deployedAt !== null && activity.timestamp >= params.deployedAt ? "after" : "before";
    const weekStart = toUtcWeekStart(activity.timestamp);
    const bucket = getOrCreate(period, weekStart);
    bucket.taskCount += 1;
    bucket.totalMinutes += activity.minutesSpent;
  }

  for (const run of params.automationRuns) {
    if (run.status !== "executed" || isDryRun(run)) {
      continue;
    }
    if (params.deployedAt !== null && run.ranAt < params.deployedAt) {
      continue;
    }
    const weekStart = toUtcWeekStart(run.ranAt);
    const bucket = getOrCreate("after", weekStart);
    bucket.automatedRuns += 1;
  }

  const sorted = Array.from(buckets.values()).sort((a, b) => {
    if (a.weekStart !== b.weekStart) {
      return a.weekStart < b.weekStart ? -1 : 1;
    }
    if (a.period !== b.period) {
      return a.period === "before" ? -1 : 1;
    }
    return 0;
  });

  return sorted.map((b) => ({
    weekStart: b.weekStart,
    period: b.period,
    taskCount: b.taskCount,
    totalMinutes: b.totalMinutes,
    hours: roundTo2(b.totalMinutes / 60),
    automatedRuns: b.automatedRuns
  }));
}

function resolveClusterBaselineMinutes(
  automation: Automation | null,
  cluster: Cluster,
  executedRuns: readonly AutomationRun[]
): number {
  const configured = automation?.config["minutes_saved_per_run"];
  if (typeof configured === "number" && Number.isFinite(configured) && configured > 0) {
    return roundTo2(configured);
  }
  const positiveSaved = executedRuns.map((r) => r.minutesSaved).filter((m) => m > 0);
  if (positiveSaved.length > 0) {
    const sum = positiveSaved.reduce((acc, val) => acc + val, 0);
    return roundTo2(sum / positiveSaved.length);
  }
  if (cluster.taskCount > 0 && cluster.totalMinutes > 0) {
    return roundTo2(cluster.totalMinutes / cluster.taskCount);
  }
  return 0;
}

function computeRunObservationWeeks(
  executedRuns: readonly AutomationRun[],
  deployedAt: string | null
): number {
  if (executedRuns.length === 0) {
    return 0;
  }

  const distinctWeeks = new Set(executedRuns.map((r) => toUtcWeekStart(r.ranAt))).size;
  const runTimestamps = executedRuns
    .map((r) => Date.parse(r.ranAt))
    .filter((ms) => Number.isFinite(ms));

  if (runTimestamps.length === 0) {
    return Math.max(1, distinctWeeks);
  }

  const firstRunMs = Math.min(...runTimestamps);
  const lastRunMs = Math.max(...runTimestamps);
  const deployedMs = deployedAt !== null ? Date.parse(deployedAt) : Number.NaN;
  const spanStartMs =
    Number.isFinite(deployedMs) && deployedMs <= firstRunMs ? deployedMs : firstRunMs;
  const spanWeeks = Math.max(1, Math.ceil((lastRunMs - spanStartMs) / MS_PER_WEEK));

  return Math.max(1, distinctWeeks, spanWeeks);
}

function computeConfidence(params: {
  readonly executedRuns: number;
  readonly observationWeeks: number;
  readonly hasEnoughAfterData: boolean;
  readonly afterWeeksWithActivity: number;
}): RoiConfidence {
  const { executedRuns, observationWeeks, hasEnoughAfterData, afterWeeksWithActivity } = params;
  const comparisonStatus: "ready" | "not_enough_data" = hasEnoughAfterData
    ? "ready"
    : "not_enough_data";
  const comparisonLabel = hasEnoughAfterData
    ? "Before/after comparison active"
    : "Not enough data yet";

  if (executedRuns === 0 && !hasEnoughAfterData) {
    return {
      level: "none",
      reason: "No executed automation runs or post-deployment activity recorded yet.",
      measured_runs: 0,
      after_weeks_with_activity: afterWeeksWithActivity,
      has_enough_after_data: false,
      comparison_status: "not_enough_data",
      comparison_label: "Not enough data yet"
    };
  }

  if (executedRuns >= 20 && observationWeeks >= 4 && hasEnoughAfterData) {
    return {
      level: "high",
      reason: `Based on ${executedRuns} executed runs across ${observationWeeks} weeks and before/after manual activity data.`,
      measured_runs: executedRuns,
      after_weeks_with_activity: afterWeeksWithActivity,
      has_enough_after_data: true,
      comparison_status: "ready",
      comparison_label: comparisonLabel
    };
  }

  if (executedRuns >= 5 && (observationWeeks >= 2 || hasEnoughAfterData)) {
    return {
      level: "medium",
      reason: hasEnoughAfterData
        ? `Based on ${executedRuns} executed runs across ${observationWeeks} weeks with post-deployment activity comparison.`
        : `Not enough after-deployment manual activity data yet; reporting realized savings from ${executedRuns} executed runs only.`,
      measured_runs: executedRuns,
      after_weeks_with_activity: afterWeeksWithActivity,
      has_enough_after_data: hasEnoughAfterData,
      comparison_status: comparisonStatus,
      comparison_label: comparisonLabel
    };
  }

  return {
    level: "low",
    reason: hasEnoughAfterData
      ? `Early sample (${executedRuns} executed runs across ${observationWeeks} weeks); confidence rises after 5+ runs and 2+ weeks.`
      : `Not enough data yet for before/after manual activity comparison; showing realized savings from ${executedRuns} executed run(s) only.`,
    measured_runs: executedRuns,
    after_weeks_with_activity: afterWeeksWithActivity,
    has_enough_after_data: hasEnoughAfterData,
    comparison_status: comparisonStatus,
    comparison_label: comparisonLabel
  };
}

function buildClusterNumbersMap(
  metrics: Omit<ClusterRoiMetrics, "dataSources" | "numbers">,
  beforeSource: MetricDataSource,
  afterSource: MetricDataSource
): {
  readonly dataSources: Readonly<Record<string, MetricDataSource>>;
  readonly numbers: Readonly<Record<string, ProvenanceNumber>>;
} {
  const entries: ReadonlyArray<readonly [string, number | null, MetricDataSource]> = [
    ["before_weeks", metrics.beforeWeeks, "measured"],
    ["after_weeks", metrics.afterWeeks, "measured"],
    ["after_weeks_with_activity", metrics.afterWeeksWithActivity, "measured"],
    ["before_weekly_hours", metrics.beforeWeeklyHours, beforeSource],
    ["after_weekly_hours", metrics.afterWeeklyHours, afterSource],
    ["weekly_hours_saved", metrics.weeklyHoursSaved, "estimated"],
    ["hours_saved", metrics.hoursSaved, "estimated"],
    ["reduction_pct", metrics.reductionPct, metrics.hasEnoughAfterData ? afterSource : "estimated"],
    ["annualized_hours_saved", metrics.annualizedHoursSaved, "estimated"],
    ["annualized_savings", metrics.annualizedSavings, "estimated"],
    ["realized_value_saved", metrics.realizedValueSaved, "estimated"],
    ["build_cost", metrics.buildCost, "estimated"],
    ["roi", metrics.roi, "estimated"],
    ["automated_runs", metrics.automatedRuns, "measured"],
    ["runs_per_week", metrics.runsPerWeek, "measured"],
    ["baseline_minutes_per_run", metrics.baselineMinutesPerRun, "estimated"],
    ["executed_runs", metrics.executedRuns, "measured"],
    ["failed_runs", metrics.failedRuns, "measured"],
    ["success_rate", metrics.successRate, "measured"],
    ["avg_processing_time_ms", metrics.avgProcessingTimeMs, "measured"]
  ];

  const dataSources: Record<string, MetricDataSource> = {};
  const numbers: Record<string, ProvenanceNumber> = {};
  for (const [key, value, source] of entries) {
    dataSources[key] = source;
    numbers[key] = { value, data_source: source };
  }
  return { dataSources, numbers };
}

export function computeClusterRoiMetrics(
  buckets: readonly WeeklyRoiBucket[],
  config: RoiConfig = DEFAULT_ROI_CONFIG,
  options: {
    readonly automationRuns?: readonly AutomationRun[];
    readonly deployedAt?: string | null;
    readonly baselineMinutesPerRun?: number;
    readonly beforeActivitiesEstimated?: boolean;
    readonly afterActivitiesEstimated?: boolean;
  } = {}
): ClusterRoiMetrics {
  const beforeBuckets = buckets.filter((b) => b.period === "before");
  const afterActivityBuckets = buckets.filter((b) => b.period === "after" && b.taskCount > 0);
  const afterBuckets = buckets.filter((b) => b.period === "after");

  const beforeWeeks = beforeBuckets.length;
  const afterWeeksWithActivity = afterActivityBuckets.length;
  const afterWeeks = afterBuckets.length;

  const beforeTotalMinutes = beforeBuckets.reduce((sum, b) => sum + b.totalMinutes, 0);
  const afterTotalMinutes = afterActivityBuckets.reduce((sum, b) => sum + b.totalMinutes, 0);

  const beforeWeeklyHours = beforeWeeks > 0 ? roundTo2(beforeTotalMinutes / 60 / beforeWeeks) : 0;
  const afterWeeklyHours =
    afterWeeksWithActivity > 0 ? roundTo2(afterTotalMinutes / 60 / afterWeeksWithActivity) : 0;

  const rawRuns = options.automationRuns ?? [];
  const liveRuns = rawRuns.filter((r) => !isDryRun(r));
  const executedRunsList = liveRuns.filter((r) => r.status === "executed");
  const failedRunsList = liveRuns.filter((r) => r.status === "failed");

  const executedRuns = executedRunsList.length;
  const failedRuns = failedRunsList.length;
  const totalAttempted = executedRuns + failedRuns;
  const successRate = totalAttempted > 0 ? roundTo4(executedRuns / totalAttempted) : 0;

  const durations = liveRuns
    .filter((r) => r.status === "executed" || r.status === "failed")
    .map(readDurationMs)
    .filter((ms): ms is number => ms !== null);
  const avgProcessingTimeMs =
    durations.length > 0
      ? Math.round(durations.reduce((sum, ms) => sum + ms, 0) / durations.length)
      : null;

  const runObservationWeeks = computeRunObservationWeeks(
    executedRunsList,
    options.deployedAt ?? null
  );
  const runsPerWeek = runObservationWeeks > 0 ? roundTo2(executedRuns / runObservationWeeks) : 0;

  const baselineMinutesPerRun = roundTo2(options.baselineMinutesPerRun ?? 0);
  const rawHoursSaved = (executedRuns * baselineMinutesPerRun) / 60;
  const rawWeeklyHoursSaved = (runsPerWeek * baselineMinutesPerRun) / 60;

  const hasEnoughAfterData = beforeWeeks > 0 && afterWeeksWithActivity > 0;
  const rawReductionPct =
    hasEnoughAfterData && beforeTotalMinutes > 0
      ? Math.max(
          0,
          Math.min(
            100,
            ((beforeTotalMinutes / beforeWeeks - afterTotalMinutes / afterWeeksWithActivity) /
              (beforeTotalMinutes / beforeWeeks)) *
              100
          )
        )
      : 0;

  const buildCost = roundTo2(config.buildHours * config.hourlyRate);
  const rawAnnualizedHoursSaved = rawWeeklyHoursSaved * 52;
  const rawAnnualizedSavings = rawAnnualizedHoursSaved * config.hourlyRate;
  const rawRealizedValueSaved = rawHoursSaved * config.hourlyRate;
  const rawRoi = buildCost > 0 ? rawAnnualizedSavings / buildCost : 0;

  const coreMetrics: Omit<ClusterRoiMetrics, "dataSources" | "numbers"> = {
    beforeWeeks,
    afterWeeks,
    afterWeeksWithActivity,
    beforeWeeklyHours,
    afterWeeklyHours,
    weeklyHoursSaved: roundTo2(rawWeeklyHoursSaved),
    hoursSaved: roundTo2(rawHoursSaved),
    reductionPct: roundTo2(rawReductionPct),
    annualizedHoursSaved: roundTo2(rawAnnualizedHoursSaved),
    annualizedSavings: roundTo2(rawAnnualizedSavings),
    realizedValueSaved: roundTo2(rawRealizedValueSaved),
    buildCost,
    roi: roundTo2(rawRoi),
    automatedRuns: executedRuns,
    runsPerWeek,
    baselineMinutesPerRun,
    executedRuns,
    failedRuns,
    successRate,
    avgProcessingTimeMs,
    hasEnoughAfterData,
    comparisonStatus: hasEnoughAfterData ? "ready" : "not_enough_data",
    comparisonLabel: hasEnoughAfterData ? "Before/after comparison active" : "Not enough data yet"
  };

  const beforeSource: MetricDataSource = options.beforeActivitiesEstimated
    ? "estimated"
    : "measured";
  const afterSource: MetricDataSource = options.afterActivitiesEstimated ? "estimated" : "measured";
  const provenance = buildClusterNumbersMap(coreMetrics, beforeSource, afterSource);

  return {
    ...coreMetrics,
    dataSources: provenance.dataSources,
    numbers: provenance.numbers
  };
}

function selectPrimaryDeployment(clusterAutomations: readonly Automation[]): Automation | null {
  const deployed = clusterAutomations
    .filter((a) => a.deployedAt !== null)
    .sort((a, b) => {
      const aAt = a.deployedAt ?? "";
      const bAt = b.deployedAt ?? "";
      if (aAt !== bAt) return aAt < bAt ? -1 : 1;
      return a.id - b.id;
    });
  return deployed[0] ?? clusterAutomations[0] ?? null;
}

export function refreshAndBuildClusterRoiReport(
  db: Db,
  clusterId: number,
  config: RoiConfig = DEFAULT_ROI_CONFIG
): Result<ClusterRoiReport, AppError> {
  const clusterRes = getCluster(db, clusterId);
  if (!clusterRes.ok) {
    return err(repoErrorToAppError(clusterRes.error));
  }

  const activitiesRes = listActivitiesByCluster(db, clusterId);
  if (!activitiesRes.ok) {
    return err(repoErrorToAppError(activitiesRes.error));
  }

  const automationsRes = listAutomations(db, { clusterId });
  if (!automationsRes.ok) {
    return err(repoErrorToAppError(automationsRes.error));
  }

  const primaryAutomation = selectPrimaryDeployment(automationsRes.value);
  const deployedAt = primaryAutomation?.deployedAt ?? null;
  const automationIds = automationsRes.value.map((a) => a.id);

  const runsRes = listAutomationRunsByAutomationIds(db, automationIds);
  if (!runsRes.ok) {
    return err(repoErrorToAppError(runsRes.error));
  }

  const buckets = buildWeeklyRoiBuckets({
    activities: activitiesRes.value,
    automationRuns: runsRes.value,
    deployedAt
  });

  const snapshotRows: NewRoiSnapshot[] = buckets.map((b) => ({
    clusterId,
    period: b.period,
    weekStart: b.weekStart,
    taskCount: b.taskCount,
    totalMinutes: b.totalMinutes
  }));

  const savedSnapshots = replaceClusterRoiSnapshots(db, clusterId, snapshotRows);
  if (!savedSnapshots.ok) {
    return err(repoErrorToAppError(savedSnapshots.error));
  }

  const executedRuns = runsRes.value.filter((r) => r.status === "executed" && !isDryRun(r));
  const baselineMinutesPerRun = resolveClusterBaselineMinutes(
    primaryAutomation,
    clusterRes.value,
    executedRuns
  );

  const beforeActs = activitiesRes.value.filter(
    (a) => deployedAt === null || a.timestamp < deployedAt
  );
  const afterActs =
    deployedAt !== null ? activitiesRes.value.filter((a) => a.timestamp >= deployedAt) : [];

  const metrics = computeClusterRoiMetrics(buckets, config, {
    automationRuns: runsRes.value,
    deployedAt,
    baselineMinutesPerRun,
    beforeActivitiesEstimated: beforeActs.some((a) => a.minutesEstimated),
    afterActivitiesEstimated: afterActs.some((a) => a.minutesEstimated)
  });

  const observationWeeks = computeRunObservationWeeks(executedRuns, deployedAt);
  const confidence = computeConfidence({
    executedRuns: metrics.executedRuns,
    observationWeeks,
    hasEnoughAfterData: metrics.hasEnoughAfterData,
    afterWeeksWithActivity: metrics.afterWeeksWithActivity
  });

  return ok({
    cluster: clusterRes.value,
    deployedAt,
    automation: primaryAutomation,
    confidence,
    metrics,
    timeSeries: buckets
  });
}

export function deployClusterAutomation(
  db: Db,
  automationId: number,
  deployedAt: string = new Date().toISOString(),
  config: RoiConfig = DEFAULT_ROI_CONFIG
): Result<ClusterRoiReport, AppError> {
  const deployedRes = markAutomationDeployed(db, automationId, deployedAt);
  if (!deployedRes.ok) {
    return err(repoErrorToAppError(deployedRes.error));
  }

  const statusRes = updateClusterStatus(db, deployedRes.value.clusterId, "automated");
  if (!statusRes.ok) {
    return err(repoErrorToAppError(statusRes.error));
  }

  return refreshAndBuildClusterRoiReport(db, deployedRes.value.clusterId, config);
}

export function getPortfolioRoiSummary(
  db: Db,
  config: RoiConfig = DEFAULT_ROI_CONFIG
): Result<PortfolioRoiSummary, AppError> {
  const deployedRes = listDeployedAutomations(db);
  if (!deployedRes.ok) {
    return err(repoErrorToAppError(deployedRes.error));
  }

  const uniqueClusterIds = Array.from(new Set(deployedRes.value.map((a) => a.clusterId)));
  const reports: ClusterRoiReport[] = [];

  for (const clusterId of uniqueClusterIds) {
    const reportRes = refreshAndBuildClusterRoiReport(db, clusterId, config);
    if (!reportRes.ok) {
      return reportRes;
    }
    reports.push(reportRes.value);
  }

  reports.sort((a, b) => b.metrics.annualizedSavings - a.metrics.annualizedSavings);

  const totalClustersAutomated = reports.length;
  const totalHoursSaved = roundTo2(reports.reduce((s, r) => s + r.metrics.hoursSaved, 0));
  const totalWeeklyHoursSaved = roundTo2(
    reports.reduce((s, r) => s + r.metrics.weeklyHoursSaved, 0)
  );
  const totalAnnualizedSavings = roundTo2(
    reports.reduce((s, r) => s + r.metrics.annualizedSavings, 0)
  );
  const totalRealizedValueSaved = roundTo2(
    reports.reduce((s, r) => s + r.metrics.realizedValueSaved, 0)
  );
  const totalBuildCost = roundTo2(reports.reduce((s, r) => s + r.metrics.buildCost, 0));
  const totalAutomatedRuns = reports.reduce((s, r) => s + r.metrics.automatedRuns, 0);
  const totalFailedRuns = reports.reduce((s, r) => s + r.metrics.failedRuns, 0);
  const runsPerWeek = roundTo2(reports.reduce((s, r) => s + r.metrics.runsPerWeek, 0));

  const totalAttempted = totalAutomatedRuns + totalFailedRuns;
  const successRate = totalAttempted > 0 ? roundTo4(totalAutomatedRuns / totalAttempted) : 0;

  const processingSamples = reports
    .map((r) => ({
      avg: r.metrics.avgProcessingTimeMs,
      weight: Math.max(1, r.metrics.executedRuns + r.metrics.failedRuns)
    }))
    .filter((entry): entry is { avg: number; weight: number } => entry.avg !== null);

  const avgProcessingTimeMs =
    processingSamples.length > 0
      ? Math.round(
          processingSamples.reduce((sum, entry) => sum + entry.avg * entry.weight, 0) /
            processingSamples.reduce((sum, entry) => sum + entry.weight, 0)
        )
      : null;

  const comparedReports = reports.filter((r) => r.metrics.hasEnoughAfterData);
  const avgReductionPct =
    comparedReports.length > 0
      ? roundTo2(
          comparedReports.reduce((s, r) => s + r.metrics.reductionPct, 0) / comparedReports.length
        )
      : 0;

  const portfolioRoi = totalBuildCost > 0 ? roundTo2(totalAnnualizedSavings / totalBuildCost) : 0;

  const maxAfterWeeksWithActivity = reports.reduce(
    (max, r) => Math.max(max, r.metrics.afterWeeksWithActivity),
    0
  );
  const maxObservationWeeks = reports.reduce((max, r) => Math.max(max, r.metrics.afterWeeks), 0);
  const confidence = computeConfidence({
    executedRuns: totalAutomatedRuns,
    observationWeeks: maxObservationWeeks,
    hasEnoughAfterData: comparedReports.length > 0,
    afterWeeksWithActivity: maxAfterWeeksWithActivity
  });

  const portfolioEntries: ReadonlyArray<readonly [string, number | null, MetricDataSource]> = [
    ["total_clusters_automated", totalClustersAutomated, "measured"],
    ["total_hours_saved", totalHoursSaved, "estimated"],
    ["total_weekly_hours_saved", totalWeeklyHoursSaved, "estimated"],
    ["avg_reduction_pct", avgReductionPct, comparedReports.length > 0 ? "measured" : "estimated"],
    ["total_annualized_savings", totalAnnualizedSavings, "estimated"],
    ["total_realized_value_saved", totalRealizedValueSaved, "estimated"],
    ["total_build_cost", totalBuildCost, "estimated"],
    ["portfolio_roi", portfolioRoi, "estimated"],
    ["total_automated_runs", totalAutomatedRuns, "measured"],
    ["runs_per_week", runsPerWeek, "measured"],
    ["success_rate", successRate, "measured"],
    ["avg_processing_time_ms", avgProcessingTimeMs, "measured"],
    ["hourly_rate", config.hourlyRate, "estimated"],
    ["build_hours", config.buildHours, "estimated"]
  ];

  const dataSources: Record<string, MetricDataSource> = {};
  const numbers: Record<string, ProvenanceNumber> = {};
  for (const [key, value, source] of portfolioEntries) {
    dataSources[key] = source;
    numbers[key] = { value, data_source: source };
  }

  return ok({
    totalClustersAutomated,
    totalHoursSaved,
    totalWeeklyHoursSaved,
    avgReductionPct,
    totalAnnualizedSavings,
    totalRealizedValueSaved,
    totalBuildCost,
    portfolioRoi,
    totalAutomatedRuns,
    runsPerWeek,
    successRate,
    avgProcessingTimeMs,
    confidence,
    dataSources,
    numbers,
    config,
    clusters: reports
  });
}

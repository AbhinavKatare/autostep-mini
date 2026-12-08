import { and, asc, inArray } from "drizzle-orm";
import type { DbExecutor } from "../db/client.js";
import {
  buildActivityScopeConditions,
  type AnalysisScopeFilter,
  type GitHubActivityKind
} from "../db/repositories/activities.repo.js";
import type { RepoError } from "../db/repositories/errors.js";
import { tryDb } from "../db/repositories/errors.js";
import { activities, clusters } from "../db/schema.js";
import { ok, type Result } from "../result.js";
import { computeObservationWeeksFromTimestamps } from "./opportunity-scoring.js";

export const LOW_CONFIDENCE_ACTIVITY_THRESHOLD = 40;

export interface DataQualityClusterItem {
  readonly id: number;
  readonly label: string;
  readonly status: string;
  readonly item_count: number;
  readonly total_minutes: number;
  readonly estimated_count: number;
  readonly estimated_share: number;
}

export interface DataQualityBucket {
  readonly count: number;
  readonly total_minutes: number;
  readonly estimated_count: number;
}

export interface DataQualitySummary {
  readonly total_activities: number;
  readonly low_confidence_threshold: number;
  readonly low_confidence: boolean;
  readonly warning: string | null;
  readonly date_range: {
    readonly earliest: string | null;
    readonly latest: string | null;
    readonly span_days: number;
    readonly observation_weeks: number;
  };
  readonly estimated_minutes: {
    readonly estimated_count: number;
    readonly measured_count: number;
    readonly estimated_activity_share: number;
    readonly total_minutes: number;
    readonly estimated_minutes_total: number;
    readonly estimated_minutes_share: number;
  };
  readonly clustering: {
    readonly clustered_count: number;
    readonly unclustered_count: number;
    readonly cluster_count: number;
    readonly avg_items_per_cluster: number | null;
    readonly median_items_per_cluster: number | null;
    readonly min_items_per_cluster: number | null;
    readonly max_items_per_cluster: number | null;
    readonly clusters: readonly DataQualityClusterItem[];
  };
  readonly by_source: ReadonlyArray<DataQualityBucket & { readonly tool_source: string }>;
  readonly by_team: ReadonlyArray<DataQualityBucket & { readonly team: string }>;
  readonly by_github_kind: Readonly<Record<GitHubActivityKind, number>>;
  readonly sample_data: {
    readonly sample_activities: number;
    readonly illustrative_activities: number;
    readonly present: boolean;
  };
}

function roundRatio(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 0;
  }
  return Math.round((numerator / denominator) * 10000) / 10000;
}

function computeMedian(sortedAsc: readonly number[]): number | null {
  if (sortedAsc.length === 0) {
    return null;
  }
  const mid = Math.floor(sortedAsc.length / 2);
  if (sortedAsc.length % 2 === 1) {
    return sortedAsc[mid] ?? null;
  }
  const left = sortedAsc[mid - 1];
  const right = sortedAsc[mid];
  if (left === undefined || right === undefined) {
    return null;
  }
  return Math.round(((left + right) / 2) * 100) / 100;
}

function classifyGitHubKind(id: string): GitHubActivityKind | null {
  if (id.startsWith("gh_issue_")) return "issue";
  if (id.startsWith("gh_pr_")) return "pr";
  if (id.startsWith("gh_review_")) return "review_comment";
  if (id.startsWith("gh_commit_")) return "commit";
  return null;
}

export function buildLowConfidenceWarning(totalActivities: number): string | null {
  if (totalActivities >= LOW_CONFIDENCE_ACTIVITY_THRESHOLD) {
    return null;
  }
  if (totalActivities === 0) {
    return "No matching activities found. Import logs or sync repositories before running analysis.";
  }
  return `Low-confidence sample: only ${totalActivities} activities available (fewer than ${LOW_CONFIDENCE_ACTIVITY_THRESHOLD}). Results and rankings may be noisy; adjust min_cluster_size or combine more repositories and sources.`;
}

export function computeDataQualitySummary(
  db: DbExecutor,
  scope?: AnalysisScopeFilter
): Result<DataQualitySummary, RepoError> {
  const scopeConditions = buildActivityScopeConditions(scope);
  const rowsRes = tryDb(() =>
    db
      .select({
        id: activities.id,
        timestamp: activities.timestamp,
        team: activities.team,
        toolSource: activities.toolSource,
        minutesSpent: activities.minutesSpent,
        minutesEstimated: activities.minutesEstimated,
        clusterId: activities.clusterId
      })
      .from(activities)
      .where(scopeConditions.length > 0 ? and(...scopeConditions) : undefined)
      .orderBy(asc(activities.timestamp), asc(activities.id))
      .all()
  );

  if (!rowsRes.ok) {
    return rowsRes;
  }

  const rows = rowsRes.value;
  const totalActivities = rows.length;

  let minMs = Infinity;
  let maxMs = -Infinity;
  let earliestIso: string | null = null;
  let latestIso: string | null = null;

  let estimatedCount = 0;
  let totalMinutes = 0;
  let estimatedMinutesTotal = 0;
  let clusteredCount = 0;
  let sampleActivities = 0;
  let illustrativeActivities = 0;

  const sourceBuckets = new Map<
    string,
    { count: number; totalMinutes: number; estimatedCount: number }
  >();
  const teamBuckets = new Map<
    string,
    { count: number; totalMinutes: number; estimatedCount: number }
  >();
  const clusterBuckets = new Map<
    number,
    { count: number; totalMinutes: number; estimatedCount: number }
  >();
  const githubKindCounts: Record<GitHubActivityKind, number> = {
    issue: 0,
    pr: 0,
    review_comment: 0,
    commit: 0
  };

  for (const row of rows) {
    const parsedMs = Date.parse(row.timestamp);
    if (!Number.isNaN(parsedMs)) {
      if (parsedMs < minMs) {
        minMs = parsedMs;
        earliestIso = new Date(parsedMs).toISOString();
      }
      if (parsedMs > maxMs) {
        maxMs = parsedMs;
        latestIso = new Date(parsedMs).toISOString();
      }
    }

    // Bundled demo seed rows keep their act_0001-style ids; the dev simulator uses act_sim_.
    if (row.id.startsWith("act_sim_")) {
      illustrativeActivities += 1;
    } else if (/^act_\d{4}$/.test(row.id)) {
      sampleActivities += 1;
    }

    totalMinutes += row.minutesSpent;
    if (row.minutesEstimated) {
      estimatedCount += 1;
      estimatedMinutesTotal += row.minutesSpent;
    }

    if (row.clusterId !== null) {
      clusteredCount += 1;
      const existingCluster = clusterBuckets.get(row.clusterId) ?? {
        count: 0,
        totalMinutes: 0,
        estimatedCount: 0
      };
      existingCluster.count += 1;
      existingCluster.totalMinutes += row.minutesSpent;
      if (row.minutesEstimated) {
        existingCluster.estimatedCount += 1;
      }
      clusterBuckets.set(row.clusterId, existingCluster);
    }

    const src = sourceBuckets.get(row.toolSource) ?? {
      count: 0,
      totalMinutes: 0,
      estimatedCount: 0
    };
    src.count += 1;
    src.totalMinutes += row.minutesSpent;
    if (row.minutesEstimated) src.estimatedCount += 1;
    sourceBuckets.set(row.toolSource, src);

    const tm = teamBuckets.get(row.team) ?? {
      count: 0,
      totalMinutes: 0,
      estimatedCount: 0
    };
    tm.count += 1;
    tm.totalMinutes += row.minutesSpent;
    if (row.minutesEstimated) tm.estimatedCount += 1;
    teamBuckets.set(row.team, tm);

    if (row.toolSource === "GitHub") {
      const kind = classifyGitHubKind(row.id);
      if (kind !== null) {
        githubKindCounts[kind] += 1;
      }
    }
  }

  const clusterIds = Array.from(clusterBuckets.keys());
  const clusterMetaById = new Map<number, { label: string; status: string }>();
  if (clusterIds.length > 0) {
    const clusterRowsRes = tryDb(() =>
      db
        .select({
          id: clusters.id,
          label: clusters.label,
          status: clusters.status
        })
        .from(clusters)
        .where(inArray(clusters.id, clusterIds))
        .all()
    );
    if (!clusterRowsRes.ok) {
      return clusterRowsRes;
    }
    for (const c of clusterRowsRes.value) {
      clusterMetaById.set(c.id, { label: c.label, status: c.status });
    }
  }

  const clusterBreakdown: DataQualityClusterItem[] = Array.from(clusterBuckets.entries())
    .map(([id, stats]) => {
      const meta = clusterMetaById.get(id);
      return {
        id,
        label: meta?.label ?? `Cluster #${id}`,
        status: meta?.status ?? "candidate",
        item_count: stats.count,
        total_minutes: stats.totalMinutes,
        estimated_count: stats.estimatedCount,
        estimated_share: roundRatio(stats.estimatedCount, stats.count)
      };
    })
    .sort((a, b) => b.item_count - a.item_count || a.id - b.id);

  const clusterSizesAsc = clusterBreakdown.map((c) => c.item_count).sort((a, b) => a - b);
  const clusterCount = clusterBreakdown.length;
  const avgItemsPerCluster =
    clusterCount > 0 ? Math.round((clusteredCount / clusterCount) * 100) / 100 : null;
  const medianItemsPerCluster = computeMedian(clusterSizesAsc);
  const minItemsPerCluster = clusterSizesAsc[0] ?? null;
  const maxItemsPerCluster =
    clusterSizesAsc.length > 0 ? (clusterSizesAsc[clusterSizesAsc.length - 1] ?? null) : null;

  const spanDays =
    Number.isFinite(minMs) && Number.isFinite(maxMs) && maxMs >= minMs
      ? Math.round(((maxMs - minMs) / 86_400_000) * 10) / 10
      : 0;
  const observationWeeks =
    totalActivities > 0 ? computeObservationWeeksFromTimestamps(rows.map((r) => r.timestamp)) : 0;

  return ok({
    total_activities: totalActivities,
    low_confidence_threshold: LOW_CONFIDENCE_ACTIVITY_THRESHOLD,
    low_confidence: totalActivities < LOW_CONFIDENCE_ACTIVITY_THRESHOLD,
    warning: buildLowConfidenceWarning(totalActivities),
    date_range: {
      earliest: earliestIso,
      latest: latestIso,
      span_days: spanDays,
      observation_weeks: observationWeeks
    },
    estimated_minutes: {
      estimated_count: estimatedCount,
      measured_count: totalActivities - estimatedCount,
      estimated_activity_share: roundRatio(estimatedCount, totalActivities),
      total_minutes: totalMinutes,
      estimated_minutes_total: estimatedMinutesTotal,
      estimated_minutes_share: roundRatio(estimatedMinutesTotal, totalMinutes)
    },
    clustering: {
      clustered_count: clusteredCount,
      unclustered_count: totalActivities - clusteredCount,
      cluster_count: clusterCount,
      avg_items_per_cluster: avgItemsPerCluster,
      median_items_per_cluster: medianItemsPerCluster,
      min_items_per_cluster: minItemsPerCluster,
      max_items_per_cluster: maxItemsPerCluster,
      clusters: clusterBreakdown
    },
    by_source: Array.from(sourceBuckets.entries())
      .map(([tool_source, stats]) => ({
        tool_source,
        count: stats.count,
        total_minutes: stats.totalMinutes,
        estimated_count: stats.estimatedCount
      }))
      .sort((a, b) => b.count - a.count || a.tool_source.localeCompare(b.tool_source)),
    by_team: Array.from(teamBuckets.entries())
      .map(([team, stats]) => ({
        team,
        count: stats.count,
        total_minutes: stats.totalMinutes,
        estimated_count: stats.estimatedCount
      }))
      .sort((a, b) => b.count - a.count || a.team.localeCompare(b.team)),
    by_github_kind: githubKindCounts,
    sample_data: {
      sample_activities: sampleActivities,
      illustrative_activities: illustrativeActivities,
      present: sampleActivities + illustrativeActivities > 0
    }
  });
}

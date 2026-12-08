import { and, asc, gte, inArray, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { ok, type Result } from "../../result.js";
import type { DbExecutor } from "../client.js";
import { activities } from "../schema.js";
import { normalizeDateRange, type DateRange } from "./dates.js";
import { tryDb, type RepoError } from "./errors.js";

export interface WeeklyClusterStat {
  readonly clusterId: number | null;
  readonly weekStart: string;
  readonly taskCount: number;
  readonly totalMinutes: number;
}

export interface WeeklyClusterStatsOptions {
  readonly clusterIds?: readonly number[];
  readonly range?: DateRange;
  readonly includeUnclustered?: boolean;
}

export function getWeeklyClusterStats(
  db: DbExecutor,
  opts?: WeeklyClusterStatsOptions
): Result<WeeklyClusterStat[], RepoError> {
  if (opts?.clusterIds !== undefined && opts.clusterIds.length === 0) {
    return ok([]);
  }

  const normalizedRange = opts?.range !== undefined ? normalizeDateRange(opts.range) : undefined;
  if (normalizedRange !== undefined && !normalizedRange.ok) {
    return normalizedRange;
  }

  const weekStartExpr = sql<string>`date(${activities.timestamp}, '-6 days', 'weekday 1')`;
  const conditions: (SQL | undefined)[] = [
    opts?.includeUnclustered ? undefined : isNotNull(activities.clusterId),
    opts?.clusterIds !== undefined && opts.clusterIds.length > 0
      ? inArray(activities.clusterId, [...opts.clusterIds])
      : undefined,
    normalizedRange !== undefined
      ? gte(activities.timestamp, normalizedRange.value.fromIso)
      : undefined,
    normalizedRange !== undefined
      ? lt(activities.timestamp, normalizedRange.value.toIso)
      : undefined
  ];

  return tryDb(() =>
    db
      .select({
        clusterId: activities.clusterId,
        weekStart: weekStartExpr,
        taskCount: sql<number>`count(*)`.mapWith(Number),
        totalMinutes: sql<number>`coalesce(sum(${activities.minutesSpent}), 0)`.mapWith(Number)
      })
      .from(activities)
      .where(and(...conditions))
      .groupBy(activities.clusterId, weekStartExpr)
      .orderBy(asc(activities.clusterId), asc(weekStartExpr))
      .all()
  );
}

import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  lte,
  ne,
  or,
  sql,
  type SQL
} from "drizzle-orm";
import { err, ok, type Result } from "../../result.js";
import type { Db, DbExecutor } from "../client.js";
import type { Activity, NewActivity, ToolSource } from "../models.js";
import { activities, clusters } from "../schema.js";
import { bufferToEmbedding } from "./embeddings.js";
import { normalizeDateRange, type DateRange } from "./dates.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

const INSERT_CHUNK_SIZE = 200;

export type ActivityRow = Omit<Activity, "embedding">;

const activityColumns = {
  id: activities.id,
  timestamp: activities.timestamp,
  team: activities.team,
  person: activities.person,
  toolSource: activities.toolSource,
  title: activities.title,
  description: activities.description,
  minutesSpent: activities.minutesSpent,
  minutesEstimated: activities.minutesEstimated,
  clusterId: activities.clusterId
} as const;

export interface InsertActivitiesOptions {
  readonly onConflict?: "error" | "ignore";
}

export function insertActivities(
  db: Db,
  rows: readonly NewActivity[],
  opts?: InsertActivitiesOptions
): Result<number, RepoError> {
  if (rows.length === 0) {
    return ok(0);
  }

  const mode = opts?.onConflict ?? "error";
  return tryDb(() =>
    db.transaction((tx) => {
      let inserted = 0;
      for (let i = 0; i < rows.length; i += INSERT_CHUNK_SIZE) {
        const chunk = rows.slice(i, i + INSERT_CHUNK_SIZE);
        const query = tx.insert(activities).values([...chunk]);
        const result = mode === "ignore" ? query.onConflictDoNothing().run() : query.run();
        inserted += result.changes;
      }
      return inserted;
    })
  );
}

export function getActivityById(db: DbExecutor, id: string): Result<ActivityRow, RepoError> {
  const queryResult = tryDb(() =>
    db.select(activityColumns).from(activities).where(eq(activities.id, id)).get()
  );
  if (!queryResult.ok) {
    return queryResult;
  }
  if (queryResult.value === undefined) {
    return err(repoErr("not_found", `Activity "${id}" not found`));
  }
  return ok(queryResult.value);
}

export function listActivitiesByCluster(
  db: DbExecutor,
  clusterId: number
): Result<ActivityRow[], RepoError> {
  return tryDb(() =>
    db
      .select(activityColumns)
      .from(activities)
      .where(eq(activities.clusterId, clusterId))
      .orderBy(asc(activities.timestamp), asc(activities.id))
      .all()
  );
}

export function listActivitiesByDateRange(
  db: DbExecutor,
  range: DateRange,
  opts?: { readonly clusterId?: number }
): Result<ActivityRow[], RepoError> {
  const normalized = normalizeDateRange(range);
  if (!normalized.ok) {
    return normalized;
  }

  const conditions: (SQL | undefined)[] = [
    gte(activities.timestamp, normalized.value.fromIso),
    lt(activities.timestamp, normalized.value.toIso),
    opts?.clusterId !== undefined ? eq(activities.clusterId, opts.clusterId) : undefined
  ];

  return tryDb(() =>
    db
      .select(activityColumns)
      .from(activities)
      .where(and(...conditions))
      .orderBy(asc(activities.timestamp), asc(activities.id))
      .all()
  );
}

export function listUnclusteredActivities(db: DbExecutor): Result<ActivityRow[], RepoError> {
  return tryDb(() =>
    db
      .select(activityColumns)
      .from(activities)
      .where(isNull(activities.clusterId))
      .orderBy(asc(activities.timestamp), asc(activities.id))
      .all()
  );
}

export function countActivities(db: DbExecutor): Result<number, RepoError> {
  return tryDb(() => {
    const row = db
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(activities)
      .get();
    return row?.count ?? 0;
  });
}

export interface ClusterAssignment {
  readonly activityId: string;
  readonly clusterId: number | null;
}

export function assignClusters(
  db: Db,
  assignments: readonly ClusterAssignment[]
): Result<number, RepoError> {
  if (assignments.length === 0) {
    return ok(0);
  }

  return tryDb(() =>
    db.transaction((tx) => {
      let updated = 0;
      for (const item of assignments) {
        const res = tx
          .update(activities)
          .set({ clusterId: item.clusterId })
          .where(eq(activities.id, item.activityId))
          .run();
        updated += res.changes;
      }
      return updated;
    })
  );
}

export function clearClusterAssignments(db: DbExecutor): Result<number, RepoError> {
  return tryDb(() => {
    const res = db
      .update(activities)
      .set({ clusterId: null })
      .where(isNotNull(activities.clusterId))
      .run();
    return res.changes;
  });
}

export interface DedupKeyInput {
  readonly timestamp: string;
  readonly person: string;
  readonly title: string;
}

export interface ImportBatchStats {
  readonly inserted: number;
  readonly skipped: number;
}

export function importActivitiesTransactional(
  db: Db,
  candidates: readonly NewActivity[],
  computeDedupKey: (row: DedupKeyInput) => string
): Result<ImportBatchStats, RepoError> {
  if (candidates.length === 0) {
    return ok({ inserted: 0, skipped: 0 });
  }

  return tryDb(() =>
    db.transaction((tx) => {
      const existing = tx
        .select({
          id: activities.id,
          timestamp: activities.timestamp,
          person: activities.person,
          title: activities.title
        })
        .from(activities)
        .all();

      const seenIds = new Set<string>();
      const seenHashes = new Set<string>();
      for (const row of existing) {
        seenIds.add(row.id);
        seenHashes.add(computeDedupKey(row));
      }

      const toInsert: NewActivity[] = [];
      let skipped = 0;

      for (const candidate of candidates) {
        const hash = computeDedupKey(candidate);
        if (seenHashes.has(hash) || seenIds.has(candidate.id)) {
          skipped += 1;
          continue;
        }
        seenHashes.add(hash);
        seenIds.add(candidate.id);
        toInsert.push(candidate);
      }

      let inserted = 0;
      for (let i = 0; i < toInsert.length; i += INSERT_CHUNK_SIZE) {
        const chunk = toInsert.slice(i, i + INSERT_CHUNK_SIZE);
        const res = tx.insert(activities).values(chunk).run();
        inserted += res.changes;
      }

      return { inserted, skipped };
    })
  );
}

export interface ActivityPageQuery {
  readonly limit: number;
  readonly offset: number;
  readonly team?: string;
  readonly toolSource?: ToolSource;
  readonly fromIso?: string;
  readonly toIso?: string;
  readonly clusterId?: number;
}

export interface ActivityPageResult {
  readonly items: ActivityRow[];
  readonly total: number;
}

export function queryActivitiesPage(
  db: DbExecutor,
  query: ActivityPageQuery
): Result<ActivityPageResult, RepoError> {
  if (!Number.isInteger(query.limit) || query.limit < 1) {
    return err(repoErr("invalid_input", `limit must be an integer >= 1 (got ${query.limit})`));
  }
  if (!Number.isInteger(query.offset) || query.offset < 0) {
    return err(repoErr("invalid_input", `offset must be an integer >= 0 (got ${query.offset})`));
  }
  if (query.fromIso !== undefined && query.toIso !== undefined && query.fromIso > query.toIso) {
    return err(
      repoErr("invalid_input", `Invalid date range: "${query.fromIso}" must be <= "${query.toIso}"`)
    );
  }

  const conditions: (SQL | undefined)[] = [
    query.team !== undefined ? eq(activities.team, query.team) : undefined,
    query.toolSource !== undefined ? eq(activities.toolSource, query.toolSource) : undefined,
    query.fromIso !== undefined ? gte(activities.timestamp, query.fromIso) : undefined,
    query.toIso !== undefined ? lte(activities.timestamp, query.toIso) : undefined,
    query.clusterId !== undefined ? eq(activities.clusterId, query.clusterId) : undefined
  ];
  const whereClause = and(...conditions);

  return tryDb(() => {
    const countRow = db
      .select({ count: sql<number>`count(*)`.mapWith(Number) })
      .from(activities)
      .where(whereClause)
      .get();
    const total = countRow?.count ?? 0;

    const items = db
      .select(activityColumns)
      .from(activities)
      .where(whereClause)
      .orderBy(desc(activities.timestamp), asc(activities.id))
      .limit(query.limit)
      .offset(query.offset)
      .all();

    return { items, total };
  });
}

export interface ActivityForEmbedding {
  readonly id: string;
  readonly title: string;
  readonly description: string;
}

export function listActivitiesMissingEmbeddings(
  db: DbExecutor
): Result<ActivityForEmbedding[], RepoError> {
  return tryDb(() =>
    db
      .select({
        id: activities.id,
        title: activities.title,
        description: activities.description
      })
      .from(activities)
      .where(isNull(activities.embedding))
      .orderBy(asc(activities.id))
      .all()
  );
}

export const GITHUB_ACTIVITY_KINDS = ["issue", "pr", "review_comment", "commit"] as const;
export type GitHubActivityKind = (typeof GITHUB_ACTIVITY_KINDS)[number];

const GITHUB_ID_PREFIX: Readonly<Record<GitHubActivityKind, string>> = {
  issue: "gh_issue_",
  pr: "gh_pr_",
  review_comment: "gh_review_",
  commit: "gh_commit_"
};

export interface GitHubItemCounts {
  readonly issue: number;
  readonly pr: number;
  readonly review_comment: number;
  readonly commit: number;
  readonly total: number;
}

/** Counts synced GitHub activities by item kind for connector status displays. */
export function countGitHubActivitiesByKind(
  db: DbExecutor
): Result<GitHubItemCounts, RepoError> {
  return tryDb(() => {
    const rows = db
      .select({ id: activities.id })
      .from(activities)
      .where(eq(activities.toolSource, "GitHub"))
      .all();

    const counts: Record<GitHubActivityKind, number> = {
      issue: 0,
      pr: 0,
      review_comment: 0,
      commit: 0
    };

    for (const row of rows) {
      const kind = GITHUB_ACTIVITY_KINDS.find((candidate) =>
        row.id.startsWith(GITHUB_ID_PREFIX[candidate])
      );
      if (kind !== undefined) {
        counts[kind] += 1;
      }
    }

    return {
      issue: counts.issue,
      pr: counts.pr,
      review_comment: counts.review_comment,
      commit: counts.commit,
      total: rows.length
    };
  });
}

export interface AnalysisScopeFilter {
  readonly teams?: readonly string[];
  readonly sources?: readonly ToolSource[];
  readonly githubKinds?: readonly GitHubActivityKind[];
}

export function buildActivityScopeConditions(scope?: AnalysisScopeFilter): SQL[] {
  const conditions: SQL[] = [];

  if (scope?.teams !== undefined && scope.teams.length > 0) {
    conditions.push(inArray(activities.team, [...scope.teams]));
  }

  if (scope?.sources !== undefined && scope.sources.length > 0) {
    conditions.push(inArray(activities.toolSource, [...scope.sources]));
  }

  if (
    scope?.githubKinds !== undefined &&
    scope.githubKinds.length > 0 &&
    scope.githubKinds.length < GITHUB_ACTIVITY_KINDS.length
  ) {
    const kindMatches = scope.githubKinds.map((kind) =>
      like(activities.id, `${GITHUB_ID_PREFIX[kind]}%`)
    );
    const kindSql = or(...kindMatches);
    const scopedCondition = or(ne(activities.toolSource, "GitHub"), kindSql);
    if (scopedCondition !== undefined) {
      conditions.push(scopedCondition);
    }
  }

  return conditions;
}

export interface EligibleClusteringActivity {
  readonly activity: ActivityRow;
  readonly embedding: Float32Array;
}

/**
 * Loads all activities with non-null embeddings that do NOT belong to an `'automated'` cluster
 * (i.e. unclustered activities or activities belonging to previous non-automated clusters).
 */
export function loadCandidateEligibleActivities(
  db: DbExecutor,
  scope?: AnalysisScopeFilter
): Result<EligibleClusteringActivity[], RepoError> {
  const scopeConditions = buildActivityScopeConditions(scope);
  const rowsResult = tryDb(() =>
    db
      .select({
        id: activities.id,
        timestamp: activities.timestamp,
        team: activities.team,
        person: activities.person,
        toolSource: activities.toolSource,
        title: activities.title,
        description: activities.description,
        minutesSpent: activities.minutesSpent,
        minutesEstimated: activities.minutesEstimated,
        clusterId: activities.clusterId,
        embedding: activities.embedding
      })
      .from(activities)
      .leftJoin(clusters, eq(activities.clusterId, clusters.id))
      .where(
        and(
          isNotNull(activities.embedding),
          or(isNull(activities.clusterId), ne(clusters.status, "automated")),
          ...scopeConditions
        )
      )
      .orderBy(asc(activities.id))
      .all()
  );

  if (!rowsResult.ok) {
    return rowsResult;
  }

  const eligible: EligibleClusteringActivity[] = [];
  for (const row of rowsResult.value) {
    if (row.embedding === null) {
      continue;
    }
    const vecResult = bufferToEmbedding(row.embedding);
    if (!vecResult.ok) {
      return err(
        repoErr(
          "invalid_input",
          `Malformed embedding BLOB for activity "${row.id}": ${vecResult.error.message}`
        )
      );
    }
    eligible.push({
      activity: {
        id: row.id,
        timestamp: row.timestamp,
        team: row.team,
        person: row.person,
        toolSource: row.toolSource,
        title: row.title,
        description: row.description,
        minutesSpent: row.minutesSpent,
        minutesEstimated: row.minutesEstimated,
        clusterId: row.clusterId
      },
      embedding: vecResult.value
    });
  }

  return ok(eligible);
}

export function listActivitiesByIds(
  db: DbExecutor,
  ids: readonly string[]
): Result<ActivityRow[], RepoError> {
  if (ids.length === 0) {
    return ok([]);
  }
  return tryDb(() =>
    db
      .select(activityColumns)
      .from(activities)
      .where(inArray(activities.id, [...ids]))
      .orderBy(asc(activities.timestamp), asc(activities.id))
      .all()
  );
}

export function listClusterIdsByTeam(db: DbExecutor, team: string): Result<Set<number>, RepoError> {
  const normalizedTeam = team.trim().toLowerCase();
  return tryDb(() => {
    const rows = db
      .selectDistinct({
        clusterId: activities.clusterId,
        team: activities.team
      })
      .from(activities)
      .where(isNotNull(activities.clusterId))
      .all();

    const matched = new Set<number>();
    for (const row of rows) {
      if (row.clusterId !== null && row.team.toLowerCase() === normalizedTeam) {
        matched.add(row.clusterId);
      }
    }
    return matched;
  });
}

export interface ClusterActivityMetadata {
  readonly toolsInvolved: string[];
  readonly teams: string[];
  readonly weeklyFrequency: { readonly week_start: string; readonly count: number }[];
}

function toUtcMondayIsoDate(timestamp: string): string {
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) {
    return "1970-01-05";
  }
  const dayOffset = (parsed.getUTCDay() + 6) % 7;
  const monday = new Date(
    Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate() - dayOffset)
  );
  return monday.toISOString().slice(0, 10);
}

export function summarizeClusterActivitiesMetadata(
  db: DbExecutor,
  clusterIds: readonly number[]
): Result<Map<number, ClusterActivityMetadata>, RepoError> {
  if (clusterIds.length === 0) {
    return ok(new Map());
  }

  return tryDb(() => {
    const rows = db
      .select({
        clusterId: activities.clusterId,
        toolSource: activities.toolSource,
        team: activities.team,
        timestamp: activities.timestamp
      })
      .from(activities)
      .where(inArray(activities.clusterId, [...clusterIds]))
      .all();

    interface Accumulator {
      readonly tools: Set<string>;
      readonly teams: Set<string>;
      readonly weeklyCounts: Map<string, number>;
    }

    const accumulators = new Map<number, Accumulator>();

    for (const row of rows) {
      if (row.clusterId === null) continue;
      let acc = accumulators.get(row.clusterId);
      if (acc === undefined) {
        acc = {
          tools: new Set<string>(),
          teams: new Set<string>(),
          weeklyCounts: new Map<string, number>()
        };
        accumulators.set(row.clusterId, acc);
      }
      acc.tools.add(row.toolSource);
      acc.teams.add(row.team);
      const weekStart = toUtcMondayIsoDate(row.timestamp);
      acc.weeklyCounts.set(weekStart, (acc.weeklyCounts.get(weekStart) ?? 0) + 1);
    }

    const result = new Map<number, ClusterActivityMetadata>();
    for (const [clusterId, acc] of accumulators.entries()) {
      const weeklyFrequency = Array.from(acc.weeklyCounts.entries())
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([week_start, count]) => ({ week_start, count }));

      result.set(clusterId, {
        toolsInvolved: Array.from(acc.tools).sort(),
        teams: Array.from(acc.teams).sort(),
        weeklyFrequency
      });
    }

    return result;
  });
}

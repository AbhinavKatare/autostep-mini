import { and, asc, desc, eq, type SQL } from "drizzle-orm";
import { err, ok, type Result } from "../../result.js";
import type { Db, DbExecutor } from "../client.js";
import type { Cluster, ClusterStatus, NewOpportunity, Opportunity } from "../models.js";
import { clusters, opportunities } from "../schema.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

function upsertOpportunityQuery(db: DbExecutor, row: NewOpportunity): Opportunity {
  const saved = db
    .insert(opportunities)
    .values(row)
    .onConflictDoUpdate({
      target: opportunities.clusterId,
      set: {
        score: row.score,
        rank: row.rank,
        frequencyPerWeek: row.frequencyPerWeek,
        avgMinutes: row.avgMinutes,
        estimatedWeeklySavingsHours: row.estimatedWeeklySavingsHours
      }
    })
    .returning()
    .get();
  if (saved === undefined) {
    throw new Error(`Failed to upsert opportunity for cluster ${row.clusterId}`);
  }
  return saved;
}

export function upsertOpportunity(
  db: DbExecutor,
  row: NewOpportunity
): Result<Opportunity, RepoError> {
  return tryDb(() => upsertOpportunityQuery(db, row));
}

export function upsertOpportunities(
  db: Db,
  rows: readonly NewOpportunity[]
): Result<Opportunity[], RepoError> {
  if (rows.length === 0) {
    return ok([]);
  }

  return tryDb(() => db.transaction((tx) => rows.map((row) => upsertOpportunityQuery(tx, row))));
}

export function getOpportunityByCluster(
  db: DbExecutor,
  clusterId: number
): Result<Opportunity, RepoError> {
  const res = tryDb(() =>
    db.select().from(opportunities).where(eq(opportunities.clusterId, clusterId)).get()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `Opportunity for cluster ${clusterId} not found`));
  }
  return ok(res.value);
}

export interface OpportunityWithCluster {
  readonly opportunity: Opportunity;
  readonly cluster: Cluster;
}

export function listOpportunitiesByRun(
  db: DbExecutor,
  runId: number
): Result<OpportunityWithCluster[], RepoError> {
  return tryDb(() =>
    db
      .select({
        opportunity: opportunities,
        cluster: clusters
      })
      .from(opportunities)
      .innerJoin(clusters, eq(opportunities.clusterId, clusters.id))
      .where(eq(clusters.analysisRunId, runId))
      .orderBy(asc(opportunities.rank))
      .all()
  );
}

export function getOpportunityById(
  db: DbExecutor,
  id: number
): Result<OpportunityWithCluster, RepoError> {
  const res = tryDb(() =>
    db
      .select({
        opportunity: opportunities,
        cluster: clusters
      })
      .from(opportunities)
      .innerJoin(clusters, eq(opportunities.clusterId, clusters.id))
      .where(eq(opportunities.id, id))
      .get()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `Opportunity ${id} not found`));
  }
  return ok(res.value);
}

export interface ListOpportunitiesOptions {
  readonly runId?: number;
  readonly status?: ClusterStatus;
}

export function listOpportunities(
  db: DbExecutor,
  opts?: ListOpportunitiesOptions
): Result<OpportunityWithCluster[], RepoError> {
  const conditions: (SQL | undefined)[] = [
    opts?.runId !== undefined ? eq(clusters.analysisRunId, opts.runId) : undefined,
    opts?.status !== undefined ? eq(clusters.status, opts.status) : undefined
  ];

  return tryDb(() =>
    db
      .select({
        opportunity: opportunities,
        cluster: clusters
      })
      .from(opportunities)
      .innerJoin(clusters, eq(opportunities.clusterId, clusters.id))
      .where(and(...conditions))
      .orderBy(desc(opportunities.score), asc(opportunities.rank), asc(opportunities.id))
      .all()
  );
}

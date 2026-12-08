import { and, asc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { err, ok, type Result } from "../../result.js";
import type { Db, DbExecutor } from "../client.js";
import type { Cluster, ClusterStatus, NewCluster } from "../models.js";
import { activities, clusters } from "../schema.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

export function insertClusters(db: Db, rows: readonly NewCluster[]): Result<Cluster[], RepoError> {
  if (rows.length === 0) {
    return ok([]);
  }

  return tryDb(() =>
    db.transaction((tx) =>
      tx
        .insert(clusters)
        .values([...rows])
        .returning()
        .all()
    )
  );
}

export function getCluster(db: DbExecutor, id: number): Result<Cluster, RepoError> {
  const res = tryDb(() => db.select().from(clusters).where(eq(clusters.id, id)).get());
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `Cluster ${id} not found`));
  }
  return ok(res.value);
}

export function listClustersByRun(
  db: DbExecutor,
  runId: number,
  opts?: { readonly status?: ClusterStatus }
): Result<Cluster[], RepoError> {
  const conditions: (SQL | undefined)[] = [
    eq(clusters.analysisRunId, runId),
    opts?.status !== undefined ? eq(clusters.status, opts.status) : undefined
  ];

  return tryDb(() =>
    db
      .select()
      .from(clusters)
      .where(and(...conditions))
      .orderBy(asc(clusters.id))
      .all()
  );
}

export function updateClusterStatus(
  db: DbExecutor,
  id: number,
  status: ClusterStatus
): Result<Cluster, RepoError> {
  const res = tryDb(() =>
    db.update(clusters).set({ status }).where(eq(clusters.id, id)).returning().get()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `Cluster ${id} not found`));
  }
  return ok(res.value);
}

export function deleteClustersByRun(db: DbExecutor, runId: number): Result<number, RepoError> {
  return tryDb(() => {
    const res = db.delete(clusters).where(eq(clusters.analysisRunId, runId)).run();
    return res.changes;
  });
}

export interface CandidateClusterDraft {
  readonly cluster: NewCluster;
  readonly memberActivityIds: readonly string[];
}

/**
 * Atomically deletes all previous `'candidate'` clusters (leaving `'automated'` and `'dismissed'`
 * clusters and their assigned activities untouched), inserts the new candidate clusters, and
 * assigns `cluster_id` on unclustered member activities.
 */
export function replaceCandidateClustersTransactional(
  db: Db,
  drafts: readonly CandidateClusterDraft[]
): Result<Cluster[], RepoError> {
  return tryDb(() =>
    db.transaction((tx) => {
      // Deleting status='candidate' triggers ON DELETE SET NULL on their activities
      // and ON DELETE CASCADE on their stale candidate opportunities.
      tx.delete(clusters).where(eq(clusters.status, "candidate")).run();

      const created: Cluster[] = [];
      for (const draft of drafts) {
        const inserted = tx
          .insert(clusters)
          .values({ ...draft.cluster, status: "candidate" })
          .returning()
          .get();
        if (inserted === undefined) {
          throw new Error(`Failed to insert candidate cluster "${draft.cluster.label}"`);
        }

        if (draft.memberActivityIds.length > 0) {
          // Guard with isNull(activities.clusterId) so automated clusters' activities are never touched
          tx.update(activities)
            .set({ clusterId: inserted.id })
            .where(
              and(
                inArray(activities.id, [...draft.memberActivityIds]),
                isNull(activities.clusterId)
              )
            )
            .run();
        }

        created.push(inserted);
      }

      return created;
    })
  );
}

export interface ClusterLabelPatch {
  readonly clusterId: number;
  readonly label: string;
  readonly summary: string;
  readonly easeScore: number;
  readonly rationale: string;
}

export function updateClusterLabels(
  db: Db,
  patches: readonly ClusterLabelPatch[]
): Result<Cluster[], RepoError> {
  if (patches.length === 0) {
    return ok([]);
  }

  return tryDb(() =>
    db.transaction((tx) => {
      const updated: Cluster[] = [];
      for (const patch of patches) {
        const row = tx
          .update(clusters)
          .set({
            label: patch.label,
            summary: patch.summary,
            easeScore: patch.easeScore,
            rationale: patch.rationale
          })
          .where(eq(clusters.id, patch.clusterId))
          .returning()
          .get();
        if (row === undefined) {
          throw new Error(`Cluster ${patch.clusterId} not found while applying label`);
        }
        updated.push(row);
      }
      return updated;
    })
  );
}

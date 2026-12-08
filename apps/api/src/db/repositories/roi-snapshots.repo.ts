import { and, asc, eq, type SQL } from "drizzle-orm";
import { ok, type Result } from "../../result.js";
import type { Db, DbExecutor } from "../client.js";
import type { NewRoiSnapshot, RoiPeriod, RoiSnapshot } from "../models.js";
import { roiSnapshots } from "../schema.js";
import { tryDb, type RepoError } from "./errors.js";

function upsertRoiSnapshotQuery(db: DbExecutor, row: NewRoiSnapshot): RoiSnapshot {
  const saved = db
    .insert(roiSnapshots)
    .values(row)
    .onConflictDoUpdate({
      target: [roiSnapshots.clusterId, roiSnapshots.period, roiSnapshots.weekStart],
      set: {
        taskCount: row.taskCount ?? 0,
        totalMinutes: row.totalMinutes ?? 0
      }
    })
    .returning()
    .get();
  if (saved === undefined) {
    throw new Error(
      `Failed to upsert ROI snapshot for cluster ${row.clusterId} (${row.period}, ${row.weekStart})`
    );
  }
  return saved;
}

export function upsertRoiSnapshot(
  db: DbExecutor,
  row: NewRoiSnapshot
): Result<RoiSnapshot, RepoError> {
  return tryDb(() => upsertRoiSnapshotQuery(db, row));
}

export function upsertRoiSnapshots(
  db: Db,
  rows: readonly NewRoiSnapshot[]
): Result<RoiSnapshot[], RepoError> {
  if (rows.length === 0) {
    return ok([]);
  }

  return tryDb(() => db.transaction((tx) => rows.map((row) => upsertRoiSnapshotQuery(tx, row))));
}

export function listRoiSnapshots(
  db: DbExecutor,
  clusterId: number,
  opts?: { readonly period?: RoiPeriod }
): Result<RoiSnapshot[], RepoError> {
  const conditions: (SQL | undefined)[] = [
    eq(roiSnapshots.clusterId, clusterId),
    opts?.period !== undefined ? eq(roiSnapshots.period, opts.period) : undefined
  ];

  return tryDb(() =>
    db
      .select()
      .from(roiSnapshots)
      .where(and(...conditions))
      .orderBy(asc(roiSnapshots.weekStart))
      .all()
  );
}

export function replaceClusterRoiSnapshots(
  db: Db,
  clusterId: number,
  rows: readonly NewRoiSnapshot[]
): Result<RoiSnapshot[], RepoError> {
  return tryDb(() =>
    db.transaction((tx) => {
      tx.delete(roiSnapshots).where(eq(roiSnapshots.clusterId, clusterId)).run();
      if (rows.length === 0) {
        return [];
      }
      return rows.map((row) => upsertRoiSnapshotQuery(tx, row));
    })
  );
}

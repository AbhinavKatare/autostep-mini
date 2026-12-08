import { desc, eq } from "drizzle-orm";
import { err, ok, type Result } from "../../result.js";
import type { DbExecutor } from "../client.js";
import type { AnalysisRun } from "../models.js";
import { analysisRuns } from "../schema.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

const DEFAULT_RUN_LIMIT = 20;

export function createAnalysisRun(
  db: DbExecutor,
  params: Record<string, unknown> = {}
): Result<AnalysisRun, RepoError> {
  return tryDb(() => {
    const inserted = db
      .insert(analysisRuns)
      .values({ status: "running", params })
      .returning()
      .get();
    if (inserted === undefined) {
      throw new Error("Failed to insert analysis run");
    }
    return inserted;
  });
}

export function getAnalysisRun(db: DbExecutor, id: number): Result<AnalysisRun, RepoError> {
  const res = tryDb(() => db.select().from(analysisRuns).where(eq(analysisRuns.id, id)).get());
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `AnalysisRun ${id} not found`));
  }
  return ok(res.value);
}

export function updateAnalysisRunParams(
  db: DbExecutor,
  id: number,
  patch: Record<string, unknown>
): Result<AnalysisRun, RepoError> {
  const existing = getAnalysisRun(db, id);
  if (!existing.ok) {
    return existing;
  }

  const mergedParams: Record<string, unknown> = {
    ...existing.value.params,
    ...patch
  };

  const res = tryDb(() =>
    db
      .update(analysisRuns)
      .set({ params: mergedParams })
      .where(eq(analysisRuns.id, id))
      .returning()
      .get()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `AnalysisRun ${id} not found`));
  }
  return ok(res.value);
}

export function completeAnalysisRun(db: DbExecutor, id: number): Result<AnalysisRun, RepoError> {
  const res = tryDb(() =>
    db
      .update(analysisRuns)
      .set({ status: "completed", finishedAt: new Date().toISOString() })
      .where(eq(analysisRuns.id, id))
      .returning()
      .get()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `AnalysisRun ${id} not found`));
  }
  return ok(res.value);
}

export function failAnalysisRun(
  db: DbExecutor,
  id: number,
  reason?: string
): Result<AnalysisRun, RepoError> {
  const existing = getAnalysisRun(db, id);
  if (!existing.ok) {
    return existing;
  }

  const nextParams: Record<string, unknown> =
    reason !== undefined ? { ...existing.value.params, error: reason } : existing.value.params;

  const res = tryDb(() =>
    db
      .update(analysisRuns)
      .set({
        status: "failed",
        finishedAt: new Date().toISOString(),
        params: nextParams
      })
      .where(eq(analysisRuns.id, id))
      .returning()
      .get()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value === undefined) {
    return err(repoErr("not_found", `AnalysisRun ${id} not found`));
  }
  return ok(res.value);
}

export function listAnalysisRuns(
  db: DbExecutor,
  opts?: { readonly limit?: number }
): Result<AnalysisRun[], RepoError> {
  const limit = opts?.limit ?? DEFAULT_RUN_LIMIT;
  if (!Number.isInteger(limit) || limit < 1) {
    return err(repoErr("invalid_input", `limit must be an integer >= 1 (got ${limit})`));
  }

  return tryDb(() =>
    db
      .select()
      .from(analysisRuns)
      .orderBy(desc(analysisRuns.startedAt), desc(analysisRuns.id))
      .limit(limit)
      .all()
  );
}

export function getLatestCompletedRun(db: DbExecutor): Result<AnalysisRun | null, RepoError> {
  return tryDb(() => {
    const row = db
      .select()
      .from(analysisRuns)
      .where(eq(analysisRuns.status, "completed"))
      .orderBy(desc(analysisRuns.startedAt), desc(analysisRuns.id))
      .limit(1)
      .get();
    return row ?? null;
  });
}

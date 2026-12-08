import { and, asc, eq, inArray, isNotNull, type SQL } from "drizzle-orm";
import { err, ok, type Result } from "../../result.js";
import type { Db, DbExecutor } from "../client.js";
import { activities } from "../schema.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

const FLOAT32_BYTES = 4;

export function embeddingToBuffer(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

export function bufferToEmbedding(buf: Uint8Array): Result<Float32Array, RepoError> {
  if (buf.byteLength === 0 || buf.byteLength % FLOAT32_BYTES !== 0) {
    return err(
      repoErr(
        "invalid_input",
        `Invalid embedding byteLength ${buf.byteLength}: must be a non-zero multiple of ${FLOAT32_BYTES}`
      )
    );
  }

  // Copy into a freshly allocated buffer to guarantee 4-byte alignment
  const copy = new Uint8Array(buf);
  return ok(new Float32Array(copy.buffer, 0, copy.byteLength / FLOAT32_BYTES));
}

export function setActivityEmbedding(
  db: DbExecutor,
  activityId: string,
  vector: Float32Array
): Result<void, RepoError> {
  if (vector.length === 0) {
    return err(repoErr("invalid_input", "Embedding vector must not be empty"));
  }

  const encoded = embeddingToBuffer(vector);
  const res = tryDb(() =>
    db.update(activities).set({ embedding: encoded }).where(eq(activities.id, activityId)).run()
  );
  if (!res.ok) {
    return res;
  }
  if (res.value.changes === 0) {
    return err(repoErr("not_found", `Activity "${activityId}" not found`));
  }
  return ok(undefined);
}

export interface ActivityEmbeddingEntry {
  readonly activityId: string;
  readonly embedding: Float32Array;
}

export function setActivityEmbeddings(
  db: Db,
  entries: readonly ActivityEmbeddingEntry[]
): Result<number, RepoError> {
  if (entries.length === 0) {
    return ok(0);
  }

  for (const entry of entries) {
    if (entry.embedding.length === 0) {
      return err(
        repoErr("invalid_input", `Embedding vector for "${entry.activityId}" must not be empty`)
      );
    }
  }

  return tryDb(() =>
    db.transaction((tx) => {
      let updated = 0;
      for (const entry of entries) {
        const res = tx
          .update(activities)
          .set({ embedding: embeddingToBuffer(entry.embedding) })
          .where(eq(activities.id, entry.activityId))
          .run();
        updated += res.changes;
      }
      return updated;
    })
  );
}

export function clearEmbeddings(db: DbExecutor): Result<number, RepoError> {
  return tryDb(() => {
    const res = db
      .update(activities)
      .set({ embedding: null })
      .where(isNotNull(activities.embedding))
      .run();
    return res.changes;
  });
}

export interface LoadEmbeddingsOptions {
  readonly clusterId?: number;
  readonly activityIds?: readonly string[];
}

export function loadEmbeddings(
  db: DbExecutor,
  opts?: LoadEmbeddingsOptions
): Result<ActivityEmbeddingEntry[], RepoError> {
  if (opts?.activityIds !== undefined && opts.activityIds.length === 0) {
    return ok([]);
  }

  const conditions: (SQL | undefined)[] = [
    isNotNull(activities.embedding),
    opts?.clusterId !== undefined ? eq(activities.clusterId, opts.clusterId) : undefined,
    opts?.activityIds !== undefined && opts.activityIds.length > 0
      ? inArray(activities.id, [...opts.activityIds])
      : undefined
  ];

  const rowsResult = tryDb(() =>
    db
      .select({ id: activities.id, embedding: activities.embedding })
      .from(activities)
      .where(and(...conditions))
      .orderBy(asc(activities.id))
      .all()
  );
  if (!rowsResult.ok) {
    return rowsResult;
  }

  const decoded: ActivityEmbeddingEntry[] = [];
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
    decoded.push({ activityId: row.id, embedding: vecResult.value });
  }

  return ok(decoded);
}

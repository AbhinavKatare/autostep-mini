import { and, asc, eq, isNotNull, notInArray, type SQL } from "drizzle-orm";
import { err, ok, type Result } from "../../result.js";
import type { DbExecutor } from "../client.js";
import { activities } from "../schema.js";
import { bufferToEmbedding } from "./embeddings.js";
import { repoErr, tryDb, type RepoError } from "./errors.js";

function squaredNorm(vector: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < vector.length; i++) {
    const val = vector[i] ?? 0;
    sum += val * val;
  }
  return sum;
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
}

function clampUnit(score: number): number {
  if (score > 1) return 1;
  if (score < -1) return -1;
  return score;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): Result<number, RepoError> {
  if (a.length === 0 || a.length !== b.length) {
    return err(
      repoErr(
        "invalid_input",
        `Vector dimensions must be non-empty and equal (got ${a.length} and ${b.length})`
      )
    );
  }

  const normASq = squaredNorm(a);
  const normBSq = squaredNorm(b);
  if (normASq === 0 || normBSq === 0) {
    return err(repoErr("invalid_input", "Cannot compute cosine similarity for a zero vector"));
  }

  const rawScore = dotProduct(a, b) / (Math.sqrt(normASq) * Math.sqrt(normBSq));
  return ok(clampUnit(rawScore));
}

export interface SimilarityCandidate {
  readonly id: string;
  readonly embedding: Float32Array;
}

export interface ScoredCandidate {
  readonly id: string;
  readonly score: number;
}

export interface TopKOptions {
  readonly minScore?: number;
}

export function topKBySimilarity(
  query: Float32Array,
  candidates: readonly SimilarityCandidate[],
  k: number,
  opts?: TopKOptions
): Result<ScoredCandidate[], RepoError> {
  if (!Number.isInteger(k) || k < 1) {
    return err(repoErr("invalid_input", `k must be an integer >= 1 (got ${k})`));
  }
  if (opts?.minScore !== undefined && Number.isNaN(opts.minScore)) {
    return err(repoErr("invalid_input", "minScore must not be NaN"));
  }

  const queryNormSq = squaredNorm(query);
  if (query.length === 0 || queryNormSq === 0) {
    return err(repoErr("invalid_input", "Query embedding must be non-empty with non-zero norm"));
  }

  const queryNorm = Math.sqrt(queryNormSq);
  const scored: ScoredCandidate[] = [];

  for (const candidate of candidates) {
    if (candidate.embedding.length !== query.length) {
      continue;
    }
    const candidateNormSq = squaredNorm(candidate.embedding);
    if (candidateNormSq === 0) {
      continue;
    }

    const score = clampUnit(
      dotProduct(query, candidate.embedding) / (queryNorm * Math.sqrt(candidateNormSq))
    );
    if (opts?.minScore !== undefined && score < opts.minScore) {
      continue;
    }
    scored.push({ id: candidate.id, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });

  return ok(scored.slice(0, k));
}

export interface SimilarActivityOptions {
  readonly k: number;
  readonly clusterId?: number;
  readonly excludeIds?: readonly string[];
  readonly minScore?: number;
}

export interface SimilarActivityResult {
  readonly activityId: string;
  readonly title: string;
  readonly clusterId: number | null;
  readonly score: number;
}

export function findSimilarActivities(
  db: DbExecutor,
  query: Float32Array,
  opts: SimilarActivityOptions
): Result<SimilarActivityResult[], RepoError> {
  if (!Number.isInteger(opts.k) || opts.k < 1) {
    return err(repoErr("invalid_input", `k must be an integer >= 1 (got ${opts.k})`));
  }
  if (query.length === 0 || squaredNorm(query) === 0) {
    return err(repoErr("invalid_input", "Query embedding must be non-empty with non-zero norm"));
  }

  const conditions: (SQL | undefined)[] = [
    isNotNull(activities.embedding),
    opts.clusterId !== undefined ? eq(activities.clusterId, opts.clusterId) : undefined,
    opts.excludeIds !== undefined && opts.excludeIds.length > 0
      ? notInArray(activities.id, [...opts.excludeIds])
      : undefined
  ];

  const rowsResult = tryDb(() =>
    db
      .select({
        id: activities.id,
        title: activities.title,
        clusterId: activities.clusterId,
        embedding: activities.embedding
      })
      .from(activities)
      .where(and(...conditions))
      .orderBy(asc(activities.id))
      .all()
  );
  if (!rowsResult.ok) {
    return rowsResult;
  }

  const candidates: SimilarityCandidate[] = [];
  const metaById = new Map<string, { readonly title: string; readonly clusterId: number | null }>();

  for (const row of rowsResult.value) {
    if (row.embedding === null) {
      continue;
    }
    const decoded = bufferToEmbedding(row.embedding);
    if (!decoded.ok) {
      continue;
    }
    candidates.push({ id: row.id, embedding: decoded.value });
    metaById.set(row.id, { title: row.title, clusterId: row.clusterId });
  }

  const topKOpts: TopKOptions = opts.minScore !== undefined ? { minScore: opts.minScore } : {};
  const ranked = topKBySimilarity(query, candidates, opts.k, topKOpts);
  if (!ranked.ok) {
    return ranked;
  }

  const results: SimilarActivityResult[] = [];
  for (const item of ranked.value) {
    const meta = metaById.get(item.id);
    if (meta === undefined) {
      continue;
    }
    results.push({
      activityId: item.id,
      title: meta.title,
      clusterId: meta.clusterId,
      score: item.score
    });
  }

  return ok(results);
}

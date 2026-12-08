import type { FastifyBaseLogger } from "fastify";
import type { MlClient, MlClusterGroup } from "../clients/ml-client.js";
import type { Db } from "../db/client.js";
import type { AnalysisRun, Cluster, ToolSource } from "../db/models.js";
import {
  listActivitiesMissingEmbeddings,
  loadCandidateEligibleActivities,
  type ActivityForEmbedding,
  type ActivityRow,
  type AnalysisScopeFilter,
  type GitHubActivityKind
} from "../db/repositories/activities.repo.js";
import { buildLowConfidenceWarning, LOW_CONFIDENCE_ACTIVITY_THRESHOLD } from "./data-quality.js";
import {
  completeAnalysisRun,
  createAnalysisRun,
  failAnalysisRun,
  updateAnalysisRunParams
} from "../db/repositories/analysis-runs.repo.js";
import {
  replaceCandidateClustersTransactional,
  updateClusterLabels,
  type CandidateClusterDraft
} from "../db/repositories/clusters.repo.js";
import { setActivityEmbeddings } from "../db/repositories/embeddings.js";
import { upsertOpportunities } from "../db/repositories/opportunities.repo.js";
import { repoErrorToAppError, type AppError } from "../errors.js";
import { err, ok, type Result } from "../result.js";
import {
  createStubClusterLabeler,
  type ClusterLabeler,
  type ClusterLabelingInput
} from "./cluster-labeler.js";
import { createOpportunityRanker, type OpportunityRanker } from "./opportunity-ranker.js";
import { computeObservationWeeksFromTimestamps } from "./opportunity-scoring.js";

const DEFAULT_EMBEDDING_BATCH_SIZE = 64;

export type AnalysisStage =
  | "queued"
  | "embedding"
  | "clustering"
  | "saving"
  | "labeling"
  | "ranking"
  | "completed"
  | "failed";

export interface AnalysisProgress {
  readonly stage: AnalysisStage;
  readonly missingEmbeddingsTotal: number;
  readonly newlyEmbeddedCount: number;
  readonly eligibleActivitiesCount: number;
  readonly clustersCreated: number;
  readonly noiseCount: number;
  readonly opportunitiesRanked: number;
  readonly lowConfidence: boolean;
  readonly lowConfidenceWarning: string | null;
  readonly distanceThresholdUsed?: number;
  readonly minClusterSizeUsed?: number;
}

export interface RunAnalysisOptions {
  readonly distanceThreshold?: number;
  readonly minClusterSize?: number;
  readonly embeddingBatchSize?: number;
  readonly teams?: readonly string[];
  readonly sources?: readonly ToolSource[];
  readonly githubKinds?: readonly GitHubActivityKind[];
}

export interface AnalysisRunnerDependencies {
  readonly db: Db;
  readonly mlClient: MlClient;
  readonly logger: FastifyBaseLogger;
  readonly labeler?: ClusterLabeler;
  readonly ranker?: OpportunityRanker;
}

export interface AnalysisRunner {
  enqueueRun(options?: RunAnalysisOptions): Result<AnalysisRun, AppError>;
  onIdle(): Promise<void>;
}

function formatActivityForEmbedding(item: ActivityForEmbedding): string {
  return `${item.title}. ${item.description}`;
}

export function computeDatasetWeeks(rows: readonly ActivityRow[]): number {
  return computeObservationWeeksFromTimestamps(rows.map((row) => row.timestamp));
}

function buildClusterDrafts(
  runId: number,
  groups: readonly MlClusterGroup[],
  activityById: ReadonlyMap<string, ActivityRow>,
  datasetWeeks: number
): CandidateClusterDraft[] {
  const safeWeeks = Math.max(1, datasetWeeks);
  const drafts: CandidateClusterDraft[] = [];

  for (const group of groups) {
    const members: ActivityRow[] = [];
    for (const id of group.ids) {
      const found = activityById.get(id);
      if (found !== undefined) {
        members.push(found);
      }
    }
    if (members.length === 0) {
      continue;
    }

    const totalMinutes = members.reduce((sum, m) => sum + m.minutesSpent, 0);
    const weeklyHours = Math.round((totalMinutes / 60 / safeWeeks) * 100) / 100;
    const repId = group.representativeIds[0];
    const repActivity = repId !== undefined ? activityById.get(repId) : undefined;
    const fallbackTitle = repActivity?.title ?? members[0]?.title ?? `Cluster ${group.clusterId}`;

    drafts.push({
      memberActivityIds: members.map((m) => m.id),
      cluster: {
        label: fallbackTitle,
        summary: `Pending labeling (${members.length} tasks)`,
        taskCount: members.length,
        totalMinutes,
        weeklyHours,
        easeScore: 3,
        rationale: "Pending labeling step",
        status: "candidate",
        analysisRunId: runId
      }
    });
  }

  return drafts;
}

function buildLabelingInputs(
  savedClusters: readonly Cluster[],
  groups: readonly MlClusterGroup[],
  activityById: ReadonlyMap<string, ActivityRow>
): ClusterLabelingInput[] {
  const inputs: ClusterLabelingInput[] = [];

  for (let i = 0; i < savedClusters.length; i++) {
    const cluster = savedClusters[i];
    const group = groups[i];
    if (cluster === undefined || group === undefined) {
      continue;
    }

    const representativeActivities: ActivityRow[] = [];
    for (const repId of group.representativeIds) {
      const found = activityById.get(repId);
      if (found !== undefined) {
        representativeActivities.push(found);
      }
    }

    const allMemberActivities: ActivityRow[] = [];
    for (const memberId of group.ids) {
      const found = activityById.get(memberId);
      if (found !== undefined) {
        allMemberActivities.push(found);
      }
    }

    inputs.push({
      cluster,
      representativeActivities,
      allMemberActivities
    });
  }

  return inputs;
}

async function embedMissingInBatches(
  db: Db,
  mlClient: MlClient,
  batchSize: number,
  onBatchProgress: (embeddedSoFar: number, totalMissing: number) => void
): Promise<Result<{ newlyEmbeddedCount: number; totalMissing: number }, Error>> {
  const missingRes = listActivitiesMissingEmbeddings(db);
  if (!missingRes.ok) {
    return err(new Error(missingRes.error.message));
  }

  const missing = missingRes.value;
  onBatchProgress(0, missing.length);
  if (missing.length === 0) {
    return ok({ newlyEmbeddedCount: 0, totalMissing: 0 });
  }

  let newlyEmbeddedCount = 0;
  for (let offset = 0; offset < missing.length; offset += batchSize) {
    const batch = missing.slice(offset, offset + batchSize);
    const texts = batch.map(formatActivityForEmbedding);

    const embedRes = await mlClient.embed({ texts, batchSize });
    if (!embedRes.ok) {
      return err(new Error(embedRes.error.message));
    }

    const entries = batch.map((row, idx) => {
      const vector = embedRes.value.embeddings[idx];
      if (vector === undefined) {
        throw new Error(`Missing embedding vector at batch index ${idx}`);
      }
      return { activityId: row.id, embedding: vector };
    });

    const saveRes = setActivityEmbeddings(db, entries);
    if (!saveRes.ok) {
      return err(new Error(saveRes.error.message));
    }

    newlyEmbeddedCount += saveRes.value;
    onBatchProgress(newlyEmbeddedCount, missing.length);
  }

  return ok({ newlyEmbeddedCount, totalMissing: missing.length });
}

async function executeAnalysisRun(
  runId: number,
  options: RunAnalysisOptions,
  deps: Required<AnalysisRunnerDependencies>
): Promise<Result<void, Error>> {
  const batchSize = options.embeddingBatchSize ?? DEFAULT_EMBEDDING_BATCH_SIZE;
  let progress: AnalysisProgress = {
    stage: "embedding",
    missingEmbeddingsTotal: 0,
    newlyEmbeddedCount: 0,
    eligibleActivitiesCount: 0,
    clustersCreated: 0,
    noiseCount: 0,
    opportunitiesRanked: 0,
    lowConfidence: false,
    lowConfidenceWarning: null
  };

  const syncProgress = (next: Partial<AnalysisProgress>): void => {
    progress = { ...progress, ...next };
    updateAnalysisRunParams(deps.db, runId, { progress });
  };

  syncProgress({ stage: "embedding" });

  // 1) Embed any activities missing embeddings in batches
  const embedOutcome = await embedMissingInBatches(
    deps.db,
    deps.mlClient,
    batchSize,
    (newlyEmbeddedCount, missingEmbeddingsTotal) => {
      syncProgress({ newlyEmbeddedCount, missingEmbeddingsTotal });
    }
  );
  if (!embedOutcome.ok) {
    return embedOutcome;
  }

  // 2) Load candidate-eligible activities (never touches activities in 'automated' clusters) & cluster
  syncProgress({ stage: "clustering" });
  const scope: AnalysisScopeFilter = {
    ...(options.teams !== undefined ? { teams: options.teams } : {}),
    ...(options.sources !== undefined ? { sources: options.sources } : {}),
    ...(options.githubKinds !== undefined ? { githubKinds: options.githubKinds } : {})
  };
  const eligibleRes = loadCandidateEligibleActivities(deps.db, scope);
  if (!eligibleRes.ok) {
    return err(new Error(eligibleRes.error.message));
  }

  const eligible = eligibleRes.value;
  const lowConfidence = eligible.length < LOW_CONFIDENCE_ACTIVITY_THRESHOLD;
  const lowConfidenceWarning = buildLowConfidenceWarning(eligible.length);

  // For smaller real-repo datasets (< 40 items), adaptively lower default min_cluster_size when unset
  // so small workflows do not vanish entirely into noise.
  const resolvedMinClusterSize =
    options.minClusterSize ??
    (eligible.length > 0 && eligible.length < LOW_CONFIDENCE_ACTIVITY_THRESHOLD
      ? Math.max(2, Math.min(4, Math.floor(eligible.length / 5)))
      : undefined);

  if (lowConfidence && eligible.length > 0) {
    deps.logger.warn(
      {
        runId,
        eligibleActivitiesCount: eligible.length,
        threshold: LOW_CONFIDENCE_ACTIVITY_THRESHOLD,
        resolvedMinClusterSize: resolvedMinClusterSize ?? 15
      },
      "Low-confidence analysis: fewer than 40 eligible activities"
    );
  }

  syncProgress({
    eligibleActivitiesCount: eligible.length,
    lowConfidence,
    lowConfidenceWarning,
    ...(options.distanceThreshold !== undefined
      ? { distanceThresholdUsed: options.distanceThreshold }
      : {}),
    ...(resolvedMinClusterSize !== undefined ? { minClusterSizeUsed: resolvedMinClusterSize } : {})
  });

  let discoveredGroups: readonly MlClusterGroup[] = [];
  let noiseCount = 0;

  if (eligible.length > 0) {
    const clusterRes = await deps.mlClient.cluster({
      ids: eligible.map((item) => item.activity.id),
      embeddings: eligible.map((item) => item.embedding),
      ...(options.distanceThreshold !== undefined
        ? { distanceThreshold: options.distanceThreshold }
        : {}),
      ...(resolvedMinClusterSize !== undefined ? { minClusterSize: resolvedMinClusterSize } : {})
    });
    if (!clusterRes.ok) {
      return err(new Error(clusterRes.error.message));
    }
    discoveredGroups = clusterRes.value.clusters;
    noiseCount = clusterRes.value.noise.length;
    syncProgress({
      distanceThresholdUsed: clusterRes.value.distanceThreshold,
      minClusterSizeUsed: clusterRes.value.minClusterSize
    });
  }

  // 3) Atomically replace previous 'candidate' clusters and save new cluster_id assignments
  syncProgress({ stage: "saving", noiseCount });
  const activityById = new Map<string, ActivityRow>(
    eligible.map((item) => [item.activity.id, item.activity])
  );
  const datasetWeeks = computeDatasetWeeks(eligible.map((item) => item.activity));
  const drafts = buildClusterDrafts(runId, discoveredGroups, activityById, datasetWeeks);

  const savedRes = replaceCandidateClustersTransactional(deps.db, drafts);
  if (!savedRes.ok) {
    return err(new Error(savedRes.error.message));
  }
  let currentClusters = savedRes.value;
  syncProgress({ clustersCreated: currentClusters.length });

  // 4) Call labeling step (LLM qualitative judgment; weeklyHours remains from real logs)
  syncProgress({ stage: "labeling" });
  if (currentClusters.length > 0) {
    const labelingInputs = buildLabelingInputs(currentClusters, discoveredGroups, activityById);
    const labelRes = await deps.labeler.labelClusters(labelingInputs);
    if (!labelRes.ok) {
      return labelRes;
    }
    const patchedRes = updateClusterLabels(deps.db, labelRes.value.patches);
    if (!patchedRes.ok) {
      return err(new Error(patchedRes.error.message));
    }
    currentClusters = patchedRes.value;
    updateAnalysisRunParams(deps.db, runId, {
      labeling: labelRes.value.details
    });
  }

  // 5) Call ranking step (pure normalized scoring from real timestamps & ease weights)
  syncProgress({ stage: "ranking" });
  let opportunitiesRanked = 0;
  if (currentClusters.length > 0) {
    const timestampsByClusterId = new Map<number, string[]>();
    for (let i = 0; i < currentClusters.length; i++) {
      const cluster = currentClusters[i];
      const group = discoveredGroups[i];
      if (cluster === undefined || group === undefined) continue;
      const memberTimestamps: string[] = [];
      for (const id of group.ids) {
        const act = activityById.get(id);
        if (act !== undefined) memberTimestamps.push(act.timestamp);
      }
      timestampsByClusterId.set(cluster.id, memberTimestamps);
    }

    const rankRes = await deps.ranker.rankClusters({
      clusters: currentClusters,
      datasetWeeks,
      timestampsByClusterId
    });
    if (!rankRes.ok) {
      return rankRes;
    }
    const savedOpps = upsertOpportunities(deps.db, rankRes.value);
    if (!savedOpps.ok) {
      return err(new Error(savedOpps.error.message));
    }
    opportunitiesRanked = savedOpps.value.length;
  }

  syncProgress({ stage: "completed", opportunitiesRanked });
  const completedRes = completeAnalysisRun(deps.db, runId);
  if (!completedRes.ok) {
    return err(new Error(completedRes.error.message));
  }

  return ok(undefined);
}

function markProgressFailed(db: Db, runId: number): void {
  const existing = updateAnalysisRunParams(db, runId, {});
  if (!existing.ok) {
    return;
  }
  const prevProgress = existing.value.params["progress"];
  const nextProgress =
    typeof prevProgress === "object" && prevProgress !== null && !Array.isArray(prevProgress)
      ? { ...(prevProgress as Record<string, unknown>), stage: "failed" }
      : { stage: "failed" };
  updateAnalysisRunParams(db, runId, { progress: nextProgress });
}

interface QueuedJob {
  readonly runId: number;
  readonly options: RunAnalysisOptions;
}

export function createAnalysisRunner(deps: AnalysisRunnerDependencies): AnalysisRunner {
  const fullDeps: Required<AnalysisRunnerDependencies> = {
    db: deps.db,
    mlClient: deps.mlClient,
    logger: deps.logger,
    labeler: deps.labeler ?? createStubClusterLabeler(),
    ranker: deps.ranker ?? createOpportunityRanker()
  };

  const queue: QueuedJob[] = [];
  let activeDrainPromise: Promise<void> | null = null;

  async function drainQueue(): Promise<void> {
    while (queue.length > 0) {
      const job = queue.shift();
      if (job === undefined) {
        continue;
      }

      try {
        const outcome = await executeAnalysisRun(job.runId, job.options, fullDeps);
        if (!outcome.ok) {
          deps.logger.error(
            { err: outcome.error, runId: job.runId },
            "Analysis pipeline run failed"
          );
          markProgressFailed(deps.db, job.runId);
          failAnalysisRun(deps.db, job.runId, outcome.error.message);
        }
      } catch (cause: unknown) {
        const message = cause instanceof Error ? cause.message : String(cause);
        deps.logger.error({ err: cause, runId: job.runId }, "Unhandled analysis pipeline crash");
        markProgressFailed(deps.db, job.runId);
        failAnalysisRun(deps.db, job.runId, message);
      }
    }
  }

  function scheduleDrain(): void {
    if (activeDrainPromise !== null) {
      return;
    }
    // Defer start by a microtask/tick so POST /api/v1/analysis/run returns 202 before heavy work
    activeDrainPromise = new Promise<void>((resolve) => {
      setImmediate(() => {
        void drainQueue().finally(() => {
          activeDrainPromise = null;
          if (queue.length > 0) {
            scheduleDrain();
          }
          resolve();
        });
      });
    });
  }

  return {
    enqueueRun(options: RunAnalysisOptions = {}): Result<AnalysisRun, AppError> {
      const initialProgress: AnalysisProgress = {
        stage: "queued",
        missingEmbeddingsTotal: 0,
        newlyEmbeddedCount: 0,
        eligibleActivitiesCount: 0,
        clustersCreated: 0,
        noiseCount: 0,
        opportunitiesRanked: 0,
        lowConfidence: false,
        lowConfidenceWarning: null
      };

      const created = createAnalysisRun(deps.db, {
        options,
        progress: initialProgress
      });
      if (!created.ok) {
        return err(repoErrorToAppError(created.error));
      }

      queue.push({ runId: created.value.id, options });
      scheduleDrain();
      return ok(created.value);
    },

    async onIdle(): Promise<void> {
      while (activeDrainPromise !== null || queue.length > 0) {
        if (activeDrainPromise !== null) {
          await activeDrainPromise;
        } else {
          await new Promise<void>((resolve) => {
            setImmediate(resolve);
          });
        }
      }
    }
  };
}

import type { Cluster, NewOpportunity } from "../db/models.js";
import { ok, type Result } from "../result.js";
import {
  clusterToScoringSubject,
  DEFAULT_SCORING_CONFIG,
  scoreAndRankOpportunities,
  type ScoringWeightsConfig
} from "./opportunity-scoring.js";

export interface OpportunityRankingInput {
  readonly clusters: readonly Cluster[];
  readonly datasetWeeks: number;
  readonly timestampsByClusterId?: ReadonlyMap<number, readonly string[]>;
}

export interface OpportunityRanker {
  rankClusters(input: OpportunityRankingInput): Promise<Result<readonly NewOpportunity[], Error>>;
}

export function createOpportunityRanker(
  config: ScoringWeightsConfig = DEFAULT_SCORING_CONFIG
): OpportunityRanker {
  return {
    async rankClusters(
      input: OpportunityRankingInput
    ): Promise<Result<readonly NewOpportunity[], Error>> {
      const subjects = input.clusters.map((cluster) =>
        clusterToScoringSubject(cluster, input.timestampsByClusterId?.get(cluster.id))
      );

      const scored = scoreAndRankOpportunities({
        subjects,
        observationWeeks: input.datasetWeeks,
        config
      });

      return ok(scored.map((item) => item.opportunity));
    }
  };
}

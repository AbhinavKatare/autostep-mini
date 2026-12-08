import type { Cluster, NewOpportunity } from "../db/models.js";

export type EaseScore = 1 | 2 | 3 | 4 | 5;
export type EaseWeights = Readonly<Record<EaseScore, number>>;

export interface ScoringWeightsConfig {
  readonly automationEfficiency: number;
  readonly easeWeights: EaseWeights;
  readonly frequencyScale: number;
  readonly avgMinutesScale: number;
}

export const DEFAULT_EASE_WEIGHTS: EaseWeights = {
  1: 0.2,
  2: 0.4,
  3: 0.6,
  4: 0.8,
  5: 1.0
};

export const DEFAULT_SCORING_CONFIG: ScoringWeightsConfig = {
  automationEfficiency: 0.8,
  easeWeights: DEFAULT_EASE_WEIGHTS,
  frequencyScale: 10,
  avgMinutesScale: 90
};

export interface ClusterScoringSubject {
  readonly clusterId: number;
  readonly taskCount: number;
  readonly totalMinutes: number;
  readonly easeScore: number;
  readonly timestamps?: readonly string[];
}

export interface OpportunityScoreBreakdown {
  readonly frequencyPerWeek: number;
  readonly normalizedFrequency: number;
  readonly frequencyDenominator: number;
  readonly avgMinutes: number;
  readonly normalizedAvgMinutes: number;
  readonly avgMinutesDenominator: number;
  readonly easeScore: number;
  readonly easeWeight: number;
  readonly automationEfficiency: number;
  readonly observationWeeks: number;
  readonly formula: string;
  readonly summaryReason: string;
}

export interface ScoredOpportunity {
  readonly opportunity: NewOpportunity;
  readonly breakdown: OpportunityScoreBreakdown;
}

const MS_PER_WEEK = 7 * 24 * 60 * 60 * 1000;

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function toUtcMondayMs(timestampMs: number): number {
  const date = new Date(timestampMs);
  const mondayBasedOffset = (date.getUTCDay() + 6) % 7;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - mondayBasedOffset);
}

/**
 * Computes the observation span in whole ISO weeks (minimum 1) from real activity timestamps.
 * Never returns < 1 so single-item or same-week clusters never divide by zero.
 */
export function computeObservationWeeksFromTimestamps(timestamps: readonly string[]): number {
  let minMonday = Number.POSITIVE_INFINITY;
  let maxMonday = Number.NEGATIVE_INFINITY;
  let validCount = 0;

  for (const raw of timestamps) {
    const ms = Date.parse(raw);
    if (Number.isNaN(ms)) {
      continue;
    }
    validCount += 1;
    const monday = toUtcMondayMs(ms);
    if (monday < minMonday) minMonday = monday;
    if (monday > maxMonday) maxMonday = monday;
  }

  if (validCount < 2 || !Number.isFinite(minMonday) || !Number.isFinite(maxMonday)) {
    return 1;
  }

  return Math.max(1, Math.floor((maxMonday - minMonday) / MS_PER_WEEK) + 1);
}

export function getEaseWeight(easeScore: number, easeWeights: EaseWeights): number {
  const clamped = Math.max(1, Math.min(5, Math.round(easeScore))) as EaseScore;
  return easeWeights[clamped];
}

export function normalizeMetric(value: number, denominator: number): number {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(denominator) || denominator <= 0) {
    return 0;
  }
  return Math.min(1, value / denominator);
}

function formatBreakdownReason(parts: {
  readonly frequencyPerWeek: number;
  readonly avgMinutes: number;
  readonly easeScore: number;
  readonly easeWeight: number;
  readonly estimatedWeeklySavingsHours: number;
  readonly automationEfficiency: number;
}): string {
  if (parts.frequencyPerWeek <= 0 || parts.avgMinutes <= 0) {
    return "No recurring activity volume observed (0 tasks/week).";
  }
  const pct = Math.round(parts.automationEfficiency * 100);
  return (
    `${parts.frequencyPerWeek} tasks/wk × ${parts.avgMinutes}m avg × ease ${parts.easeScore}/5 ` +
    `(weight ${parts.easeWeight}) → ~${parts.estimatedWeeklySavingsHours} hrs/wk saved at ${pct}% efficiency.`
  );
}

export function scoreAndRankOpportunities(params: {
  readonly subjects: readonly ClusterScoringSubject[];
  readonly observationWeeks?: number;
  readonly config?: ScoringWeightsConfig;
}): ScoredOpportunity[] {
  if (params.subjects.length === 0) {
    return [];
  }

  const config = params.config ?? DEFAULT_SCORING_CONFIG;
  const allTimestamps: string[] = [];
  for (const subject of params.subjects) {
    if (subject.timestamps !== undefined) {
      allTimestamps.push(...subject.timestamps);
    }
  }

  const observationWeeks =
    params.observationWeeks !== undefined && params.observationWeeks >= 1
      ? params.observationWeeks
      : computeObservationWeeksFromTimestamps(allTimestamps);

  const rawMetrics = params.subjects.map((subject) => {
    const safeTaskCount = Math.max(0, subject.taskCount);
    const safeTotalMinutes = Math.max(0, subject.totalMinutes);
    const frequencyPerWeek = safeTaskCount > 0 ? roundTo(safeTaskCount / observationWeeks, 4) : 0;
    const avgMinutes =
      safeTaskCount > 0 && safeTotalMinutes > 0 ? roundTo(safeTotalMinutes / safeTaskCount, 2) : 0;
    const easeWeight = getEaseWeight(subject.easeScore, config.easeWeights);
    const estimatedWeeklySavingsHours = roundTo(
      ((frequencyPerWeek * avgMinutes) / 60) * config.automationEfficiency,
      2
    );

    return {
      clusterId: subject.clusterId,
      easeScore: subject.easeScore,
      frequencyPerWeek,
      avgMinutes,
      easeWeight,
      estimatedWeeklySavingsHours
    };
  });

  const maxFreq = rawMetrics.reduce((m, item) => Math.max(m, item.frequencyPerWeek), 0);
  const maxAvgMin = rawMetrics.reduce((m, item) => Math.max(m, item.avgMinutes), 0);

  const frequencyDenominator = Math.max(config.frequencyScale, maxFreq);
  const avgMinutesDenominator = Math.max(config.avgMinutesScale, maxAvgMin);

  const scored = rawMetrics.map((item) => {
    const normalizedFrequency = roundTo(
      normalizeMetric(item.frequencyPerWeek, frequencyDenominator),
      4
    );
    const normalizedAvgMinutes = roundTo(
      normalizeMetric(item.avgMinutes, avgMinutesDenominator),
      4
    );
    const score = roundTo(normalizedFrequency * normalizedAvgMinutes * item.easeWeight, 4);

    const breakdown: OpportunityScoreBreakdown = {
      frequencyPerWeek: roundTo(item.frequencyPerWeek, 2),
      normalizedFrequency,
      frequencyDenominator: roundTo(frequencyDenominator, 2),
      avgMinutes: item.avgMinutes,
      normalizedAvgMinutes,
      avgMinutesDenominator: roundTo(avgMinutesDenominator, 2),
      easeScore: item.easeScore,
      easeWeight: item.easeWeight,
      automationEfficiency: config.automationEfficiency,
      observationWeeks,
      formula: "normalize(frequency_per_week) * normalize(avg_minutes) * ease_weight(ease_score)",
      summaryReason: formatBreakdownReason({
        frequencyPerWeek: roundTo(item.frequencyPerWeek, 2),
        avgMinutes: item.avgMinutes,
        easeScore: item.easeScore,
        easeWeight: item.easeWeight,
        estimatedWeeklySavingsHours: item.estimatedWeeklySavingsHours,
        automationEfficiency: config.automationEfficiency
      })
    };

    return {
      clusterId: item.clusterId,
      score,
      frequencyPerWeek: roundTo(item.frequencyPerWeek, 2),
      avgMinutes: item.avgMinutes,
      estimatedWeeklySavingsHours: item.estimatedWeeklySavingsHours,
      breakdown
    };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.estimatedWeeklySavingsHours !== a.estimatedWeeklySavingsHours) {
      return b.estimatedWeeklySavingsHours - a.estimatedWeeklySavingsHours;
    }
    return a.clusterId - b.clusterId;
  });

  return scored.map((item, idx) => ({
    opportunity: {
      clusterId: item.clusterId,
      score: item.score,
      rank: idx + 1,
      frequencyPerWeek: item.frequencyPerWeek,
      avgMinutes: item.avgMinutes,
      estimatedWeeklySavingsHours: item.estimatedWeeklySavingsHours
    },
    breakdown: item.breakdown
  }));
}

export function buildBreakdownFromPersistedCohort(params: {
  readonly target: {
    readonly frequencyPerWeek: number;
    readonly avgMinutes: number;
    readonly estimatedWeeklySavingsHours: number;
    readonly easeScore: number;
    readonly taskCount: number;
  };
  readonly cohort: readonly {
    readonly frequencyPerWeek: number;
    readonly avgMinutes: number;
  }[];
  readonly config?: ScoringWeightsConfig;
}): OpportunityScoreBreakdown {
  const config = params.config ?? DEFAULT_SCORING_CONFIG;
  const maxFreq = params.cohort.reduce((m, item) => Math.max(m, item.frequencyPerWeek), 0);
  const maxAvgMin = params.cohort.reduce((m, item) => Math.max(m, item.avgMinutes), 0);
  const frequencyDenominator = Math.max(config.frequencyScale, maxFreq);
  const avgMinutesDenominator = Math.max(config.avgMinutesScale, maxAvgMin);

  const normalizedFrequency = roundTo(
    normalizeMetric(params.target.frequencyPerWeek, frequencyDenominator),
    4
  );
  const normalizedAvgMinutes = roundTo(
    normalizeMetric(params.target.avgMinutes, avgMinutesDenominator),
    4
  );
  const easeWeight = getEaseWeight(params.target.easeScore, config.easeWeights);

  const observationWeeks =
    params.target.frequencyPerWeek > 0 && params.target.taskCount > 0
      ? Math.max(1, Math.round(params.target.taskCount / params.target.frequencyPerWeek))
      : 1;

  return {
    frequencyPerWeek: params.target.frequencyPerWeek,
    normalizedFrequency,
    frequencyDenominator: roundTo(frequencyDenominator, 2),
    avgMinutes: params.target.avgMinutes,
    normalizedAvgMinutes,
    avgMinutesDenominator: roundTo(avgMinutesDenominator, 2),
    easeScore: params.target.easeScore,
    easeWeight,
    automationEfficiency: config.automationEfficiency,
    observationWeeks,
    formula: "normalize(frequency_per_week) * normalize(avg_minutes) * ease_weight(ease_score)",
    summaryReason: formatBreakdownReason({
      frequencyPerWeek: params.target.frequencyPerWeek,
      avgMinutes: params.target.avgMinutes,
      easeScore: params.target.easeScore,
      easeWeight,
      estimatedWeeklySavingsHours: params.target.estimatedWeeklySavingsHours,
      automationEfficiency: config.automationEfficiency
    })
  };
}

export function clusterToScoringSubject(
  cluster: Cluster,
  timestamps?: readonly string[]
): ClusterScoringSubject {
  return {
    clusterId: cluster.id,
    taskCount: cluster.taskCount,
    totalMinutes: cluster.totalMinutes,
    easeScore: cluster.easeScore,
    ...(timestamps !== undefined ? { timestamps } : {})
  };
}

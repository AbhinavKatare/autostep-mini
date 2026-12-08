import { describe, expect, it } from "vitest";
import type { MlClient } from "../clients/ml-client.js";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { insertActivities } from "../db/repositories/activities.repo.js";
import { createAnalysisRun } from "../db/repositories/analysis-runs.repo.js";
import { insertClusters } from "../db/repositories/clusters.repo.js";
import { setActivityEmbeddings } from "../db/repositories/embeddings.js";
import { upsertOpportunities } from "../db/repositories/opportunities.repo.js";
import { createTestDb, makeActivity } from "../db/repositories/__tests__/helpers.js";
import { err, ok } from "../result.js";
import { buildServer } from "../server.js";
import {
  computeObservationWeeksFromTimestamps,
  DEFAULT_SCORING_CONFIG,
  scoreAndRankOpportunities
} from "../services/opportunity-scoring.js";

describe("opportunity scoring (pure)", () => {
  it("computes frequency from real timestamps, estimated weekly savings at 80% efficiency, and exact normalized score", () => {
    const weeks = computeObservationWeeksFromTimestamps([
      "2026-09-07T09:00:00.000Z", // Monday week 1
      "2026-11-27T17:00:00.000Z" // Friday week 12
    ]);
    expect(weeks).toBe(12);

    const results = scoreAndRankOpportunities({
      subjects: [
        {
          clusterId: 1,
          taskCount: 60,
          totalMinutes: 3600, // 60 min avg -> 5 tasks/wk * 60m = 5 hrs/wk -> 4.0 hrs saved @ 80%
          easeScore: 5, // weight 1.0
          timestamps: ["2026-09-07T09:00:00.000Z", "2026-11-27T17:00:00.000Z"]
        },
        {
          clusterId: 2,
          taskCount: 30,
          totalMinutes: 900, // 30 min avg -> 2.5 tasks/wk * 30m = 1.25 hrs/wk -> 1.0 hrs saved @ 80%
          easeScore: 3 // weight 0.6
        }
      ]
    });

    expect(results.length).toBe(2);
    const first = results[0];
    const second = results[1];
    expect(first?.opportunity.clusterId).toBe(1);
    expect(first?.opportunity.rank).toBe(1);
    expect(first?.opportunity.frequencyPerWeek).toBe(5);
    expect(first?.opportunity.avgMinutes).toBe(60);
    expect(first?.opportunity.estimatedWeeklySavingsHours).toBe(4);
    // normalize(5 / 10) = 0.5; normalize(60 / 90) = 0.6667; 0.5 * 0.6667 * 1.0 = 0.3334
    expect(first?.breakdown.normalizedFrequency).toBe(0.5);
    expect(first?.breakdown.normalizedAvgMinutes).toBe(0.6667);
    expect(first?.breakdown.easeWeight).toBe(1.0);
    expect(first?.opportunity.score).toBe(0.3334);
    expect(first?.breakdown.automationEfficiency).toBe(0.8);

    expect(second?.opportunity.clusterId).toBe(2);
    expect(second?.opportunity.rank).toBe(2);
    expect(second?.opportunity.frequencyPerWeek).toBe(2.5);
    expect(second?.opportunity.avgMinutes).toBe(30);
    expect(second?.opportunity.estimatedWeeklySavingsHours).toBe(1);
    expect(second?.breakdown.easeWeight).toBe(0.6);
    expect(second?.opportunity.score).toBeCloseTo(0.25 * (1 / 3) * 0.6, 4);
  });

  it("handles edge cases: empty subjects, zero frequency, and single-item clusters without NaN/Infinity", () => {
    expect(scoreAndRankOpportunities({ subjects: [] })).toEqual([]);

    // Single-item cluster with only 1 timestamp -> observationWeeks defaults safely to 1
    expect(computeObservationWeeksFromTimestamps(["2026-09-07T09:00:00.000Z"])).toBe(1);
    expect(computeObservationWeeksFromTimestamps([])).toBe(1);

    const results = scoreAndRankOpportunities({
      subjects: [
        {
          clusterId: 10,
          taskCount: 0,
          totalMinutes: 0,
          easeScore: 5
        },
        {
          clusterId: 11,
          taskCount: 1,
          totalMinutes: 45,
          easeScore: 4,
          timestamps: ["2026-09-07T10:00:00.000Z"]
        }
      ]
    });

    expect(results.length).toBe(2);
    expect(results[0]?.opportunity.clusterId).toBe(11);
    expect(results[0]?.opportunity.rank).toBe(1);
    expect(Number.isFinite(results[0]?.opportunity.score)).toBe(true);
    expect(results[0]?.opportunity.frequencyPerWeek).toBe(1);
    expect(results[0]?.opportunity.avgMinutes).toBe(45);
    expect(results[0]?.opportunity.estimatedWeeklySavingsHours).toBe(0.6);

    expect(results[1]?.opportunity.clusterId).toBe(10);
    expect(results[1]?.opportunity.rank).toBe(2);
    expect(results[1]?.opportunity.frequencyPerWeek).toBe(0);
    expect(results[1]?.opportunity.avgMinutes).toBe(0);
    expect(results[1]?.opportunity.estimatedWeeklySavingsHours).toBe(0);
    expect(results[1]?.opportunity.score).toBe(0);
  });

  it("supports configurable weights and automation_efficiency via loadConfig()", () => {
    const cfgRes = loadConfig({
      NODE_ENV: "test",
      AUTOMATION_EFFICIENCY: "0.5",
      SCORING_FREQUENCY_SCALE: "20",
      SCORING_AVG_MINUTES_SCALE: "60",
      SCORING_EASE_WEIGHTS: "0.1,0.2,0.5,0.9,1.5"
    });
    expect(cfgRes.ok).toBe(true);
    if (!cfgRes.ok) return;

    const scored = scoreAndRankOpportunities({
      subjects: [
        {
          clusterId: 1,
          taskCount: 10,
          totalMinutes: 600,
          easeScore: 5
        }
      ],
      observationWeeks: 1,
      config: cfgRes.value.scoring
    });

    // freq=10/20=0.5, avgMin=60/60=1.0, easeWeight(5)=1.5 -> score=0.75
    expect(scored[0]?.opportunity.score).toBe(0.75);
    // 10 * 60m = 10h/wk * 0.5 efficiency = 5.0h
    expect(scored[0]?.opportunity.estimatedWeeklySavingsHours).toBe(5);
    expect(DEFAULT_SCORING_CONFIG.automationEfficiency).toBe(0.8);
  });

  it("clamps normalized components to 1.0, ignores invalid timestamps, and breaks ties deterministically", () => {
    expect(
      computeObservationWeeksFromTimestamps([
        "not-a-date",
        "2026-09-07T09:00:00.000Z",
        "bad-timestamp",
        "2026-09-21T09:00:00.000Z"
      ])
    ).toBe(3);

    const scored = scoreAndRankOpportunities({
      subjects: [
        {
          clusterId: 2,
          taskCount: 100, // 100/wk >> scale 10 -> normalizedFrequency clamped to 1.0
          totalMinutes: 20_000, // 200m >> scale 90 -> normalizedAvgMinutes clamped to 1.0
          easeScore: 5 // weight 1.0 -> score = 1.0
        },
        {
          clusterId: 1,
          taskCount: 100,
          totalMinutes: 20_000,
          easeScore: 5
        }
      ],
      observationWeeks: 1,
      config: DEFAULT_SCORING_CONFIG
    });

    expect(scored[0]?.breakdown.normalizedFrequency).toBe(1);
    expect(scored[0]?.breakdown.normalizedAvgMinutes).toBe(1);
    expect(scored[0]?.opportunity.score).toBe(1);
    // Tie-breaking by lower clusterId ascending
    expect(scored.map((s) => s.opportunity.clusterId)).toEqual([1, 2]);
  });
});

describe("GET /api/v1/opportunities endpoints", () => {
  it("returns sorted opportunities with score_breakdown and supports /:id detail + error handling", async () => {
    const dbClient: DatabaseClient = createTestDb();
    const cfg = loadConfig({ NODE_ENV: "test" });
    if (!cfg.ok) throw new Error(cfg.error);

    const serverRes = await buildServer({ config: cfg.value, dbClient });
    if (!serverRes.ok) throw serverRes.error;
    const app = serverRes.value;

    try {
      const runRes = createAnalysisRun(dbClient.db, {});
      if (!runRes.ok) throw new Error(runRes.error.message);

      const clustersRes = insertClusters(dbClient.db, [
        {
          label: "Weekly sales report formatting",
          summary: "Manual pivot formatting across regional tabs",
          taskCount: 60,
          totalMinutes: 3600,
          weeklyHours: 5.0,
          easeScore: 5,
          rationale: "Deterministic sheet formatting",
          status: "candidate",
          analysisRunId: runRes.value.id
        },
        {
          label: "Chasing approvals on Slack",
          summary: "Manual manager follow-ups in #finance",
          taskCount: 60,
          totalMinutes: 1200,
          weeklyHours: 1.67,
          easeScore: 3,
          rationale: "Needs Slack reminder bot",
          status: "automated",
          analysisRunId: runRes.value.id
        }
      ]);
      if (!clustersRes.ok) throw new Error(clustersRes.error.message);
      const [salesCluster, slackCluster] = clustersRes.value;
      if (!salesCluster || !slackCluster) throw new Error("Missing seeded clusters");

      insertActivities(dbClient.db, [
        makeActivity({
          id: "act_0001",
          clusterId: salesCluster.id,
          title: "Weekly sales report formatting"
        }),
        makeActivity({
          id: "act_0002",
          clusterId: salesCluster.id,
          title: "Format sales numbers"
        })
      ]);

      const scored = scoreAndRankOpportunities({
        subjects: [
          {
            clusterId: salesCluster.id,
            taskCount: salesCluster.taskCount,
            totalMinutes: salesCluster.totalMinutes,
            easeScore: salesCluster.easeScore
          },
          {
            clusterId: slackCluster.id,
            taskCount: slackCluster.taskCount,
            totalMinutes: slackCluster.totalMinutes,
            easeScore: slackCluster.easeScore
          }
        ],
        observationWeeks: 12,
        config: cfg.value.scoring
      });

      const savedOpps = upsertOpportunities(
        dbClient.db,
        scored.map((s) => s.opportunity)
      );
      if (!savedOpps.ok) throw new Error(savedOpps.error.message);

      // List all opportunities sorted by score desc / rank asc
      const listRes = await app.inject({
        method: "GET",
        url: "/api/v1/opportunities"
      });
      expect(listRes.statusCode).toBe(200);
      const listBody = listRes.json() as {
        total: number;
        items: {
          id: number;
          rank: number;
          score: number;
          score_breakdown: {
            frequency_per_week: number;
            normalized_frequency: number;
            avg_minutes: number;
            normalized_avg_minutes: number;
            ease_weight: number;
            formula: string;
            summary_reason: string;
          };
          cluster: { label: string; status: string };
        }[];
      };
      expect(listBody.total).toBe(2);
      expect(listBody.items.map((i) => i.rank)).toEqual([1, 2]);
      expect(listBody.items[0]?.cluster.label).toBe("Weekly sales report formatting");
      expect(listBody.items[0]?.score_breakdown.formula).toContain("ease_weight");
      expect(listBody.items[0]?.score_breakdown.summary_reason).toContain("80%");
      expect(listBody.items[0]).toMatchObject({
        tools_involved: ["Google Sheets"],
        teams: ["Sales"],
        weekly_frequency: [{ week_start: "2026-09-07", count: 2 }],
        ease_rationale: "Deterministic sheet formatting"
      });

      // Filter by status=automated
      const automatedOnly = await app.inject({
        method: "GET",
        url: "/api/v1/opportunities?status=automated"
      });
      expect(automatedOnly.statusCode).toBe(200);
      expect((automatedOnly.json() as { total: number }).total).toBe(1);

      // Get by ID
      const topId = listBody.items[0]?.id;
      const detailRes = await app.inject({
        method: "GET",
        url: `/api/v1/opportunities/${topId}`
      });
      expect(detailRes.statusCode).toBe(200);
      const detailBody = detailRes.json() as {
        id: number;
        score_breakdown: { ease_score: number };
        sample_activities: { id: string }[];
      };
      expect(detailBody.id).toBe(topId);
      expect(detailBody.score_breakdown.ease_score).toBe(5);
      expect(detailBody.sample_activities.map((a) => a.id)).toEqual(["act_0001", "act_0002"]);

      // 404 & 400
      const missing = await app.inject({ method: "GET", url: "/api/v1/opportunities/99999" });
      expect(missing.statusCode).toBe(404);
      expect(missing.json().error.code).toBe("NOT_FOUND");

      const badId = await app.inject({ method: "GET", url: "/api/v1/opportunities/abc" });
      expect(badId.statusCode).toBe(400);
      expect(badId.json().error.code).toBe("VALIDATION_ERROR");

      // Filter by team + limit
      const salesOnly = await app.inject({
        method: "GET",
        url: "/api/v1/opportunities?team=sales&limit=1"
      });
      expect(salesOnly.statusCode).toBe(200);
      expect((salesOnly.json() as { total: number }).total).toBe(1);
    } finally {
      await app.close();
      dbClient.sqlite.close();
    }
  });

  it("supports GET /api/v1/activities/similar over stored activity embeddings", async () => {
    const dbClient: DatabaseClient = createTestDb();
    const cfg = loadConfig({ NODE_ENV: "test" });
    if (!cfg.ok) throw new Error(cfg.error);

    const fakeMlClient: MlClient = {
      async embed() {
        return ok({
          embeddings: [new Float32Array([1, 0, 0])],
          model: "all-MiniLM-L6-v2",
          dimension: 3
        });
      },
      async cluster() {
        return err({ kind: "invalid_input", message: "unused" });
      }
    };

    const serverRes = await buildServer({ config: cfg.value, dbClient, mlClient: fakeMlClient });
    if (!serverRes.ok) throw serverRes.error;
    const app = serverRes.value;

    try {
      insertActivities(dbClient.db, [
        makeActivity({ id: "act_sim_1", title: "Weekly sales report", team: "Sales" }),
        makeActivity({ id: "act_sim_2", title: "Debug CI pipeline", team: "Engineering" })
      ]);
      setActivityEmbeddings(dbClient.db, [
        { activityId: "act_sim_1", embedding: new Float32Array([0.99, 0.1, 0]) },
        { activityId: "act_sim_2", embedding: new Float32Array([0, 1, 0]) }
      ]);

      const res = await app.inject({
        method: "GET",
        url: "/api/v1/activities/similar?query=weekly%20sales%20report&limit=2"
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        total: number;
        items: { activity_id: string; score: number }[];
      };
      expect(body.total).toBe(2);
      expect(body.items[0]?.activity_id).toBe("act_sim_1");
      expect(body.items[0]?.score).toBeGreaterThan(0.95);
    } finally {
      await app.close();
      dbClient.sqlite.close();
    }
  });
});

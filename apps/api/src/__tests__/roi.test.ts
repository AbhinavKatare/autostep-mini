import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import type { AutomationRun } from "../db/models.js";
import { insertActivities } from "../db/repositories/activities.repo.js";
import type { ActivityRow } from "../db/repositories/activities.repo.js";
import { completeAnalysisRun, createAnalysisRun } from "../db/repositories/analysis-runs.repo.js";
import { insertAutomationRun } from "../db/repositories/automation-runs.repo.js";
import { createAutomation } from "../db/repositories/automations.repo.js";
import { insertClusters } from "../db/repositories/clusters.repo.js";
import { listRoiSnapshots } from "../db/repositories/roi-snapshots.repo.js";
import { createTestDb, makeActivity } from "../db/repositories/__tests__/helpers.js";
import { buildServer } from "../server.js";
import {
  buildWeeklyRoiBuckets,
  computeClusterRoiMetrics,
  deployClusterAutomation
} from "../services/roi-calculator.js";

function makeActivityRow(overrides: Parameters<typeof makeActivity>[0]): ActivityRow {
  const base = makeActivity(overrides);
  return {
    id: base.id,
    timestamp: base.timestamp,
    team: base.team,
    person: base.person,
    toolSource: base.toolSource,
    title: base.title,
    description: base.description,
    minutesSpent: base.minutesSpent,
    minutesEstimated: base.minutesEstimated ?? false,
    clusterId: base.clusterId ?? null
  };
}

function makeAutomationRun(idx: number, overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: idx,
    automationId: 10,
    webhookEventId: idx,
    leadId: null,
    status: "executed",
    minutesSaved: 30,
    slackNotified: false,
    details: { duration_ms: 100 },
    ranAt: "2026-09-22T10:00:00.000Z",
    ...overrides
  };
}

describe("Measured ROI calculation engine (pure)", () => {
  it("computes runs/wk, hours_saved = runs * baseline_minutes / 60, success_rate, avg_processing_time_ms, annualized savings, ROI, and data_source", () => {
    const deployedAt = "2026-09-21T00:00:00.000Z";
    const runs: AutomationRun[] = [
      // Week 1 after: 2 executed (100ms, 200ms) + 1 failed (300ms)
      makeAutomationRun(1, { ranAt: "2026-09-22T10:00:00.000Z", details: { duration_ms: 100 } }),
      makeAutomationRun(2, { ranAt: "2026-09-24T10:00:00.000Z", details: { duration_ms: 200 } }),
      makeAutomationRun(3, {
        ranAt: "2026-09-25T10:00:00.000Z",
        status: "failed",
        minutesSaved: 0,
        details: { duration_ms: 300 }
      }),
      // Week 2 after: 2 executed (200ms, 200ms) + 1 dry run (ignored for savings/attempts)
      makeAutomationRun(4, { ranAt: "2026-09-29T10:00:00.000Z", details: { duration_ms: 200 } }),
      makeAutomationRun(5, { ranAt: "2026-10-01T10:00:00.000Z", details: { duration_ms: 200 } }),
      makeAutomationRun(6, {
        ranAt: "2026-10-02T10:00:00.000Z",
        minutesSaved: 0,
        details: { dry_run: true, duration_ms: 5000 }
      })
    ];

    const buckets = buildWeeklyRoiBuckets({
      deployedAt,
      automationRuns: runs,
      activities: [
        // Week 1 before: 4h
        makeActivityRow({
          id: "act_b1",
          clusterId: 1,
          timestamp: "2026-09-07T09:00:00.000Z",
          minutesSpent: 240,
          minutesEstimated: false
        }),
        // Week 2 before: 4h
        makeActivityRow({
          id: "act_b2",
          clusterId: 1,
          timestamp: "2026-09-14T09:00:00.000Z",
          minutesSpent: 240,
          minutesEstimated: false
        }),
        // Week 3 after: 1 residual task = 1.0h
        makeActivityRow({
          id: "act_a1",
          clusterId: 1,
          timestamp: "2026-09-22T09:00:00.000Z",
          minutesSpent: 60,
          minutesEstimated: false
        })
      ]
    });

    // 4 executed runs across 2 weeks -> runsPerWeek = 2
    // baseline = 30m -> hoursSaved = 4 * 30 / 60 = 2.0h; weeklyHoursSaved = 2 * 30 / 60 = 1.0h/wk
    // successRate = 4 / (4 + 1) = 0.8; avgProcessingTimeMs = (100+200+300+200+200)/5 = 200ms
    // Before avg = 4.0h/wk, After avg (1 week w/ activity) = 1.0h/wk -> reductionPct = 75%
    // At hourlyRate = 100, buildHours = 10 -> buildCost = 1000
    // Annualized savings = 1.0 * 52 * 100 = 5200 -> ROI = 5200 / 1000 = 5.2
    const metrics = computeClusterRoiMetrics(
      buckets,
      { hourlyRate: 100, buildHours: 10 },
      {
        automationRuns: runs,
        deployedAt,
        baselineMinutesPerRun: 30,
        beforeActivitiesEstimated: false,
        afterActivitiesEstimated: false
      }
    );

    expect(metrics.executedRuns).toBe(4);
    expect(metrics.failedRuns).toBe(1);
    expect(metrics.runsPerWeek).toBe(2);
    expect(metrics.hoursSaved).toBe(2);
    expect(metrics.weeklyHoursSaved).toBe(1);
    expect(metrics.successRate).toBe(0.8);
    expect(metrics.avgProcessingTimeMs).toBe(200);
    expect(metrics.realizedValueSaved).toBe(200);
    expect(metrics.annualizedSavings).toBe(5200);
    expect(metrics.buildCost).toBe(1000);
    expect(metrics.roi).toBe(5.2);
    expect(metrics.hasEnoughAfterData).toBe(true);
    expect(metrics.reductionPct).toBe(75);
    expect(metrics.dataSources["runs_per_week"]).toBe("measured");
    expect(metrics.dataSources["success_rate"]).toBe("measured");
    expect(metrics.dataSources["avg_processing_time_ms"]).toBe("measured");
    expect(metrics.dataSources["before_weekly_hours"]).toBe("measured");
    expect(metrics.dataSources["hours_saved"]).toBe("estimated");
    expect(metrics.numbers["runs_per_week"]).toEqual({ value: 2, data_source: "measured" });
    expect(metrics.numbers["annualized_savings"]).toEqual({
      value: 5200,
      data_source: "estimated"
    });
  });

  it("reports 'Not enough data yet' for manual comparison while still realizing savings from runs", () => {
    const deployedAt = "2026-09-21T00:00:00.000Z";
    const runs = [
      makeAutomationRun(1, { ranAt: "2026-09-22T10:00:00.000Z", details: { duration_ms: 80 } }),
      makeAutomationRun(2, { ranAt: "2026-09-23T10:00:00.000Z", details: { duration_ms: 120 } })
    ];

    const buckets = buildWeeklyRoiBuckets({
      deployedAt,
      automationRuns: runs,
      activities: [
        makeActivityRow({
          id: "act_only_before",
          clusterId: 1,
          timestamp: "2026-09-07T09:00:00.000Z",
          minutesSpent: 180,
          minutesEstimated: true
        })
      ]
    });

    const metrics = computeClusterRoiMetrics(
      buckets,
      { hourlyRate: 75, buildHours: 8 },
      {
        automationRuns: runs,
        deployedAt,
        baselineMinutesPerRun: 15,
        beforeActivitiesEstimated: true,
        afterActivitiesEstimated: false
      }
    );

    expect(metrics.hasEnoughAfterData).toBe(false);
    expect(metrics.comparisonStatus).toBe("not_enough_data");
    expect(metrics.comparisonLabel).toBe("Not enough data yet");
    expect(metrics.reductionPct).toBe(0);
    // Realized savings from runs still computed: 2 * 15 / 60 = 0.5h * $75 = $37.50
    expect(metrics.executedRuns).toBe(2);
    expect(metrics.hoursSaved).toBe(0.5);
    expect(metrics.realizedValueSaved).toBe(37.5);
    expect(metrics.dataSources["before_weekly_hours"]).toBe("estimated");
  });
});

describe("/api/v1/roi and dev-gated illustrative simulator endpoints", () => {
  it("exposes GET /api/v1/roi/summary with confidence, measured/estimated provenance, and illustrative dev simulator", async () => {
    const dbClient: DatabaseClient = createTestDb();
    const cfg = loadConfig({
      NODE_ENV: "development",
      LOG_LEVEL: "silent",
      ROI_HOURLY_RATE: "80",
      ROI_BUILD_HOURS: "10"
    });
    if (!cfg.ok) throw new Error(cfg.error);

    const serverRes = await buildServer({ config: cfg.value, dbClient });
    if (!serverRes.ok) throw serverRes.error;
    const app = serverRes.value;

    try {
      const emptySummary = await app.inject({ method: "GET", url: "/api/v1/roi/summary" });
      expect(emptySummary.statusCode).toBe(200);
      expect(emptySummary.json()).toMatchObject({
        total_clusters_automated: 0,
        total_hours_saved: 0,
        portfolio_roi: 0,
        runs_per_week: 0,
        success_rate: 0,
        avg_processing_time_ms: null,
        confidence: {
          level: "none",
          comparison_status: "not_enough_data",
          comparison_label: "Not enough data yet"
        },
        config: { hourly_rate: 80, build_hours: 10 },
        clusters: []
      });

      const runRes = createAnalysisRun(dbClient.db, {});
      if (!runRes.ok) throw new Error(runRes.error.message);
      completeAnalysisRun(dbClient.db, runRes.value.id);

      const clusterRes = insertClusters(dbClient.db, [
        {
          label: "Weekly sales report formatting",
          summary: "Format regional pivot tables",
          taskCount: 15,
          totalMinutes: 900,
          weeklyHours: 5.0,
          easeScore: 5,
          rationale: "Deterministic sheet sync",
          status: "candidate",
          analysisRunId: runRes.value.id
        }
      ]);
      if (!clusterRes.ok || !clusterRes.value[0]) throw new Error("Expected cluster");
      const cluster = clusterRes.value[0];

      const baselineRows = [];
      const weekDates = ["2026-09-07", "2026-09-14", "2026-09-21"];
      let idx = 1;
      for (const weekDate of weekDates) {
        for (let k = 0; k < 5; k++) {
          baselineRows.push(
            makeActivity({
              id: `act_base_${idx++}`,
              clusterId: cluster.id,
              timestamp: `${weekDate}T10:00:00.000Z`,
              minutesSpent: 60
            })
          );
        }
      }
      insertActivities(dbClient.db, baselineRows);

      // In NODE_ENV=development, simulate-after-data works and is clearly labeled illustrative
      const simRes = await app.inject({
        method: "POST",
        url: "/api/v1/dev/simulate-after-data",
        payload: { cluster_id: cluster.id, weeks: 4, residual_ratio: 0.2 }
      });
      expect(simRes.statusCode).toBe(200);
      const simBody = simRes.json();
      expect(simBody.illustrative).toBe(true);
      expect(simBody.data_source).toBe("illustrative");
      expect(simBody.warning).toContain("Illustrative");
      expect(simBody.roi.metrics.automated_runs).toBe(16);
      expect(simBody.roi.metrics.runs_per_week).toBe(4);
      expect(simBody.roi.metrics.success_rate).toBe(1);
      expect(simBody.roi.metrics.avg_processing_time_ms).toBe(120);

      const snapshotsRes = listRoiSnapshots(dbClient.db, cluster.id);
      expect(snapshotsRes.ok).toBe(true);
      if (snapshotsRes.ok) {
        expect(snapshotsRes.value.length).toBe(7);
      }

      const summaryRes = await app.inject({ method: "GET", url: "/api/v1/roi/summary" });
      expect(summaryRes.statusCode).toBe(200);
      const summaryJson = summaryRes.json();
      expect(summaryJson.confidence.level).toBe("medium");
      expect(summaryJson.confidence.has_enough_after_data).toBe(true);
      expect(summaryJson.data_sources["total_automated_runs"]).toBe("measured");
      expect(summaryJson.data_sources["runs_per_week"]).toBe("measured");
      expect(summaryJson.data_sources["success_rate"]).toBe("measured");
      expect(summaryJson.data_sources["avg_processing_time_ms"]).toBe("measured");
      expect(summaryJson.data_sources["portfolio_roi"]).toBe("estimated");
      expect(summaryJson.numbers["runs_per_week"]).toEqual({ value: 4, data_source: "measured" });
    } finally {
      await app.close();
      dbClient.sqlite.close();
    }
  });

  it("drops POST /api/v1/dev/simulate-after-data from production and measures real automation_runs", async () => {
    const dbClient: DatabaseClient = createTestDb();
    const prodCfg = loadConfig({ NODE_ENV: "production", LOG_LEVEL: "silent" });
    if (!prodCfg.ok) throw new Error(prodCfg.error);

    const serverRes = await buildServer({ config: prodCfg.value, dbClient });
    if (!serverRes.ok) throw serverRes.error;
    const app = serverRes.value;

    try {
      // Dropped from production (404)
      const dropped = await app.inject({
        method: "POST",
        url: "/api/v1/dev/simulate-after-data",
        payload: {}
      });
      expect(dropped.statusCode).toBe(404);

      const run = createAnalysisRun(dbClient.db, {});
      if (!run.ok) throw new Error(run.error.message);
      const cls = insertClusters(dbClient.db, [
        {
          label: "GitHub issue triage",
          summary: "Classify and label opened issues",
          taskCount: 3,
          totalMinutes: 9,
          weeklyHours: 0.15,
          easeScore: 5,
          rationale: "Groq + GitHub labels",
          status: "candidate",
          analysisRunId: run.value.id
        }
      ]);
      if (!cls.ok || !cls.value[0]) throw new Error("Cluster seed failed");
      const clusterId = cls.value[0].id;

      const auto = createAutomation(dbClient.db, {
        clusterId,
        name: "Issue Auto-Triage",
        type: "github_issue_triage",
        config: { source: "github", minutes_saved_per_run: 3 },
        enabled: true
      });
      if (!auto.ok) throw new Error(auto.error.message);

      insertActivities(dbClient.db, [
        makeActivity({
          id: "act_gh_pre_1",
          clusterId,
          timestamp: "2026-09-07T10:00:00.000Z",
          minutesSpent: 3,
          minutesEstimated: true
        })
      ]);

      // Record 2 measured automation runs (0 post-deploy manual activities -> "Not enough data yet")
      insertAutomationRun(dbClient.db, {
        automationId: auto.value.id,
        webhookEventId: null,
        leadId: null,
        status: "executed",
        minutesSaved: 3,
        slackNotified: true,
        details: { duration_ms: 210, success: true },
        ranAt: "2026-09-15T10:00:00.000Z"
      });
      insertAutomationRun(dbClient.db, {
        automationId: auto.value.id,
        webhookEventId: null,
        leadId: null,
        status: "executed",
        minutesSaved: 3,
        slackNotified: true,
        details: { duration_ms: 290, success: true },
        ranAt: "2026-09-16T10:00:00.000Z"
      });

      const deployedReport = deployClusterAutomation(
        dbClient.db,
        auto.value.id,
        "2026-09-14T00:00:00.000Z",
        prodCfg.value.roi
      );
      expect(deployedReport.ok).toBe(true);
      if (deployedReport.ok) {
        expect(deployedReport.value.confidence.comparison_label).toBe("Not enough data yet");
        expect(deployedReport.value.metrics.automatedRuns).toBe(2);
        // 2 runs * 3m / 60 = 0.1h saved
        expect(deployedReport.value.metrics.hoursSaved).toBe(0.1);
        expect(deployedReport.value.metrics.avgProcessingTimeMs).toBe(250);
        expect(deployedReport.value.metrics.successRate).toBe(1);
      }

      const prodSummary = await app.inject({ method: "GET", url: "/api/v1/roi/summary" });
      expect(prodSummary.statusCode).toBe(200);
      expect(prodSummary.json().confidence.comparison_label).toBe("Not enough data yet");
      expect(prodSummary.json().total_hours_saved).toBe(0.1);
    } finally {
      await app.close();
      dbClient.sqlite.close();
    }
  });
});

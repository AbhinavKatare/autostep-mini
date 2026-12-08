import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseClient } from "../../client.js";
import { insertActivities } from "../activities.repo.js";
import { getWeeklyClusterStats } from "../aggregations.js";
import { createTestDb, makeActivity, seedRunAndClusters } from "./helpers.js";

describe("getWeeklyClusterStats", () => {
  let client: DatabaseClient;

  beforeEach(() => {
    client = createTestDb();
  });

  afterEach(() => {
    client.sqlite.close();
  });

  it("returns [] on an empty database", () => {
    const res = getWeeklyClusterStats(client.db);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toEqual([]);
    }
  });

  it("aggregates tasks and minutes per ISO week (Mon-Sun UTC) per cluster and orders deterministically", () => {
    const [c1, c2] = seedRunAndClusters(client.db, 2);
    if (c1 === undefined || c2 === undefined) {
      throw new Error("Expected 2 seeded clusters");
    }

    const insertRes = insertActivities(client.db, [
      // Week 2026-09-07 (Mon Sep 7 .. Sun Sep 13)
      makeActivity({
        id: "act_0001",
        clusterId: c1,
        timestamp: "2026-09-07T09:00:00.000Z",
        minutesSpent: 30
      }),
      // Sunday 23:59 belongs to week 2026-09-07
      makeActivity({
        id: "act_0002",
        clusterId: c1,
        timestamp: "2026-09-13T23:59:00.000Z",
        minutesSpent: 45
      }),
      // Monday 00:00 belongs to week 2026-09-14
      makeActivity({
        id: "act_0003",
        clusterId: c1,
        timestamp: "2026-09-14T00:00:00.000Z",
        minutesSpent: 20
      }),
      // Cluster 2 across two weeks
      makeActivity({
        id: "act_0004",
        clusterId: c2,
        timestamp: "2026-09-10T12:00:00.000Z",
        minutesSpent: 15
      }),
      makeActivity({
        id: "act_0005",
        clusterId: c2,
        timestamp: "2026-09-23T14:00:00.000Z",
        minutesSpent: 60
      }),
      // Unclustered noise
      makeActivity({
        id: "act_0006",
        clusterId: null,
        timestamp: "2026-09-08T11:00:00.000Z",
        minutesSpent: 50
      }),
      makeActivity({
        id: "act_0007",
        clusterId: null,
        timestamp: "2026-09-21T16:00:00.000Z",
        minutesSpent: 25
      })
    ]);
    expect(insertRes).toEqual({ ok: true, value: 7 });

    const statsRes = getWeeklyClusterStats(client.db);
    expect(statsRes).toEqual({
      ok: true,
      value: [
        { clusterId: c1, weekStart: "2026-09-07", taskCount: 2, totalMinutes: 75 },
        { clusterId: c1, weekStart: "2026-09-14", taskCount: 1, totalMinutes: 20 },
        { clusterId: c2, weekStart: "2026-09-07", taskCount: 1, totalMinutes: 15 },
        { clusterId: c2, weekStart: "2026-09-21", taskCount: 1, totalMinutes: 60 }
      ]
    });
  });

  it("supports clusterIds filter, includeUnclustered, and half-open date range", () => {
    const [c1, c2] = seedRunAndClusters(client.db, 2);
    if (c1 === undefined || c2 === undefined) {
      throw new Error("Expected 2 seeded clusters");
    }

    insertActivities(client.db, [
      makeActivity({
        id: "act_0001",
        clusterId: c1,
        timestamp: "2026-09-07T09:00:00.000Z",
        minutesSpent: 30
      }),
      makeActivity({
        id: "act_0002",
        clusterId: c1,
        timestamp: "2026-09-14T00:00:00.000Z",
        minutesSpent: 20
      }),
      makeActivity({
        id: "act_0003",
        clusterId: c2,
        timestamp: "2026-09-10T12:00:00.000Z",
        minutesSpent: 15
      }),
      makeActivity({
        id: "act_0004",
        clusterId: null,
        timestamp: "2026-09-08T11:00:00.000Z",
        minutesSpent: 50
      })
    ]);

    const filteredCluster = getWeeklyClusterStats(client.db, { clusterIds: [c2] });
    expect(filteredCluster).toEqual({
      ok: true,
      value: [{ clusterId: c2, weekStart: "2026-09-07", taskCount: 1, totalMinutes: 15 }]
    });

    const emptyClusterIds = getWeeklyClusterStats(client.db, { clusterIds: [] });
    expect(emptyClusterIds).toEqual({ ok: true, value: [] });

    // Range: from inclusive, to exclusive (excludes 2026-09-14T00:00:00.000Z)
    const ranged = getWeeklyClusterStats(client.db, {
      range: { from: "2026-09-07T09:00:00.000Z", to: "2026-09-14T00:00:00.000Z" }
    });
    expect(ranged).toEqual({
      ok: true,
      value: [
        { clusterId: c1, weekStart: "2026-09-07", taskCount: 1, totalMinutes: 30 },
        { clusterId: c2, weekStart: "2026-09-07", taskCount: 1, totalMinutes: 15 }
      ]
    });

    const withUnclustered = getWeeklyClusterStats(client.db, { includeUnclustered: true });
    expect(withUnclustered.ok).toBe(true);
    if (withUnclustered.ok) {
      expect(withUnclustered.value[0]).toEqual({
        clusterId: null,
        weekStart: "2026-09-07",
        taskCount: 1,
        totalMinutes: 50
      });
      expect(withUnclustered.value.length).toBe(4);
    }
  });

  it("returns invalid_input when date range is invalid", () => {
    const badStart = getWeeklyClusterStats(client.db, {
      range: { from: "not-a-date", to: "2026-09-14T00:00:00.000Z" }
    });
    expect(badStart.ok).toBe(false);
    if (!badStart.ok) {
      expect(badStart.error.kind).toBe("invalid_input");
    }

    const reversed = getWeeklyClusterStats(client.db, {
      range: { from: "2026-09-14T00:00:00.000Z", to: "2026-09-14T00:00:00.000Z" }
    });
    expect(reversed.ok).toBe(false);
    if (!reversed.ok) {
      expect(reversed.error.kind).toBe("invalid_input");
    }
  });
});

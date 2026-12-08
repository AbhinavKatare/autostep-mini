import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseClient } from "../../client.js";
import type { NewActivity } from "../../models.js";
import {
  countActivities,
  insertActivities,
  listActivitiesByCluster,
  listActivitiesByDateRange
} from "../activities.repo.js";
import { createTestDb, makeActivity, seedRunAndClusters } from "./helpers.js";

describe("activities repository", () => {
  let client: DatabaseClient;

  beforeEach(() => {
    client = createTestDb();
  });

  afterEach(() => {
    client.sqlite.close();
  });

  it("bulk inserts 450 rows across chunks in a single transaction", () => {
    const rows: NewActivity[] = [];
    for (let i = 1; i <= 450; i++) {
      const id = `act_${String(i).padStart(4, "0")}`;
      rows.push(makeActivity({ id }));
    }

    const res = insertActivities(client.db, rows);
    expect(res).toEqual({ ok: true, value: 450 });
    expect(countActivities(client.db)).toEqual({ ok: true, value: 450 });
  });

  it("rolls back entire batch on duplicate id when onConflict is error, and skips on ignore", () => {
    insertActivities(client.db, [makeActivity({ id: "act_0001" })]);

    const batchWithDup = [
      makeActivity({ id: "act_0002" }),
      makeActivity({ id: "act_0001" }),
      makeActivity({ id: "act_0003" })
    ];

    const failed = insertActivities(client.db, batchWithDup);
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error.kind).toBe("constraint");
    }
    expect(countActivities(client.db)).toEqual({ ok: true, value: 1 });

    const ignored = insertActivities(client.db, batchWithDup, { onConflict: "ignore" });
    expect(ignored).toEqual({ ok: true, value: 2 });
    expect(countActivities(client.db)).toEqual({ ok: true, value: 3 });
  });

  it("lists activities by cluster and date range without exposing embedding column", () => {
    const [c1, c2] = seedRunAndClusters(client.db, 2);
    if (c1 === undefined || c2 === undefined) {
      throw new Error("Expected 2 seeded clusters");
    }

    insertActivities(client.db, [
      makeActivity({
        id: "act_0001",
        clusterId: c1,
        timestamp: "2026-09-07T09:00:00.000Z",
        embedding: Buffer.from(new Float32Array([1, 2, 3]).buffer)
      }),
      makeActivity({
        id: "act_0002",
        clusterId: c1,
        timestamp: "2026-09-10T09:00:00.000Z"
      }),
      makeActivity({
        id: "act_0003",
        clusterId: c2,
        timestamp: "2026-09-10T09:00:00.000Z"
      })
    ]);

    const byCluster = listActivitiesByCluster(client.db, c1);
    expect(byCluster.ok).toBe(true);
    if (byCluster.ok) {
      expect(byCluster.value.map((r) => r.id)).toEqual(["act_0001", "act_0002"]);
      for (const row of byCluster.value) {
        expect("embedding" in row).toBe(false);
      }
    }

    const byRange = listActivitiesByDateRange(client.db, {
      from: "2026-09-08T00:00:00.000Z",
      to: "2026-09-11T00:00:00.000Z"
    });
    expect(byRange.ok).toBe(true);
    if (byRange.ok) {
      expect(byRange.value.map((r) => r.id)).toEqual(["act_0002", "act_0003"]);
      for (const row of byRange.value) {
        expect("embedding" in row).toBe(false);
      }
    }
  });
});

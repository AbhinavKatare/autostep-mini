import { openDatabase, type DatabaseClient, type Db } from "../../client.js";
import { applyMigrations } from "../../migrator.js";
import type { NewActivity, NewCluster } from "../../models.js";
import { createAnalysisRun } from "../analysis-runs.repo.js";
import { insertClusters } from "../clusters.repo.js";

export function createTestDb(): DatabaseClient {
  const clientRes = openDatabase(":memory:");
  if (!clientRes.ok) {
    throw clientRes.error;
  }

  const migrationRes = applyMigrations(clientRes.value.db);
  if (!migrationRes.ok) {
    clientRes.value.sqlite.close();
    throw migrationRes.error;
  }

  return clientRes.value;
}

export function makeActivity(
  overrides: Partial<NewActivity> & { readonly id: string }
): NewActivity {
  return {
    timestamp: "2026-09-07T10:00:00.000Z",
    team: "Sales",
    person: "Maya Patel",
    toolSource: "Google Sheets",
    title: `Activity ${overrides.id}`,
    description: `Description for ${overrides.id}`,
    minutesSpent: 30,
    ...overrides
  };
}

export function seedRunAndClusters(db: Db, count: number): number[] {
  const runRes = createAnalysisRun(db, { test: true });
  if (!runRes.ok) {
    throw new Error(runRes.error.message);
  }

  const clusterRows: NewCluster[] = [];
  for (let i = 0; i < count; i++) {
    clusterRows.push({
      label: `Cluster ${i + 1}`,
      summary: `Summary ${i + 1}`,
      taskCount: 0,
      totalMinutes: 0,
      weeklyHours: 0,
      easeScore: 3,
      rationale: `Rationale ${i + 1}`,
      status: "candidate",
      analysisRunId: runRes.value.id
    });
  }

  const insertedRes = insertClusters(db, clusterRows);
  if (!insertedRes.ok) {
    throw new Error(insertedRes.error.message);
  }

  return insertedRes.value.map((cluster) => cluster.id);
}

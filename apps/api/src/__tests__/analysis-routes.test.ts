import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MlClient, MlClusterInput, MlEmbedInput } from "../clients/ml-client.js";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { createAutomation } from "../db/repositories/automations.repo.js";
import { getCluster, updateClusterStatus } from "../db/repositories/clusters.repo.js";
import { insertActivities, listActivitiesByCluster } from "../db/repositories/activities.repo.js";
import { listOpportunitiesByRun } from "../db/repositories/opportunities.repo.js";
import { makeActivity, createTestDb } from "../db/repositories/__tests__/helpers.js";
import { clusters } from "../db/schema.js";
import { err, ok } from "../result.js";
import { buildServer } from "../server.js";

function vectorForTitle(title: string): Float32Array {
  const lower = title.toLowerCase();
  if (lower.includes("sales")) {
    return new Float32Array([1, 0, 0]);
  }
  if (lower.includes("approval")) {
    return new Float32Array([0, 1, 0]);
  }
  return new Float32Array([0, 0, 1]);
}

describe("/api/v1/analysis pipeline & idempotency", () => {
  let dbClient: DatabaseClient;
  let app: FastifyInstance;
  let embedCalls: MlEmbedInput[];
  let clusterCalls: MlClusterInput[];
  let shouldFailCluster: boolean;

  beforeEach(async () => {
    dbClient = createTestDb();
    embedCalls = [];
    clusterCalls = [];
    shouldFailCluster = false;

    const fakeMlClient: MlClient = {
      async embed(input) {
        embedCalls.push(input);
        return ok({
          embeddings: input.texts.map(vectorForTitle),
          model: "all-MiniLM-L6-v2",
          dimension: 3
        });
      },
      async cluster(input) {
        clusterCalls.push(input);
        if (shouldFailCluster) {
          return err({
            kind: "http_error",
            statusCode: 503,
            message: "Simulated ML cluster outage"
          });
        }

        const salesIds: string[] = [];
        const approvalIds: string[] = [];
        const noiseIds: string[] = [];

        for (let i = 0; i < input.ids.length; i++) {
          const id = input.ids[i];
          const vec = input.embeddings[i];
          if (id === undefined || vec === undefined) continue;
          if ((vec[0] ?? 0) > 0.8) {
            salesIds.push(id);
          } else if ((vec[1] ?? 0) > 0.8) {
            approvalIds.push(id);
          } else {
            noiseIds.push(id);
          }
        }

        const groups = [];
        let cid = 0;
        if (salesIds.length >= 2) {
          groups.push({
            clusterId: cid++,
            size: salesIds.length,
            ids: salesIds,
            representativeIds: salesIds.slice(0, 5)
          });
        } else {
          noiseIds.push(...salesIds);
        }
        if (approvalIds.length >= 2) {
          groups.push({
            clusterId: cid++,
            size: approvalIds.length,
            ids: approvalIds,
            representativeIds: approvalIds.slice(0, 5)
          });
        } else {
          noiseIds.push(...approvalIds);
        }

        return ok({
          clusters: groups,
          noise: noiseIds,
          distanceThreshold: input.distanceThreshold ?? 0.58,
          minClusterSize: input.minClusterSize ?? 2
        });
      }
    };

    const cfg = loadConfig({ NODE_ENV: "test" });
    if (!cfg.ok) {
      throw new Error(cfg.error);
    }

    const built = await buildServer({
      config: cfg.value,
      dbClient,
      mlClient: fakeMlClient
    });
    if (!built.ok) {
      throw built.error;
    }
    app = built.value;
  });

  afterEach(async () => {
    await app.close();
    dbClient.sqlite.close();
  });

  it("runs batched embedding, clustering, saving, labeling, and ranking in background and preserves automated clusters on re-run", async () => {
    insertActivities(dbClient.db, [
      makeActivity({ id: "act_0001", title: "Weekly sales report formatting", minutesSpent: 60 }),
      makeActivity({ id: "act_0002", title: "Format weekly sales numbers", minutesSpent: 60 }),
      makeActivity({ id: "act_0003", title: "Sales report pivot cleanup", minutesSpent: 60 }),
      makeActivity({ id: "act_0004", title: "Chasing approvals on Slack", minutesSpent: 20 }),
      makeActivity({ id: "act_0005", title: "Slack approval reminder", minutesSpent: 20 }),
      makeActivity({ id: "act_0006", title: "Follow up on pending approval", minutesSpent: 20 }),
      makeActivity({ id: "act_0007", title: "Plan Q4 team offsite", minutesSpent: 90 })
    ]);

    // Enqueue Run #1 with batch size 3 -> 3 embed batches (3 + 3 + 1)
    const trigger1 = await app.inject({
      method: "POST",
      url: "/api/v1/analysis/run",
      payload: { embedding_batch_size: 3, min_cluster_size: 2 }
    });
    expect(trigger1.statusCode).toBe(202);
    const queuedRun1 = trigger1.json() as {
      id: number;
      status: string;
      params: { progress: { stage: string } };
    };
    expect(queuedRun1.status).toBe("running");
    expect(queuedRun1.params.progress.stage).toBe("queued");

    await app.analysisRunner.onIdle();

    // Poll Run #1 status
    const poll1 = await app.inject({
      method: "GET",
      url: `/api/v1/analysis/runs/${queuedRun1.id}`
    });
    expect(poll1.statusCode).toBe(200);
    const completedRun1 = poll1.json() as {
      id: number;
      status: string;
      finished_at: string | null;
      params: {
        progress: {
          stage: string;
          newlyEmbeddedCount: number;
          clustersCreated: number;
          noiseCount: number;
          opportunitiesRanked: number;
        };
      };
    };
    expect(completedRun1.status).toBe("completed");
    expect(completedRun1.finished_at).not.toBeNull();
    expect(completedRun1.params.progress).toMatchObject({
      stage: "completed",
      newlyEmbeddedCount: 7,
      clustersCreated: 2,
      noiseCount: 1,
      opportunitiesRanked: 2
    });
    expect(embedCalls.map((c) => c.texts.length)).toEqual([3, 3, 1]);

    // Verify ranked opportunities exist for Run #1
    const opps1 = listOpportunitiesByRun(dbClient.db, queuedRun1.id);
    expect(opps1.ok).toBe(true);
    if (!opps1.ok) throw new Error(opps1.error.message);
    expect(opps1.value.map((o) => o.opportunity.rank)).toEqual([1, 2]);

    // Promote the Sales cluster (rank 1, higher minutes) to 'automated' + attach automation
    const salesClusterId = opps1.value[0]?.cluster.id;
    const oldApprovalClusterId = opps1.value[1]?.cluster.id;
    if (salesClusterId === undefined || oldApprovalClusterId === undefined) {
      throw new Error("Expected 2 clusters");
    }

    const promoted = updateClusterStatus(dbClient.db, salesClusterId, "automated");
    expect(promoted.ok).toBe(true);
    const autoCreated = createAutomation(dbClient.db, {
      clusterId: salesClusterId,
      name: "Sales Report Formatter Bot",
      type: "scheduled_script",
      config: { cron: "0 8 * * 1" },
      enabled: true
    });
    expect(autoCreated.ok).toBe(true);

    // Insert 1 brand-new unembedded approval activity before Run #2
    insertActivities(dbClient.db, [
      makeActivity({ id: "act_0008", title: "Bump Slack approval thread", minutesSpent: 25 })
    ]);

    embedCalls = [];
    clusterCalls = [];

    // Trigger Run #2
    const trigger2 = await app.inject({
      method: "POST",
      url: "/api/v1/analysis/run",
      payload: { min_cluster_size: 2 }
    });
    expect(trigger2.statusCode).toBe(202);
    const run2Id = (trigger2.json() as { id: number }).id;

    await app.analysisRunner.onIdle();

    const poll2 = await app.inject({
      method: "GET",
      url: `/api/v1/analysis/runs/${run2Id}`
    });
    expect(poll2.statusCode).toBe(200);
    expect(poll2.json().status).toBe("completed");

    // Only the 1 new activity was embedded!
    expect(embedCalls.length).toBe(1);
    expect(embedCalls[0]?.texts.length).toBe(1);

    // Automated cluster's 3 activities (act_0001..act_0003) were NOT sent to candidate clustering!
    expect(clusterCalls.length).toBe(1);
    expect(clusterCalls[0]?.ids).toEqual([
      "act_0004",
      "act_0005",
      "act_0006",
      "act_0007",
      "act_0008"
    ]);

    // Automated cluster and its 3 activities remain 100% untouched
    const automatedClusterAfter = getCluster(dbClient.db, salesClusterId);
    expect(automatedClusterAfter.ok).toBe(true);
    if (automatedClusterAfter.ok) {
      expect(automatedClusterAfter.value.status).toBe("automated");
    }
    const salesMembersAfter = listActivitiesByCluster(dbClient.db, salesClusterId);
    expect(salesMembersAfter.ok).toBe(true);
    if (salesMembersAfter.ok) {
      expect(salesMembersAfter.value.map((a) => a.id)).toEqual([
        "act_0001",
        "act_0002",
        "act_0003"
      ]);
    }

    // Old candidate cluster was replaced by the new 4-task candidate cluster
    expect(getCluster(dbClient.db, oldApprovalClusterId).ok).toBe(false);
    const candidateClusters = dbClient.db
      .select()
      .from(clusters)
      .where(eq(clusters.status, "candidate"))
      .all();
    expect(candidateClusters.length).toBe(1);
    expect(candidateClusters[0]?.taskCount).toBe(4);
  });

  it("marks analysis_run as failed and preserves existing candidate clusters when ML clustering fails", async () => {
    insertActivities(dbClient.db, [
      makeActivity({ id: "act_0001", title: "Weekly sales report", minutesSpent: 45 }),
      makeActivity({ id: "act_0002", title: "Sales report cleanup", minutesSpent: 45 })
    ]);

    // Successful Run #1 creates 1 candidate cluster
    const okTrigger = await app.inject({
      method: "POST",
      url: "/api/v1/analysis/run",
      payload: { min_cluster_size: 2 }
    });
    expect(okTrigger.statusCode).toBe(202);
    await app.analysisRunner.onIdle();

    const beforeFailureClusters = dbClient.db.select().from(clusters).all();
    expect(beforeFailureClusters.length).toBe(1);

    // Failing Run #2
    shouldFailCluster = true;
    const failTrigger = await app.inject({
      method: "POST",
      url: "/api/v1/analysis/run",
      payload: { min_cluster_size: 2 }
    });
    expect(failTrigger.statusCode).toBe(202);
    const failRunId = (failTrigger.json() as { id: number }).id;

    await app.analysisRunner.onIdle();

    const failedPoll = await app.inject({
      method: "GET",
      url: `/api/v1/analysis/runs/${failRunId}`
    });
    expect(failedPoll.statusCode).toBe(200);
    const failedBody = failedPoll.json() as {
      status: string;
      params: { error: string; progress: { stage: string } };
    };
    expect(failedBody.status).toBe("failed");
    expect(failedBody.params.error).toContain("Simulated ML cluster outage");
    expect(failedBody.params.progress.stage).toBe("failed");

    // Previous candidate cluster was NOT lost when clustering failed
    const afterFailureClusters = dbClient.db.select().from(clusters).all();
    expect(afterFailureClusters.length).toBe(1);
    expect(afterFailureClusters[0]?.id).toBe(beforeFailureClusters[0]?.id);

    // 404 on unknown run id
    const unknownRun = await app.inject({
      method: "GET",
      url: "/api/v1/analysis/runs/99999"
    });
    expect(unknownRun.statusCode).toBe(404);
    expect(unknownRun.json().error.code).toBe("NOT_FOUND");
  });

  it("handles empty database runs, embedding failures, and rejects invalid run parameters", async () => {
    // 1. Out-of-range distance_threshold -> 400 VALIDATION_ERROR
    const badThreshold = await app.inject({
      method: "POST",
      url: "/api/v1/analysis/run",
      payload: { distance_threshold: 2.5 }
    });
    expect(badThreshold.statusCode).toBe(400);
    expect(badThreshold.json().error.code).toBe("VALIDATION_ERROR");

    // 2. Empty database run completes cleanly with 0 clusters/opportunities
    const emptyTrigger = await app.inject({
      method: "POST",
      url: "/api/v1/analysis/run",
      payload: {}
    });
    expect(emptyTrigger.statusCode).toBe(202);
    const emptyRunId = (emptyTrigger.json() as { id: number }).id;
    await app.analysisRunner.onIdle();

    const emptyPoll = await app.inject({
      method: "GET",
      url: `/api/v1/analysis/runs/${emptyRunId}`
    });
    expect(emptyPoll.statusCode).toBe(200);
    expect(emptyPoll.json()).toMatchObject({
      status: "completed",
      params: {
        progress: {
          stage: "completed",
          clustersCreated: 0,
          opportunitiesRanked: 0
        }
      }
    });

    // 3. ML /embed failure marks run as failed cleanly
    const cfg = loadConfig({ NODE_ENV: "test" });
    if (!cfg.ok) throw new Error(cfg.error);

    const failingEmbedDb = createTestDb();
    const embedFailClient: MlClient = {
      async embed() {
        return err({ kind: "timeout", message: "ML /embed timed out" });
      },
      async cluster() {
        return ok({ clusters: [], noise: [], distanceThreshold: 0.58, minClusterSize: 2 });
      }
    };
    const failServer = await buildServer({
      config: cfg.value,
      dbClient: failingEmbedDb,
      mlClient: embedFailClient
    });
    expect(failServer.ok).toBe(true);
    if (!failServer.ok) return;

    try {
      insertActivities(failingEmbedDb.db, [
        makeActivity({ id: "act_embed_err_1", title: "Weekly status update" })
      ]);
      const res = await failServer.value.inject({
        method: "POST",
        url: "/api/v1/analysis/run",
        payload: {}
      });
      expect(res.statusCode).toBe(202);
      const failId = (res.json() as { id: number }).id;
      await failServer.value.analysisRunner.onIdle();

      const poll = await failServer.value.inject({
        method: "GET",
        url: `/api/v1/analysis/runs/${failId}`
      });
      expect(poll.json()).toMatchObject({
        status: "failed",
        params: {
          progress: { stage: "failed" }
        }
      });
    } finally {
      await failServer.value.close();
      failingEmbedDb.sqlite.close();
    }
  });
});

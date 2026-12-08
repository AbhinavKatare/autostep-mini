import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { MlClient, MlClusterInput } from "../clients/ml-client.js";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { insertActivities } from "../db/repositories/activities.repo.js";
import { createTestDb, makeActivity } from "../db/repositories/__tests__/helpers.js";
import { ok } from "../result.js";
import { buildServer } from "../server.js";

function vectorForTitle(title: string): Float32Array {
  const lower = title.toLowerCase();
  if (lower.includes("deploy") || lower.includes("release") || lower.includes("dependency")) {
    return new Float32Array([1, 0, 0]);
  }
  if (lower.includes("invoice") || lower.includes("billing")) {
    return new Float32Array([0, 1, 0]);
  }
  return new Float32Array([0, 0, 1]);
}

describe("Data quality endpoint & scoped multi-repo/source analysis", () => {
  let dbClient: DatabaseClient;
  let app: FastifyInstance;
  let clusterCalls: MlClusterInput[];

  beforeEach(async () => {
    dbClient = createTestDb();
    clusterCalls = [];

    const fakeMlClient: MlClient = {
      async embed(input) {
        return ok({
          embeddings: input.texts.map(vectorForTitle),
          model: "all-MiniLM-L6-v2",
          dimension: 3
        });
      },
      async cluster(input) {
        clusterCalls.push(input);
        const minSize = input.minClusterSize ?? 15;
        const releaseIds: string[] = [];
        const billingIds: string[] = [];
        const noiseIds: string[] = [];

        for (let i = 0; i < input.ids.length; i++) {
          const id = input.ids[i];
          const vec = input.embeddings[i];
          if (id === undefined || vec === undefined) continue;
          if ((vec[0] ?? 0) > 0.8) releaseIds.push(id);
          else if ((vec[1] ?? 0) > 0.8) billingIds.push(id);
          else noiseIds.push(id);
        }

        const groups = [];
        let cid = 0;
        if (releaseIds.length >= minSize) {
          groups.push({
            clusterId: cid++,
            size: releaseIds.length,
            ids: releaseIds,
            representativeIds: releaseIds.slice(0, 5)
          });
        } else {
          noiseIds.push(...releaseIds);
        }
        if (billingIds.length >= minSize) {
          groups.push({
            clusterId: cid++,
            size: billingIds.length,
            ids: billingIds,
            representativeIds: billingIds.slice(0, 5)
          });
        } else {
          noiseIds.push(...billingIds);
        }

        return ok({
          clusters: groups,
          noise: noiseIds,
          distanceThreshold: input.distanceThreshold ?? 0.58,
          minClusterSize: minSize
        });
      }
    };

    const cfg = loadConfig({ NODE_ENV: "test" });
    if (!cfg.ok) throw new Error(cfg.error);

    const built = await buildServer({
      config: cfg.value,
      dbClient,
      mlClient: fakeMlClient
    });
    if (!built.ok) throw built.error;
    app = built.value;
  });

  afterEach(async () => {
    await app.close();
    dbClient.sqlite.close();
  });

  it("summarizes empty dataset with low_confidence=true and validates query params", async () => {
    const emptyRes = await app.inject({
      method: "GET",
      url: "/api/v1/analysis/data-quality"
    });
    expect(emptyRes.statusCode).toBe(200);
    const body = emptyRes.json();
    expect(body.total_activities).toBe(0);
    expect(body.low_confidence).toBe(true);
    expect(body.low_confidence_threshold).toBe(40);
    expect(body.warning).toContain("No matching activities");
    expect(body.clustering.avg_items_per_cluster).toBeNull();

    const invalidRes = await app.inject({
      method: "GET",
      url: "/api/v1/analysis/data-quality?sources=NotATool"
    });
    expect(invalidRes.statusCode).toBe(400);
    expect(invalidRes.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("combines multiple repos and GitHub item kinds + Jira, reports data quality, and warns below 40 activities", async () => {
    insertActivities(dbClient.db, [
      makeActivity({
        id: "gh_issue_acme_web_1",
        timestamp: "2026-10-01T10:00:00.000Z",
        team: "acme/web",
        toolSource: "GitHub",
        title: "Bump dependency versions for release",
        minutesSpent: 30,
        minutesEstimated: true
      }),
      makeActivity({
        id: "gh_pr_acme_web_2",
        timestamp: "2026-10-03T12:00:00.000Z",
        team: "acme/web",
        toolSource: "GitHub",
        title: "Deploy release checklist automation",
        minutesSpent: 60,
        minutesEstimated: true
      }),
      makeActivity({
        id: "gh_commit_acme_api_abc",
        timestamp: "2026-10-06T09:00:00.000Z",
        team: "acme/api",
        toolSource: "GitHub",
        title: "Commit abc: release tag workflow script",
        minutesSpent: 20,
        minutesEstimated: true
      }),
      makeActivity({
        id: "gh_review_acme_api_99",
        timestamp: "2026-10-07T09:00:00.000Z",
        team: "acme/api",
        toolSource: "GitHub",
        title: "Review comment on deployment workflow",
        minutesSpent: 10,
        minutesEstimated: true
      }),
      makeActivity({
        id: "jira_billing_1",
        timestamp: "2026-10-08T10:00:00.000Z",
        team: "Finance",
        toolSource: "Jira",
        title: "Reconcile invoice ledger",
        minutesSpent: 40,
        minutesEstimated: false
      }),
      makeActivity({
        id: "jira_billing_2",
        timestamp: "2026-10-10T10:00:00.000Z",
        team: "Finance",
        toolSource: "Jira",
        title: "Send billing invoice batch",
        minutesSpent: 40,
        minutesEstimated: false
      })
    ]);

    // Check scoped quality query combining two GitHub repos (issues + prs + commits only) + Finance Jira
    const dqScoped = await app.inject({
      method: "GET",
      url: "/api/v1/analysis/data-quality?teams=acme/web,acme/api,Finance&sources=GitHub,Jira&github_kinds=issue,pr,commit"
    });
    expect(dqScoped.statusCode).toBe(200);
    const scopedBody = dqScoped.json();
    // 5 matched (gh_review_acme_api_99 excluded by github_kinds)
    expect(scopedBody.total_activities).toBe(5);
    expect(scopedBody.low_confidence).toBe(true);
    expect(scopedBody.warning).toContain("5 activities");
    expect(scopedBody.estimated_minutes.estimated_count).toBe(3);
    expect(scopedBody.estimated_minutes.measured_count).toBe(2);
    expect(scopedBody.estimated_minutes.estimated_activity_share).toBeCloseTo(0.6, 4);
    expect(scopedBody.estimated_minutes.total_minutes).toBe(190);
    expect(scopedBody.estimated_minutes.estimated_minutes_total).toBe(110);
    expect(scopedBody.by_github_kind).toEqual({
      issue: 1,
      pr: 1,
      review_comment: 0,
      commit: 1
    });

    // Run combined analysis across acme/web + acme/api + Finance with issues+prs+commits only
    // Omit min_cluster_size to verify adaptive small-repo fallback (<40 -> 2) & custom distance_threshold
    const runRes = await app.inject({
      method: "POST",
      url: "/api/v1/analysis/run",
      payload: {
        distance_threshold: 0.65,
        teams: ["acme/web", "acme/api", "Finance"],
        sources: ["GitHub", "Jira"],
        github_kinds: ["issue", "pr", "commit"]
      }
    });
    expect(runRes.statusCode).toBe(202);
    const runId = (runRes.json() as { id: number }).id;
    await app.analysisRunner.onIdle();

    expect(clusterCalls).toHaveLength(1);
    expect(clusterCalls[0]?.distanceThreshold).toBe(0.65);
    expect(clusterCalls[0]?.minClusterSize).toBe(2);
    expect(clusterCalls[0]?.ids).not.toContain("gh_review_acme_api_99");
    expect(clusterCalls[0]?.ids).toHaveLength(5);

    const pollRes = await app.inject({
      method: "GET",
      url: `/api/v1/analysis/runs/${runId}`
    });
    expect(pollRes.statusCode).toBe(200);
    const runBody = pollRes.json();
    expect(runBody.params.progress.lowConfidence).toBe(true);
    expect(runBody.params.progress.lowConfidenceWarning).toContain("5 activities");
    expect(runBody.params.progress.clustersCreated).toBe(2);
    expect(runBody.params.progress.distanceThresholdUsed).toBe(0.65);
    expect(runBody.params.progress.minClusterSizeUsed).toBe(2);

    // Data quality now includes cluster item-count statistics
    const dqAfter = await app.inject({
      method: "GET",
      url: "/api/v1/analysis/data-quality"
    });
    expect(dqAfter.statusCode).toBe(200);
    const afterBody = dqAfter.json();
    expect(afterBody.total_activities).toBe(6);
    expect(afterBody.clustering.cluster_count).toBe(2);
    expect(afterBody.clustering.clustered_count).toBe(5);
    expect(afterBody.clustering.unclustered_count).toBe(1);
    expect(afterBody.clustering.avg_items_per_cluster).toBe(2.5);
    expect(afterBody.clustering.median_items_per_cluster).toBe(2.5);
    expect(afterBody.clustering.min_items_per_cluster).toBe(2);
    expect(afterBody.clustering.max_items_per_cluster).toBe(3);
  });

  it("clears low_confidence flag when 40 or more activities exist", async () => {
    const rows = Array.from({ length: 40 }, (_, i) =>
      makeActivity({
        id: `bulk_act_${String(i + 1).padStart(3, "0")}`,
        title: `Automated check task #${i + 1}`,
        minutesSpent: 15,
        minutesEstimated: i % 2 === 0
      })
    );
    insertActivities(dbClient.db, rows);

    const res = await app.inject({
      method: "GET",
      url: "/api/v1/analysis/data-quality"
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.total_activities).toBe(40);
    expect(body.low_confidence).toBe(false);
    expect(body.warning).toBeNull();
  });
});

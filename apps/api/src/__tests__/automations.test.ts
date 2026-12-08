import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { createAnalysisRun } from "../db/repositories/analysis-runs.repo.js";
import { listAutomationRuns } from "../db/repositories/automation-runs.repo.js";
import { insertClusters } from "../db/repositories/clusters.repo.js";
import { listLeads } from "../db/repositories/leads.repo.js";
import { upsertOpportunities } from "../db/repositories/opportunities.repo.js";
import { createTestDb } from "../db/repositories/__tests__/helpers.js";
import { buildServer } from "../server.js";
import { signWebhookPayload } from "../services/webhook-security.js";

const TEST_SECRET = "whsec_lead_crm_test_secret";

function seedTopRankedLeadCluster(db: DatabaseClient["db"]): {
  readonly topClusterId: number;
  readonly secondClusterId: number;
} {
  const runRes = createAnalysisRun(db, { source: "test" });
  if (!runRes.ok) throw new Error(runRes.error.message);

  const clustersRes = insertClusters(db, [
    {
      label: "Copying new leads from form to CRM",
      summary: "Sales manually copies website form leads into CRM and posts in Slack",
      taskCount: 20,
      totalMinutes: 450, // 22.5 avg minutes
      weeklyHours: 7.5,
      easeScore: 5,
      rationale: "Webhook + Slack integration",
      status: "candidate",
      analysisRunId: runRes.value.id
    },
    {
      label: "Manual weekly billing reconciliation",
      summary: "Finance checks CSV invoices manually",
      taskCount: 10,
      totalMinutes: 300,
      weeklyHours: 2.5,
      easeScore: 3,
      rationale: "Requires ERP API",
      status: "candidate",
      analysisRunId: runRes.value.id
    }
  ]);
  if (!clustersRes.ok) throw new Error(clustersRes.error.message);
  const [top, second] = clustersRes.value;
  if (!top || !second) throw new Error("Expected 2 seeded clusters");

  const oppsRes = upsertOpportunities(db, [
    {
      clusterId: top.id,
      rank: 1,
      score: 0.91,
      frequencyPerWeek: 10,
      avgMinutes: 22.5,
      estimatedWeeklySavingsHours: 3.0
    },
    {
      clusterId: second.id,
      rank: 2,
      score: 0.42,
      frequencyPerWeek: 5,
      avgMinutes: 30,
      estimatedWeeklySavingsHours: 2.0
    }
  ]);
  if (!oppsRes.ok) throw new Error(oppsRes.error.message);

  return { topClusterId: top.id, secondClusterId: second.id };
}

async function sendSignedGenericWebhook(app: FastifyInstance, payloadObj: Record<string, unknown>) {
  const rawBody = JSON.stringify(payloadObj);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = signWebhookPayload({
    secret: TEST_SECRET,
    timestamp,
    rawBody
  });

  return app.inject({
    method: "POST",
    url: "/api/v1/webhooks/generic",
    headers: {
      "content-type": "application/json",
      "x-timestamp": timestamp,
      "x-signature": signature
    },
    payload: rawBody
  });
}

describe("Lead-to-CRM real automation & POST /api/v1/automations/deploy", () => {
  const openDbs: DatabaseClient[] = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.sqlite.close();
    }
  });

  it("deploys automation for top cluster, normalizes/deduplicates CRM leads, posts Slack confirmation, and logs automation_runs with minutes_saved", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);
    const { topClusterId } = seedTopRankedLeadCluster(dbClient.db);

    const slackFetchSpy = vi.fn<typeof fetch>(async () => {
      return new Response("ok", { status: 200 });
    });

    const cfgRes = loadConfig({
      NODE_ENV: "test",
      WEBHOOK_SECRET: TEST_SECRET,
      SLACK_WEBHOOK_URL: "https://hooks.slack.test/services/T000/B000/XXX"
    });
    if (!cfgRes.ok) throw new Error(cfgRes.error);

    const built = await buildServer({
      config: cfgRes.value,
      dbClient,
      slackFetch: slackFetchSpy
    });
    if (!built.ok) throw built.error;
    const app = built.value;

    try {
      // 1. Deploy automation for top cluster (omitting cluster_id picks rank #1)
      const deployRes = await app.inject({
        method: "POST",
        url: "/api/v1/automations/deploy",
        payload: {}
      });
      expect(deployRes.statusCode).toBe(201);
      const deployedBody = deployRes.json() as {
        automation: {
          id: number;
          cluster_id: number;
          type: string;
          enabled: boolean;
          deployed_at: string | null;
          config: Record<string, unknown>;
        };
        baseline_minutes_per_run: number;
        cluster: { id: number; status: string };
      };
      expect(deployedBody.automation.cluster_id).toBe(topClusterId);
      expect(deployedBody.automation.type).toBe("lead_form_to_crm");
      expect(deployedBody.automation.enabled).toBe(true);
      expect(deployedBody.automation.deployed_at).toEqual(expect.any(String));
      expect(deployedBody.baseline_minutes_per_run).toBe(22.5);
      expect(deployedBody.cluster.status).toBe("automated");
      // Secret slack_webhook_url must never be echoed back in serialized API config
      expect(deployedBody.automation.config["slack_webhook_url"]).toBeUndefined();

      // 2. Send generic webhook with unnormalized lead fields
      const whRes1 = await sendSignedGenericWebhook(app, {
        name: "  Alex   Rivera ",
        email: "  Alex.Rivera@ACMECorp.COM  ",
        company: " Acme   Corp ",
        phone: "  +1-415-555-0192 ",
        source: "  WebForm_Pricing "
      });
      expect(whRes1.statusCode).toBe(202);
      await app.webhookProcessor.onIdle();

      const leadsAfterFirst = listLeads(dbClient.db);
      expect(leadsAfterFirst.ok).toBe(true);
      if (!leadsAfterFirst.ok) return;
      expect(leadsAfterFirst.value).toHaveLength(1);
      expect(leadsAfterFirst.value[0]).toMatchObject({
        email: "alex.rivera@acmecorp.com",
        name: "Alex Rivera",
        company: "Acme Corp",
        phone: "+1-415-555-0192",
        source: "webform_pricing"
      });

      // Slack webhook confirmation posted once
      expect(slackFetchSpy).toHaveBeenCalledTimes(1);
      const [slackUrl, slackInit] = slackFetchSpy.mock.calls[0] ?? [];
      expect(slackUrl).toBe("https://hooks.slack.test/services/T000/B000/XXX");
      expect(String(slackInit?.body)).toContain("alex.rivera@acmecorp.com");

      // 3. Duplicate lead email is deduplicated cleanly
      const whRes2 = await sendSignedGenericWebhook(app, {
        name: "Alex Rivera",
        email: "ALEX.RIVERA@acmecorp.com",
        company: "Acme Corp"
      });
      expect(whRes2.statusCode).toBe(202);
      await app.webhookProcessor.onIdle();

      const leadsAfterDup = listLeads(dbClient.db);
      expect(leadsAfterDup.ok && leadsAfterDup.value).toHaveLength(1);
      expect(slackFetchSpy).toHaveBeenCalledTimes(1);

      // 4. Invalid lead payload records failed run cleanly
      const whResInvalid = await sendSignedGenericWebhook(app, {
        name: "Missing Email Lead",
        email: "not-an-email"
      });
      expect(whResInvalid.statusCode).toBe(202);
      await app.webhookProcessor.onIdle();

      // Verify automation_runs records all 3 runs accurately
      const runsRes = listAutomationRuns(dbClient.db, {
        automationId: deployedBody.automation.id
      });
      expect(runsRes.ok).toBe(true);
      if (!runsRes.ok) return;
      expect(runsRes.value).toHaveLength(3);

      const statuses = runsRes.value.map((r) => ({
        status: r.status,
        minutesSaved: r.minutesSaved,
        slackNotified: r.slackNotified
      }));
      expect(statuses).toContainEqual({
        status: "executed",
        minutesSaved: 22.5,
        slackNotified: true
      });
      expect(statuses).toContainEqual({
        status: "duplicate_skipped",
        minutesSaved: 0,
        slackNotified: false
      });
      expect(statuses).toContainEqual({
        status: "failed",
        minutesSaved: 0,
        slackNotified: false
      });

      // Verify read endpoints
      const leadsApi = await app.inject({ method: "GET", url: "/api/v1/automations/leads" });
      expect(leadsApi.statusCode).toBe(200);
      expect(leadsApi.json()).toMatchObject({ total: 1 });

      const runsApi = await app.inject({ method: "GET", url: "/api/v1/automations/runs" });
      expect(runsApi.statusCode).toBe(200);
      expect(runsApi.json()).toMatchObject({ total: 3 });
    } finally {
      await app.close();
    }
  });

  it("runs in log-only Slack mode when SLACK_WEBHOOK_URL is unset and respects custom minutes_saved_per_run", async () => {
    const dbClient = createTestDb();
    openDbs.push(dbClient);
    const { secondClusterId } = seedTopRankedLeadCluster(dbClient.db);

    const slackFetchSpy = vi.fn<typeof fetch>();
    const cfgRes = loadConfig({
      NODE_ENV: "test",
      WEBHOOK_SECRET: TEST_SECRET
      // SLACK_WEBHOOK_URL omitted -> log-only
    });
    if (!cfgRes.ok) throw new Error(cfgRes.error);

    const built = await buildServer({
      config: cfgRes.value,
      dbClient,
      slackFetch: slackFetchSpy
    });
    if (!built.ok) throw built.error;
    const app = built.value;

    try {
      const deployRes = await app.inject({
        method: "POST",
        url: "/api/v1/automations/deploy",
        payload: {
          cluster_id: secondClusterId,
          minutes_saved_per_run: 18
        }
      });
      expect(deployRes.statusCode).toBe(201);
      expect(deployRes.json()).toMatchObject({ baseline_minutes_per_run: 18 });

      const whRes = await sendSignedGenericWebhook(app, {
        lead: {
          first_name: "Jordan",
          last_name: "Lee",
          email: "jordan.lee@example.org"
        }
      });
      expect(whRes.statusCode).toBe(202);
      await app.webhookProcessor.onIdle();

      expect(slackFetchSpy).not.toHaveBeenCalled();

      const runsRes = listAutomationRuns(dbClient.db);
      expect(runsRes.ok).toBe(true);
      if (!runsRes.ok) return;
      expect(runsRes.value[0]).toMatchObject({
        status: "executed",
        minutesSaved: 18,
        slackNotified: false,
        details: expect.objectContaining({
          email: "jordan.lee@example.org",
          company: "example.org",
          slack_mode: "log_only"
        })
      });
    } finally {
      await app.close();
    }
  });
});

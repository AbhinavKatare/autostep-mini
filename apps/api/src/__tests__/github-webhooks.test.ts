import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { queryActivitiesPage } from "../db/repositories/activities.repo.js";
import { listWebhookEvents } from "../db/repositories/webhook-events.repo.js";
import { createTestDb } from "../db/repositories/__tests__/helpers.js";
import { buildServer } from "../server.js";
import { signGitHubWebhookPayload } from "../services/webhook-security.js";

const GITHUB_TEST_SECRET = "ghwh_test_secret_9876543210";

describe("POST /api/v1/webhooks/github", () => {
  let dbClient: DatabaseClient;
  let app: FastifyInstance;

  beforeEach(async () => {
    dbClient = createTestDb();
    const cfg = loadConfig({
      NODE_ENV: "test",
      GITHUB_WEBHOOK_SECRET: GITHUB_TEST_SECRET
    });
    if (!cfg.ok) {
      throw new Error(cfg.error);
    }
    const built = await buildServer({
      config: cfg.value,
      dbClient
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

  it("verifies raw-body X-Hub-Signature-256 and handles ping, issues (opened/reopened), and pull_request (opened/ready_for_review)", async () => {
    // 1. GitHub ping event with deliberate formatting/whitespace to ensure rawBody is hashed verbatim
    const pingRawBody =
      '{\n  "zen": "Practicality beats purity.",\n  "hook_id": 4242,\n  "repository": { "full_name": "acme/ops-automation" }\n}';
    const pingRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": "11111111-aaaa-4000-8000-000000000001",
        "x-hub-signature-256": signGitHubWebhookPayload(GITHUB_TEST_SECRET, pingRawBody)
      },
      payload: pingRawBody
    });
    expect(pingRes.statusCode).toBe(202);
    expect(pingRes.json()).toMatchObject({
      accepted: true,
      duplicate: false,
      source: "github",
      event: "ping",
      delivery_id: "11111111-aaaa-4000-8000-000000000001",
      signature_valid: true
    });

    // 2. GitHub issues.opened event
    const issueOpenedBody = JSON.stringify({
      action: "opened",
      repository: { id: 10, full_name: "acme/ops-automation" },
      issue: {
        id: 901,
        number: 301,
        title: "Automate weekly customer onboarding CSV export",
        body: "Takes 35 minutes every Monday manually.",
        state: "open",
        html_url: "https://github.com/acme/ops-automation/issues/301",
        created_at: "2026-10-15T09:00:00Z",
        updated_at: "2026-10-15T09:00:00Z",
        closed_at: null,
        user: { login: "maya-patel" },
        labels: [{ name: "automation" }]
      }
    });
    const issueOpenedRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issues",
        "x-github-delivery": "11111111-aaaa-4000-8000-000000000002",
        "x-hub-signature-256": signGitHubWebhookPayload(GITHUB_TEST_SECRET, issueOpenedBody)
      },
      payload: issueOpenedBody
    });
    expect(issueOpenedRes.statusCode).toBe(202);

    // 3. GitHub issues.reopened event
    const issueReopenedBody = JSON.stringify({
      action: "reopened",
      repository: { id: 10, full_name: "acme/ops-automation" },
      issue: {
        id: 902,
        number: 302,
        title: "Sync billing ledger discrepancies",
        body: "Reopened after invoice rounding mismatch.",
        state: "open",
        html_url: "https://github.com/acme/ops-automation/issues/302",
        created_at: "2026-10-15T10:00:00Z",
        updated_at: "2026-10-15T10:30:00Z",
        closed_at: null,
        user: { login: "priya-nair" },
        labels: [{ name: "billing" }]
      }
    });
    const issueReopenedRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issues",
        "x-github-delivery": "11111111-aaaa-4000-8000-000000000003",
        "x-hub-signature-256": signGitHubWebhookPayload(GITHUB_TEST_SECRET, issueReopenedBody)
      },
      payload: issueReopenedBody
    });
    expect(issueReopenedRes.statusCode).toBe(202);

    // 4. GitHub pull_request.opened event
    const prOpenedBody = JSON.stringify({
      action: "opened",
      repository: { id: 10, full_name: "acme/billing-sync" },
      pull_request: {
        id: 951,
        number: 88,
        title: "Add scheduled HubSpot lead enrichment workflow",
        body: "Eliminates manual copy-paste into CRM.",
        state: "open",
        draft: false,
        html_url: "https://github.com/acme/billing-sync/pull/88",
        created_at: "2026-10-15T11:00:00Z",
        updated_at: "2026-10-15T11:00:00Z",
        closed_at: null,
        merged_at: null,
        user: { login: "liam-oconnor" },
        labels: [{ name: "crm" }]
      }
    });
    const prOpenedRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "pull_request",
        "x-github-delivery": "11111111-aaaa-4000-8000-000000000004",
        "x-hub-signature-256": signGitHubWebhookPayload(GITHUB_TEST_SECRET, prOpenedBody)
      },
      payload: prOpenedBody
    });
    expect(prOpenedRes.statusCode).toBe(202);

    // 5. GitHub pull_request.ready_for_review event
    const prReadyBody = JSON.stringify({
      action: "ready_for_review",
      repository: { id: 10, full_name: "acme/billing-sync" },
      pull_request: {
        id: 952,
        number: 89,
        title: "Automate release changelog generation",
        body: "Ready for final review.",
        state: "open",
        draft: false,
        html_url: "https://github.com/acme/billing-sync/pull/89",
        created_at: "2026-10-15T12:00:00Z",
        updated_at: "2026-10-15T12:15:00Z",
        closed_at: null,
        merged_at: null,
        user: { login: "alex-kim" },
        labels: []
      }
    });
    const prReadyRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "pull_request",
        "x-github-delivery": "11111111-aaaa-4000-8000-000000000005",
        "x-hub-signature-256": signGitHubWebhookPayload(GITHUB_TEST_SECRET, prReadyBody)
      },
      payload: prReadyBody
    });
    expect(prReadyRes.statusCode).toBe(202);

    // 6. Ignored event (e.g. `star` created and `issues` closed)
    const starBody = JSON.stringify({
      action: "created",
      repository: { full_name: "acme/ops-automation" }
    });
    const starRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "star",
        "x-github-delivery": "11111111-aaaa-4000-8000-000000000006",
        "x-hub-signature-256": signGitHubWebhookPayload(GITHUB_TEST_SECRET, starBody)
      },
      payload: starBody
    });
    expect(starRes.statusCode).toBe(202);

    await app.webhookProcessor.onIdle();

    // Verify activities created for issues (2) and pull_requests (2)
    const actsRes = queryActivitiesPage(dbClient.db, {
      toolSource: "GitHub",
      limit: 20,
      offset: 0
    });
    expect(actsRes.ok).toBe(true);
    if (!actsRes.ok) return;
    expect(actsRes.value.total).toBe(4);
    expect(actsRes.value.items.every((item) => item.minutesEstimated === true)).toBe(true);

    // Verify all 6 deliveries logged and processed in webhook_events
    const eventsRes = listWebhookEvents(dbClient.db, { source: "github", limit: 20 });
    expect(eventsRes.ok).toBe(true);
    if (!eventsRes.ok) return;
    expect(eventsRes.value).toHaveLength(6);

    const starEvent = eventsRes.value.find(
      (ev) => ev.deliveryId === "11111111-aaaa-4000-8000-000000000006"
    );
    expect(starEvent?.result).toMatchObject({ status: "ignored", event: "star" });

    const pingEvent = eventsRes.value.find(
      (ev) => ev.deliveryId === "11111111-aaaa-4000-8000-000000000001"
    );
    expect(pingEvent?.result).toMatchObject({
      status: "handled",
      event: "ping",
      zen: "Practicality beats purity."
    });
  });

  it("rejects invalid X-Hub-Signature-256 with 401 and logs the rejected delivery", async () => {
    const body = JSON.stringify({
      action: "opened",
      repository: { full_name: "acme/ops-automation" },
      issue: {
        id: 1,
        number: 1,
        title: "Untrusted issue",
        state: "open",
        created_at: "2026-10-15T09:00:00Z"
      }
    });

    const badSigRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issues",
        "x-github-delivery": "22222222-bbbb-4000-8000-000000000001",
        "x-hub-signature-256": "sha256=" + "0".repeat(64)
      },
      payload: body
    });
    expect(badSigRes.statusCode).toBe(401);
    expect(badSigRes.json().error.code).toBe("UNAUTHORIZED");

    // Also test missing "sha256=" prefix
    const rawHexOnly = signGitHubWebhookPayload(GITHUB_TEST_SECRET, body).slice("sha256=".length);
    const badPrefixRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issues",
        "x-github-delivery": "22222222-bbbb-4000-8000-000000000002",
        "x-hub-signature-256": rawHexOnly
      },
      payload: body
    });
    expect(badPrefixRes.statusCode).toBe(401);

    const eventsRes = listWebhookEvents(dbClient.db, { source: "github", limit: 20 });
    expect(eventsRes.ok).toBe(true);
    if (!eventsRes.ok) return;
    expect(eventsRes.value).toHaveLength(2);
    expect(eventsRes.value.every((ev) => ev.signatureValid === false)).toBe(true);
    expect(
      eventsRes.value.every((ev) => (ev.result as { status: string }).status === "rejected")
    ).toBe(true);

    const actsRes = queryActivitiesPage(dbClient.db, {
      toolSource: "GitHub",
      limit: 10,
      offset: 0
    });
    expect(actsRes.ok).toBe(true);
    if (actsRes.ok) {
      expect(actsRes.value.total).toBe(0);
    }
  });

  it("uses X-GitHub-Delivery as an idempotency key so retries are logged but never processed twice", async () => {
    const deliveryId = "33333333-cccc-4000-8000-000000000099";
    const payload = JSON.stringify({
      action: "opened",
      repository: { full_name: "acme/ops-automation" },
      issue: {
        id: 777,
        number: 777,
        title: "Automate weekly ops metrics sheet",
        body: "Idempotent delivery check",
        state: "open",
        html_url: "https://github.com/acme/ops-automation/issues/777",
        created_at: "2026-10-16T08:00:00Z",
        updated_at: "2026-10-16T08:00:00Z",
        closed_at: null,
        user: { login: "maya-patel" },
        labels: []
      }
    });
    const sig = signGitHubWebhookPayload(GITHUB_TEST_SECRET, payload);

    const firstRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issues",
        "x-github-delivery": deliveryId,
        "x-hub-signature-256": sig
      },
      payload
    });
    expect(firstRes.statusCode).toBe(202);
    const firstBody = firstRes.json();
    expect(firstBody.duplicate).toBe(false);
    expect(firstBody.duplicate_of_event_id).toBeNull();

    // Retry with identical X-GitHub-Delivery
    const retryRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/github",
      headers: {
        "content-type": "application/json",
        "x-github-event": "issues",
        "x-github-delivery": deliveryId,
        "x-hub-signature-256": sig
      },
      payload
    });
    expect(retryRes.statusCode).toBe(202);
    const retryBody = retryRes.json();
    expect(retryBody.duplicate).toBe(true);
    expect(retryBody.duplicate_of_event_id).toBe(firstBody.event_id);

    await app.webhookProcessor.onIdle();

    // Only one GitHub activity stored
    const actsRes = queryActivitiesPage(dbClient.db, {
      toolSource: "GitHub",
      limit: 10,
      offset: 0
    });
    expect(actsRes.ok).toBe(true);
    if (actsRes.ok) {
      expect(actsRes.value.total).toBe(1);
    }

    // Both deliveries logged in webhook_events, with retry marked duplicate_ignored
    const eventsRes = listWebhookEvents(dbClient.db, { source: "github", limit: 10 });
    expect(eventsRes.ok).toBe(true);
    if (!eventsRes.ok) return;
    expect(eventsRes.value).toHaveLength(2);

    const retryLog = eventsRes.value.find((ev) => ev.id === retryBody.event_id);
    expect(retryLog?.result).toMatchObject({
      status: "duplicate_ignored",
      delivery_id: deliveryId,
      duplicate_of_event_id: firstBody.event_id
    });

    // Activity feed endpoint supports ?source=github
    const feedRes = await app.inject({
      method: "GET",
      url: "/api/v1/webhooks/events?source=github"
    });
    expect(feedRes.statusCode).toBe(200);
    expect(feedRes.json().total).toBe(2);
  });
});

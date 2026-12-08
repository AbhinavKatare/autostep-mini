import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../config.js";
import type { DatabaseClient } from "../db/client.js";
import { createAutomation } from "../db/repositories/automations.repo.js";
import { createTestDb, seedRunAndClusters } from "../db/repositories/__tests__/helpers.js";
import { ok } from "../result.js";
import { buildServer } from "../server.js";
import {
  createAutomationHandlerRegistry,
  type AutomationHandler,
  type AutomationHandlerRegistry
} from "../services/webhook-processor.js";
import { signWebhookPayload } from "../services/webhook-security.js";

const TEST_SECRET = "whsec_test_secret_12345";

describe("/api/v1/webhooks endpoints", () => {
  let dbClient: DatabaseClient;
  let app: FastifyInstance;
  let registry: AutomationHandlerRegistry;
  let handlerSpy: ReturnType<typeof vi.fn<AutomationHandler["handle"]>>;

  beforeEach(async () => {
    dbClient = createTestDb();
    handlerSpy = vi.fn<AutomationHandler["handle"]>(async () =>
      ok({
        status: "executed" as const,
        details: { handled: true }
      })
    );

    registry = createAutomationHandlerRegistry([
      {
        type: "slack_reminder",
        handle: handlerSpy
      }
    ]);

    const cfg = loadConfig({
      NODE_ENV: "test",
      WEBHOOK_SECRET: TEST_SECRET
    });
    if (!cfg.ok) {
      throw new Error(cfg.error);
    }

    const built = await buildServer({
      config: cfg.value,
      dbClient,
      webhookRegistry: registry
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

  it("accepts valid HMAC-SHA256 generic & slack webhooks with 202, logs them, and dispatches asynchronously", async () => {
    const [clusterId] = seedRunAndClusters(dbClient.db, 1);
    if (clusterId === undefined) throw new Error("Expected seeded cluster");

    const autoRes = createAutomation(dbClient.db, {
      clusterId,
      name: "Approval Nudge Bot",
      type: "slack_reminder",
      config: { source: "slack", channel: "#finance" },
      enabled: true
    });
    if (!autoRes.ok) throw new Error(autoRes.error.message);

    // 1. Valid generic webhook (no matching automation since config.source === 'slack')
    const genericPayload = JSON.stringify({ event: "form_submitted", lead_count: 5 });
    const nowEpochSec = String(Math.floor(Date.now() / 1000));
    const genericSig = signWebhookPayload({
      secret: TEST_SECRET,
      timestamp: nowEpochSec,
      rawBody: genericPayload
    });

    const genericRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/generic",
      headers: {
        "content-type": "application/json",
        "x-timestamp": nowEpochSec,
        "x-signature": genericSig
      },
      payload: genericPayload
    });

    expect(genericRes.statusCode).toBe(202);
    expect(genericRes.json()).toMatchObject({
      accepted: true,
      source: "generic",
      signature_valid: true
    });

    // 2. Valid Slack webhook using Slack v0 signature format -> dispatches to registered handler
    const slackPayload = JSON.stringify({
      type: "event_callback",
      channel: "#finance",
      text: "Pending PO approval"
    });
    const slackSig = signWebhookPayload({
      secret: TEST_SECRET,
      timestamp: nowEpochSec,
      rawBody: slackPayload,
      format: "slack_v0"
    });

    const slackRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/slack",
      headers: {
        "content-type": "application/json",
        "x-slack-request-timestamp": nowEpochSec,
        "x-signature": slackSig
      },
      payload: slackPayload
    });

    expect(slackRes.statusCode).toBe(202);
    expect(slackRes.json()).toMatchObject({
      accepted: true,
      source: "slack",
      signature_valid: true
    });

    await app.webhookProcessor.onIdle();

    expect(handlerSpy).toHaveBeenCalledTimes(1);

    // Verify feed via GET /api/v1/webhooks/events (newest first)
    const feedRes = await app.inject({
      method: "GET",
      url: "/api/v1/webhooks/events"
    });
    expect(feedRes.statusCode).toBe(200);
    const feed = feedRes.json() as {
      total: number;
      items: {
        id: number;
        source: string;
        signature_valid: boolean;
        processed_at: string | null;
        result: { status: string; dispatchedCount?: number } | null;
      }[];
    };
    expect(feed.total).toBe(2);
    expect(feed.items[0]).toMatchObject({
      source: "slack",
      signature_valid: true,
      result: { status: "processed", dispatchedCount: 1 }
    });
    expect(feed.items[0]?.processed_at).not.toBeNull();
    expect(feed.items[1]).toMatchObject({
      source: "generic",
      signature_valid: true,
      result: { status: "no_matching_automations", dispatchedCount: 0 }
    });
  });

  it("rejects invalid HMAC signatures with 401, flags signature_valid=false in webhook_events, and does not dispatch", async () => {
    const payload = JSON.stringify({ event: "tampered" });
    const nowEpochSec = String(Math.floor(Date.now() / 1000));
    const wrongSig = signWebhookPayload({
      secret: "wrong_secret",
      timestamp: nowEpochSec,
      rawBody: payload
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/generic",
      headers: {
        "content-type": "application/json",
        "x-timestamp": nowEpochSec,
        "x-signature": wrongSig
      },
      payload
    });

    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
    await app.webhookProcessor.onIdle();
    expect(handlerSpy).not.toHaveBeenCalled();

    const feedRes = await app.inject({
      method: "GET",
      url: "/api/v1/webhooks/events?source=generic"
    });
    expect(feedRes.statusCode).toBe(200);
    const feed = feedRes.json() as {
      items: { signature_valid: boolean; result: { status: string; reason: string } }[];
    };
    expect(feed.items.length).toBe(1);
    expect(feed.items[0]?.signature_valid).toBe(false);
    expect(feed.items[0]?.result).toMatchObject({
      status: "rejected",
      reason: "invalid_signature"
    });
  });

  it("rejects replayed requests older than 5 minutes even with a valid signature, logs flagged event, and rejects unsupported source", async () => {
    const payload = JSON.stringify({ event: "old_replay" });
    const sixMinutesAgoSec = String(Math.floor((Date.now() - 6 * 60 * 1000) / 1000));
    const validOldSig = signWebhookPayload({
      secret: TEST_SECRET,
      timestamp: sixMinutesAgoSec,
      rawBody: payload
    });

    const replayRes = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/slack",
      headers: {
        "content-type": "application/json",
        "x-timestamp": sixMinutesAgoSec,
        "x-signature": validOldSig
      },
      payload
    });

    expect(replayRes.statusCode).toBe(401);
    expect(replayRes.json().error.code).toBe("UNAUTHORIZED");
    expect(replayRes.json().error.message).toContain("5-minute");
    await app.webhookProcessor.onIdle();
    expect(handlerSpy).not.toHaveBeenCalled();

    const feedRes = await app.inject({
      method: "GET",
      url: "/api/v1/webhooks/events"
    });
    expect(feedRes.statusCode).toBe(200);
    const feed = feedRes.json() as {
      items: { signature_valid: boolean; result: { status: string; reason: string } }[];
    };
    expect(feed.items.length).toBe(1);
    expect(feed.items[0]?.signature_valid).toBe(false);
    expect(feed.items[0]?.result).toMatchObject({
      status: "rejected",
      reason: "replay_expired"
    });

    // Unsupported source -> 400 VALIDATION_ERROR
    const badSource = await app.inject({
      method: "POST",
      url: "/api/v1/webhooks/hubspot",
      headers: { "content-type": "application/json" },
      payload: "{}"
    });
    expect(badSource.statusCode).toBe(400);
    expect(badSource.json().error.code).toBe("VALIDATION_ERROR");

    const badEventsSource = await app.inject({
      method: "GET",
      url: "/api/v1/webhooks/events?source=hubspot"
    });
    expect(badEventsSource.statusCode).toBe(400);
    expect(badEventsSource.json().error.code).toBe("VALIDATION_ERROR");
  });
});

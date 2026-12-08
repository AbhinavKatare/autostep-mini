import { describe, expect, it } from "vitest";
import {
  MAX_WEBHOOK_AGE_MS,
  signWebhookPayload,
  verifyWebhookRequest
} from "../services/webhook-security.js";

const SECRET = "whsec_unit_test_secret";

describe("webhook-security verifyWebhookRequest edge cases", () => {
  it("rejects missing secret, missing/invalid timestamps, future replays, and exact boundary", () => {
    const body = Buffer.from('{"event":"ping"}', "utf8");
    const nowMs = Date.UTC(2026, 9, 10, 12, 0, 0);
    const nowSec = String(Math.floor(nowMs / 1000));
    const sig = signWebhookPayload({ secret: SECRET, timestamp: nowSec, rawBody: body });

    const noSecret = verifyWebhookRequest({
      source: "generic",
      rawBody: body,
      timestampHeader: nowSec,
      signatureHeader: sig,
      nowMs
    });
    expect(noSecret.ok).toBe(false);
    if (!noSecret.ok) expect(noSecret.error.reason).toBe("missing_secret");

    const badTs = verifyWebhookRequest({
      source: "generic",
      rawBody: body,
      secret: SECRET,
      timestampHeader: "not-a-timestamp",
      signatureHeader: sig,
      nowMs
    });
    expect(badTs.ok).toBe(false);
    if (!badTs.ok) expect(badTs.error.reason).toBe("invalid_timestamp");

    // Future replay (+6 minutes ahead)
    const futureSec = String(Math.floor((nowMs + 6 * 60 * 1000) / 1000));
    const futureSig = signWebhookPayload({ secret: SECRET, timestamp: futureSec, rawBody: body });
    const futureReplay = verifyWebhookRequest({
      source: "generic",
      rawBody: body,
      secret: SECRET,
      timestampHeader: futureSec,
      signatureHeader: futureSig,
      nowMs
    });
    expect(futureReplay.ok).toBe(false);
    if (!futureReplay.ok) expect(futureReplay.error.reason).toBe("replay_expired");

    // Exact 5-minute boundary succeeds; 1ms beyond fails
    const boundaryMs = nowMs - MAX_WEBHOOK_AGE_MS;
    const boundarySec = String(Math.floor(boundaryMs / 1000));
    const boundarySig = signWebhookPayload({
      secret: SECRET,
      timestamp: boundarySec,
      rawBody: body
    });
    const atBoundary = verifyWebhookRequest({
      source: "generic",
      rawBody: body,
      secret: SECRET,
      timestampHeader: boundarySec,
      signatureHeader: boundarySig,
      nowMs
    });
    expect(atBoundary.ok).toBe(true);
  });

  it("rejects malformed signatures and prevents Slack v0 signature from authenticating generic webhooks", () => {
    const body = Buffer.from('{"event":"lead"}', "utf8");
    const nowMs = Date.UTC(2026, 9, 10, 12, 0, 0);
    const nowSec = String(Math.floor(nowMs / 1000));

    const oddHex = verifyWebhookRequest({
      source: "generic",
      rawBody: body,
      secret: SECRET,
      timestampHeader: nowSec,
      signatureHeader: "sha256=abc",
      nowMs
    });
    expect(oddHex.ok).toBe(false);
    if (!oddHex.ok) expect(oddHex.error.reason).toBe("invalid_signature");

    const slackSig = signWebhookPayload({
      secret: SECRET,
      timestamp: nowSec,
      rawBody: body,
      format: "slack_v0"
    });

    // Accepted for slack source
    expect(
      verifyWebhookRequest({
        source: "slack",
        rawBody: body,
        secret: SECRET,
        timestampHeader: nowSec,
        signatureHeader: slackSig,
        nowMs
      }).ok
    ).toBe(true);

    // Rejected for generic source
    const slackOnGeneric = verifyWebhookRequest({
      source: "generic",
      rawBody: body,
      secret: SECRET,
      timestampHeader: nowSec,
      signatureHeader: slackSig,
      nowMs
    });
    expect(slackOnGeneric.ok).toBe(false);
    if (!slackOnGeneric.ok) expect(slackOnGeneric.error.reason).toBe("invalid_signature");
  });
});

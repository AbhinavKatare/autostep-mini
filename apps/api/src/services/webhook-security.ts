import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { err, ok, type Result } from "../result.js";

export const WEBHOOK_SOURCES = ["slack", "generic"] as const;
export type WebhookSource = (typeof WEBHOOK_SOURCES)[number];

export const WebhookSourceSchema = z.enum(WEBHOOK_SOURCES);

export const MAX_WEBHOOK_AGE_MS = 5 * 60 * 1000; // 5 minutes

export interface WebhookVerificationInput {
  readonly source: WebhookSource;
  readonly rawBody: Buffer;
  readonly signatureHeader?: string;
  readonly timestampHeader?: string;
  readonly secret?: string;
  readonly nowMs?: number;
  readonly maxAgeMs?: number;
}

export type WebhookRejectionReason =
  | "missing_secret"
  | "missing_timestamp"
  | "invalid_timestamp"
  | "replay_expired"
  | "missing_signature"
  | "invalid_signature";

export interface WebhookVerificationFailure {
  readonly reason: WebhookRejectionReason;
  readonly message: string;
}

function parseTimestampMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num <= 0) {
      return null;
    }
    // Unix epoch seconds (< 1e12) vs milliseconds
    return num < 1_000_000_000_000 ? Math.round(num * 1000) : Math.round(num);
  }

  const parsedMs = Date.parse(trimmed);
  return Number.isNaN(parsedMs) ? null : parsedMs;
}

function computeHmacSha256Hex(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

function timingSafeHexEqual(actualHex: string, expectedHex: string): boolean {
  if (
    actualHex.length !== expectedHex.length ||
    actualHex.length === 0 ||
    actualHex.length % 2 !== 0 ||
    !/^[0-9a-f]+$/i.test(actualHex)
  ) {
    return false;
  }

  const actualBuf = Buffer.from(actualHex.toLowerCase(), "hex");
  const expectedBuf = Buffer.from(expectedHex.toLowerCase(), "hex");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }

  return timingSafeEqual(actualBuf, expectedBuf);
}

export function signWebhookPayload(params: {
  readonly secret: string;
  readonly timestamp: string;
  readonly rawBody: string | Buffer;
  readonly format?: "sha256" | "raw" | "slack_v0";
}): string {
  const bodyStr = Buffer.isBuffer(params.rawBody)
    ? params.rawBody.toString("utf8")
    : params.rawBody;
  const format = params.format ?? "sha256";

  if (format === "slack_v0") {
    const hex = computeHmacSha256Hex(params.secret, `v0:${params.timestamp}:${bodyStr}`);
    return `v0=${hex}`;
  }

  const hex = computeHmacSha256Hex(params.secret, `${params.timestamp}.${bodyStr}`);
  return format === "raw" ? hex : `sha256=${hex}`;
}

function verifySignatureAgainstCandidates(
  source: WebhookSource,
  secret: string,
  timestampRaw: string,
  rawBody: Buffer,
  signatureRaw: string
): boolean {
  const trimmedSig = signatureRaw.trim();
  const bodyStr = rawBody.toString("utf8");
  const canonicalHex = computeHmacSha256Hex(secret, `${timestampRaw}.${bodyStr}`);

  if (trimmedSig.startsWith("sha256=")) {
    const providedHex = trimmedSig.slice("sha256=".length);
    return timingSafeHexEqual(providedHex, canonicalHex);
  }

  if (source === "slack" && trimmedSig.startsWith("v0=")) {
    const slackHex = computeHmacSha256Hex(secret, `v0:${timestampRaw}:${bodyStr}`);
    const providedHex = trimmedSig.slice("v0=".length);
    return timingSafeHexEqual(providedHex, slackHex);
  }

  return timingSafeHexEqual(trimmedSig, canonicalHex);
}

export function verifyWebhookRequest(
  input: WebhookVerificationInput
): Result<void, WebhookVerificationFailure> {
  if (input.secret === undefined || input.secret.trim().length === 0) {
    return err({
      reason: "missing_secret",
      message: "Webhook verification failed: WEBHOOK_SECRET is not configured"
    });
  }

  if (input.timestampHeader === undefined || input.timestampHeader.trim().length === 0) {
    return err({
      reason: "missing_timestamp",
      message: "Missing required webhook timestamp header"
    });
  }

  const timestampMs = parseTimestampMs(input.timestampHeader);
  if (timestampMs === null) {
    return err({
      reason: "invalid_timestamp",
      message: "Invalid webhook timestamp header"
    });
  }

  const nowMs = input.nowMs ?? Date.now();
  const maxAgeMs = input.maxAgeMs ?? MAX_WEBHOOK_AGE_MS;
  if (Math.abs(nowMs - timestampMs) > maxAgeMs) {
    return err({
      reason: "replay_expired",
      message: "Webhook timestamp outside allowed 5-minute window"
    });
  }

  if (input.signatureHeader === undefined || input.signatureHeader.trim().length === 0) {
    return err({
      reason: "missing_signature",
      message: "Missing required X-Signature header"
    });
  }

  const sigValid = verifySignatureAgainstCandidates(
    input.source,
    input.secret,
    input.timestampHeader.trim(),
    input.rawBody,
    input.signatureHeader
  );

  if (!sigValid) {
    return err({
      reason: "invalid_signature",
      message: "Invalid webhook HMAC-SHA256 signature"
    });
  }

  return ok(undefined);
}

function computeHmacSha256RawHex(secret: string, rawBody: Buffer): string {
  return createHmac("sha256", secret).update(rawBody).digest("hex");
}

export function signGitHubWebhookPayload(secret: string, rawBody: string | Buffer): string {
  const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");
  return `sha256=${computeHmacSha256RawHex(secret, buf)}`;
}

export interface GitHubWebhookVerificationInput {
  readonly rawBody: Buffer;
  readonly signatureHeader?: string;
  readonly secret?: string;
}

export function verifyGitHubWebhookSignature(
  input: GitHubWebhookVerificationInput
): Result<void, WebhookVerificationFailure> {
  if (input.secret === undefined || input.secret.trim().length === 0) {
    return err({
      reason: "missing_secret",
      message: "GitHub webhook verification failed: GITHUB_WEBHOOK_SECRET is not configured"
    });
  }

  if (input.signatureHeader === undefined || input.signatureHeader.trim().length === 0) {
    return err({
      reason: "missing_signature",
      message: "Missing required X-Hub-Signature-256 header"
    });
  }

  const trimmed = input.signatureHeader.trim();
  if (!trimmed.startsWith("sha256=")) {
    return err({
      reason: "invalid_signature",
      message: 'Invalid X-Hub-Signature-256 header format; expected "sha256=<hex>"'
    });
  }

  const providedHex = trimmed.slice("sha256=".length);
  const expectedHex = computeHmacSha256RawHex(input.secret, input.rawBody);
  if (!timingSafeHexEqual(providedHex, expectedHex)) {
    return err({
      reason: "invalid_signature",
      message: "Invalid X-Hub-Signature-256 HMAC-SHA256 signature"
    });
  }

  return ok(undefined);
}

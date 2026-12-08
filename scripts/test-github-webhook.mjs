#!/usr/bin/env node
/**
 * Local GitHub webhook self-test.
 *
 * Signs a sample "issues opened" delivery with GITHUB_WEBHOOK_SECRET and posts it to the
 * local API three times:
 *   1. valid signature          -> expect 202 accepted
 *   2. wrong signature          -> expect 401, logged as invalid
 *   3. duplicate delivery id    -> expect 202 with duplicate: true (processed once)
 *
 * The secret is read from .env and never printed.
 */
import { createHmac, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

async function loadDotenv() {
  try {
    const content = await readFile(resolve(REPO_ROOT, ".env"), "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0 || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq === -1) continue;
      const key = line.slice(0, eq).trim();
      if (key.length === 0 || process.env[key] !== undefined) continue;
      process.env[key] = line
        .slice(eq + 1)
        .trim()
        .replace(/^["']|["']$/g, "");
    }
  } catch {
    // Values may come from the shell instead.
  }
}

const results = [];
function record(ok, name, detail) {
  results.push({ ok, name, detail });
  process.stdout.write(`${ok ? "PASS" : "FAIL"}  ${name.padEnd(22)} ${detail ?? ""}\n`);
}

function sign(secret, rawBody) {
  return `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
}

/**
 * Replays an existing issue so the triage handler can read and label-filter it.
 * Read-only: this script refuses to run unless DRY_RUN=true.
 */
async function loadSampleIssue(repo) {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) return null;
  const res = await fetch(
    `https://api.github.com/repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=10`,
    {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "autostep-webhook-selftest"
      },
      signal: AbortSignal.timeout(15_000)
    }
  );
  if (!res.ok) return null;
  const items = await res.json();
  const issue = items.find((item) => item.pull_request === undefined);
  return issue ?? null;
}

function buildPayload(repo, issue) {
  const now = new Date().toISOString();
  return JSON.stringify({
    action: "opened",
    repository: { id: 987654321, full_name: repo },
    sender: { login: "autostep-webhook-selftest", type: "User" },
    issue: {
      id: issue.id,
      number: issue.number,
      title: issue.title,
      body: issue.body ?? "(no body)",
      state: issue.state ?? "open",
      html_url: issue.html_url,
      created_at: issue.created_at ?? now,
      updated_at: issue.updated_at ?? now,
      closed_at: issue.closed_at ?? null,
      user: { login: "autostep-webhook-selftest", type: "User" },
      labels: issue.labels ?? []
    }
  });
}

async function post(base, { rawBody, signature, deliveryId, eventName }) {
  const res = await fetch(`${base}/api/v1/webhooks/github`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": eventName,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": signature
    },
    body: rawBody,
    signal: AbortSignal.timeout(15_000)
  });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

async function main() {
  await loadDotenv();

  const base = `http://127.0.0.1:${process.env.API_PORT || "4000"}`;
  const secret = process.env.GITHUB_WEBHOOK_SECRET?.trim();
  const repo = (process.env.GITHUB_REPOS ?? "").split(",")[0]?.trim();

  process.stdout.write("GitHub webhook self-test\n");
  process.stdout.write("────────────────────────────────────────────────────────────\n");

  if (!secret) {
    record(false, "config", "GITHUB_WEBHOOK_SECRET is empty in .env; cannot sign a delivery.");
    process.exitCode = 1;
    return;
  }
  if (!repo) {
    record(false, "config", "GITHUB_REPOS is empty in .env; cannot build a sample payload.");
    process.exitCode = 1;
    return;
  }

  if ((process.env.DRY_RUN ?? "").trim().toLowerCase() !== "true") {
    record(
      false,
      "config",
      "DRY_RUN is not true in .env; refusing to replay an existing issue because this would write labels/comments to GitHub."
    );
    process.exitCode = 1;
    return;
  }

  const sample = await loadSampleIssue(repo);
  if (sample === null) {
    record(false, "config", `could not load an existing issue from ${repo} with GITHUB_TOKEN`);
    process.exitCode = 1;
    return;
  }

  const deliveryId = randomUUID();
  const issueNumber = sample.number;
  const rawBody = buildPayload(repo, sample);
  const signature = sign(secret, rawBody);
  process.stdout.write(
    `Replaying existing issue ${repo}#${issueNumber} "${String(sample.title).slice(0, 60)}" in dry-run mode\n`
  );

  // 1. Valid signature
  const valid = await post(base, { rawBody, signature, deliveryId, eventName: "issues" });
  if (valid.status === 202 && valid.body?.signature_valid === true && valid.body?.duplicate === false) {
    record(true, "valid signature", `202 accepted (event_id ${valid.body.event_id}, delivery ${deliveryId})`);
  } else {
    record(false, "valid signature", `expected 202 with signature_valid=true, got ${valid.status} ${JSON.stringify(valid.body)}`);
  }

  // 2. Wrong signature — must be rejected and logged as invalid
  const bad = await post(base, {
    rawBody,
    signature: `sha256=${"0".repeat(64)}`,
    deliveryId: randomUUID(),
    eventName: "issues"
  });
  if (bad.status === 401 && bad.body?.error?.code === "UNAUTHORIZED") {
    record(true, "wrong signature", "401 UNAUTHORIZED (delivery recorded with signature_valid=false)");
  } else {
    record(false, "wrong signature", `expected 401 UNAUTHORIZED, got ${bad.status} ${JSON.stringify(bad.body)}`);
  }

  // 3. Same delivery id again — accepted but not processed twice
  const duplicate = await post(base, { rawBody, signature, deliveryId, eventName: "issues" });
  if (duplicate.status === 202 && duplicate.body?.duplicate === true) {
    record(
      true,
      "duplicate delivery",
      `202 duplicate=true (duplicate_of_event_id ${duplicate.body.duplicate_of_event_id})`
    );
  } else {
    record(false, "duplicate delivery", `expected 202 duplicate=true, got ${duplicate.status} ${JSON.stringify(duplicate.body)}`);
  }

  // 4. Give the async processor a moment, then read back the audit trail
  await new Promise((resolveWait) => setTimeout(resolveWait, 2500));
  try {
    const eventsRes = await fetch(`${base}/api/v1/webhooks/events?source=github&limit=10`, {
      signal: AbortSignal.timeout(10_000)
    });
    const events = await eventsRes.json();
    const ours = (events.items ?? []).filter(
      (item) => item.payload?.issue?.number === issueNumber
    );
    const invalidLogged = ours.some((item) => item.signature_valid === false);
    record(
      invalidLogged,
      "invalid logged",
      invalidLogged
        ? "rejected delivery stored in webhook_events with signature_valid=false"
        : "rejected delivery was not found in webhook_events"
    );
    const processed = ours.find(
      (item) =>
        item.signature_valid === true &&
        item.result !== null &&
        item.result?.status !== "duplicate_ignored"
    );
    if (processed?.result !== undefined && processed?.result !== null) {
      record(true, "processed result", JSON.stringify(processed.result).slice(0, 400));
    } else {
      record(false, "processed result", "delivery accepted but no processing result recorded");
    }
  } catch (cause) {
    record(false, "audit trail", `could not read /api/v1/webhooks/events (${cause instanceof Error ? cause.message : String(cause)})`);
  }

  // 5. Show the dry-run triage outcome for this delivery
  try {
    const runsRes = await fetch(`${base}/api/v1/automations/triage-runs?limit=5`, {
      signal: AbortSignal.timeout(10_000)
    });
    const runs = await runsRes.json();
    const run = (runs.items ?? []).find((item) => item.issue_number === issueNumber);
    if (run !== undefined) {
      record(
        true,
        "triage run",
        `status=${run.status} dry_run=${run.dry_run} category=${run.category} priority=${run.priority} labels=[${run.applied_labels.join(", ")}] comment_posted=${run.comment_posted} slack_notified=${run.slack_notified}`
      );
    } else {
      record(
        false,
        "triage run",
        "no github_issue_triage run for this delivery; deploy the triage automation first (see docs/LIVE_DEMO.md)"
      );
    }
  } catch (cause) {
    record(false, "triage run", `could not read /api/v1/automations/triage-runs (${cause instanceof Error ? cause.message : String(cause)})`);
  }

  const failed = results.filter((item) => !item.ok).length;
  process.stdout.write("────────────────────────────────────────────────────────────\n");
  process.stdout.write(`Summary: ${results.length - failed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main().catch((cause) => {
  process.stderr.write(
    `test-github-webhook crashed: ${cause instanceof Error ? cause.message : String(cause)}\n`
  );
  process.exitCode = 1;
});

#!/usr/bin/env node
/**
 * Pre-flight check for live Autostep demos.
 *
 * Verifies the GitHub token + repo list, Groq, Slack, the GitHub webhook path
 * (through the tunnel when DEMO_TUNNEL_URL is set), and the ML service.
 * Prints PASS / FAIL / WARN lines and exits non-zero if any check fails.
 */
import { createHmac, randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const TIMEOUT_MS = 12_000;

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
    // No .env is fine; values may come from the shell.
  }
}

const results = [];
function record(status, name, detail) {
  results.push({ status, name, detail });
  const label = status.padEnd(4);
  process.stdout.write(`${label}  ${name.padEnd(20)} ${detail ?? ""}\n`);
}

async function fetchWithTimeout(url, init = {}) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
}

function apiBaseUrl() {
  return `http://127.0.0.1:${process.env.API_PORT || "4000"}`;
}

async function checkApi() {
  try {
    const res = await fetchWithTimeout(`${apiBaseUrl()}/api/v1/health`);
    if (!res.ok) {
      record("FAIL", "API", `${apiBaseUrl()} returned HTTP ${res.status}. Start it with "pnpm dev".`);
      return false;
    }
    record("PASS", "API", `${apiBaseUrl()} is responding`);
    return true;
  } catch (cause) {
    record(
      "FAIL",
      "API",
      `Cannot reach ${apiBaseUrl()} (${cause instanceof Error ? cause.message : String(cause)}). Start it with "pnpm dev".`
    );
    return false;
  }
}

async function checkGitHubToken() {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    record("FAIL", "GitHub token", "GITHUB_TOKEN is empty. Set a fine-grained token in .env.");
    return;
  }

  try {
    const res = await fetchWithTimeout("https://api.github.com/user", {
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "autostep-demo-check"
      }
    });
    if (res.status === 401) {
      record("FAIL", "GitHub token", "Rejected (401). The token is invalid or expired.");
      return;
    }
    if (!res.ok) {
      record("FAIL", "GitHub token", `GitHub returned HTTP ${res.status} for GET /user.`);
      return;
    }
    const body = await res.json();
    const scopes = res.headers.get("x-oauth-scopes");
    record(
      "PASS",
      "GitHub token",
      `authenticated as ${body.login ?? "unknown"}${scopes ? ` (classic scopes: ${scopes})` : ""}`
    );
  } catch (cause) {
    record(
      "FAIL",
      "GitHub token",
      `Could not reach api.github.com (${cause instanceof Error ? cause.message : String(cause)}).`
    );
  }
}

async function checkGitHubRepos() {
  const token = process.env.GITHUB_TOKEN?.trim();
  const repos = (process.env.GITHUB_REPOS ?? "")
    .split(",")
    .map((repo) => repo.trim())
    .filter((repo) => repo.length > 0);

  if (repos.length === 0) {
    record("FAIL", "GitHub repos", "GITHUB_REPOS is empty (expected owner/repo, comma-separated).");
    return;
  }
  if (!token) {
    record("WARN", "GitHub repos", "Skipped because GITHUB_TOKEN is missing.");
    return;
  }

  for (const repo of repos) {
    try {
      const res = await fetchWithTimeout(`https://api.github.com/repos/${repo}`, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "autostep-demo-check"
        }
      });
      if (!res.ok) {
        record("FAIL", `Repo ${repo}`, `GitHub returned HTTP ${res.status}. Check the name and token access.`);
        continue;
      }
      const body = await res.json();
      const perms = body.permissions ?? {};
      const canWrite = perms.admin || perms.maintain || perms.push || perms.triage;
      if (canWrite) {
        record("PASS", `Repo ${repo}`, "reachable; token can apply triage labels/comments");
      } else {
        record(
          "WARN",
          `Repo ${repo}`,
          "reachable read-only; auto-triage cannot add labels or comments with this token"
        );
      }
    } catch (cause) {
      record(
        "FAIL",
        `Repo ${repo}`,
        `Request failed (${cause instanceof Error ? cause.message : String(cause)}).`
      );
    }
  }
}

async function checkGroq() {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) {
    record("FAIL", "Groq", "GROQ_API_KEY is empty. Triage and labeling will run without the LLM.");
    return;
  }
  const model = process.env.GROQ_MODEL?.trim() || "llama-3.3-70b-versatile";

  try {
    const res = await fetchWithTimeout("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "Reply with the single word OK." }],
        max_tokens: 5,
        temperature: 0
      })
    });
    if (res.status === 401) {
      record("FAIL", "Groq", "Rejected (401). GROQ_API_KEY is invalid.");
      return;
    }
    if (res.status === 429) {
      record("FAIL", "Groq", "Rate limited (429). Wait or check the account quota.");
      return;
    }
    if (res.status === 404 || res.status === 400) {
      let detail = "";
      try {
        const payload = await res.json();
        detail = typeof payload?.error?.message === "string" ? payload.error.message : "";
      } catch {
        // Non-JSON error body; the status still identifies the failure.
      }
      record(
        "FAIL",
        "Groq",
        `Model "${model}" was rejected (HTTP ${res.status})${detail ? `: ${detail}` : "."} ` +
          "Set GROQ_MODEL to a model this key can use (GET https://api.groq.com/openai/v1/models, for example openai/gpt-oss-120b)."
      );
      return;
    }
    if (!res.ok) {
      record("FAIL", "Groq", `Groq returned HTTP ${res.status}.`);
      return;
    }
    const body = await res.json();
    const reply = body.choices?.[0]?.message?.content?.trim();
    record("PASS", "Groq", `${model} responded${reply ? ` ("${reply.slice(0, 20)}")` : ""}`);
  } catch (cause) {
    record(
      "FAIL",
      "Groq",
      `Could not reach api.groq.com (${cause instanceof Error ? cause.message : String(cause)}).`
    );
  }
}

async function checkSlack() {
  const url = process.env.SLACK_WEBHOOK_URL?.trim();
  if (!url) {
    record(
      "WARN",
      "Slack webhook",
      "SLACK_WEBHOOK_URL is empty (log-only mode): triage writes the Slack message to the API log instead of posting it"
    );
    return;
  }
  try {
    const res = await fetchWithTimeout(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Autostep demo:check — Slack webhook verified." })
    });
    if (!res.ok) {
      record("FAIL", "Slack webhook", `Slack returned HTTP ${res.status}. Regenerate the webhook URL.`);
      return;
    }
    record("PASS", "Slack webhook", "test message delivered");
  } catch (cause) {
    record(
      "FAIL",
      "Slack webhook",
      `Request failed (${cause instanceof Error ? cause.message : String(cause)}).`
    );
  }
}

async function checkWebhookDelivery() {
  const secret = process.env.GITHUB_WEBHOOK_SECRET?.trim();
  if (!secret) {
    record("FAIL", "Webhook delivery", "GITHUB_WEBHOOK_SECRET is empty; signed delivery cannot be verified.");
    return;
  }

  const tunnel = process.env.DEMO_TUNNEL_URL?.trim()?.replace(/\/+$/, "");
  const base = tunnel && tunnel.length > 0 ? tunnel : apiBaseUrl();
  const rawBody = JSON.stringify({ zen: "Autostep demo:check ping", hook_id: 1 });
  const signature = `sha256=${createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;

  try {
    const res = await fetchWithTimeout(`${base}/api/v1/webhooks/github`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "ping",
        "x-github-delivery": `demo-check-${randomUUID()}`,
        "x-hub-signature-256": signature
      },
      body: rawBody
    });

    if (res.status === 202 || res.status === 200) {
      if (tunnel && tunnel.length > 0) {
        record("PASS", "Webhook delivery", `signed ping accepted through ${tunnel} (HTTP ${res.status})`);
      } else {
        record(
          "WARN",
          "Webhook delivery",
          `signed ping accepted locally (HTTP ${res.status}); set DEMO_TUNNEL_URL to verify the public tunnel`
        );
      }
      return;
    }

    const text = (await res.text()).slice(0, 180);
    record("FAIL", "Webhook delivery", `HTTP ${res.status}: ${text || "no body"}`);
  } catch (cause) {
    record(
      "FAIL",
      "Webhook delivery",
      `Could not deliver to ${base} (${cause instanceof Error ? cause.message : String(cause)}).`
    );
  }
}

async function checkMl() {
  const base = (process.env.ML_SERVICE_URL?.trim() || "http://127.0.0.1:8000").replace(/\/+$/, "");
  try {
    const res = await fetchWithTimeout(`${base}/health`);
    if (!res.ok) {
      record("FAIL", "ML service", `${base}/health returned HTTP ${res.status}. Start it with "pnpm dev".`);
      return;
    }
    record("PASS", "ML service", `${base} is responding`);
  } catch (cause) {
    record(
      "FAIL",
      "ML service",
      `Cannot reach ${base} (${cause instanceof Error ? cause.message : String(cause)}). Start it with "pnpm dev".`
    );
  }
}

async function countJsonFiles(dir) {
  try {
    const entries = await readdir(dir);
    return {
      count: entries.filter((entry) => entry.endsWith(".json")).length,
      has: (name) => entries.includes(name)
    };
  } catch {
    return { count: 0, has: () => false };
  }
}

async function checkRecordedCache() {
  const demoDir = process.env.DEMO_CACHE_DIR?.trim()
    ? resolve(REPO_ROOT, process.env.DEMO_CACHE_DIR.trim())
    : resolve(REPO_ROOT, "data/demo-cache");
  const llmDir = resolve(REPO_ROOT, "data/.llm-cache");

  const [demoFiles, llmFiles] = await Promise.all([countJsonFiles(demoDir), countJsonFiles(llmDir)]);
  const hasTriageFixture = demoFiles.has("github-triage-classification.json");

  if (!hasTriageFixture) {
    record(
      "WARN",
      "Recorded cache",
      "no triage fixture yet; run one live triage before the demo so recorded mode has a fallback"
    );
    return;
  }
  record("PASS", "Recorded cache", `${demoFiles.count} GitHub/fixture files, ${llmFiles.count} cached LLM responses`);
}

async function main() {
  await loadDotenv();

  process.stdout.write("Autostep live demo check\n");
  process.stdout.write("────────────────────────────────────────────────────────────\n");

  await checkApi();
  await checkGitHubToken();
  await checkGitHubRepos();
  await checkGroq();
  await checkSlack();
  await checkWebhookDelivery();
  await checkMl();
  await checkRecordedCache();

  const failed = results.filter((item) => item.status === "FAIL").length;
  const warned = results.filter((item) => item.status === "WARN").length;
  const passed = results.filter((item) => item.status === "PASS").length;

  process.stdout.write("────────────────────────────────────────────────────────────\n");
  process.stdout.write(
    `Summary: ${passed} passed, ${failed} failed, ${warned} warnings\n`
  );
  if (failed > 0) {
    process.stdout.write("Fix the FAIL lines above before starting the live demo.\n");
    process.exitCode = 1;
  }
}

main().catch((cause) => {
  process.stderr.write(`demo:check crashed: ${cause instanceof Error ? cause.message : String(cause)}\n`);
  process.exitCode = 1;
});

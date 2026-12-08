#!/usr/bin/env node
/**
 * Starts a Cloudflare quick tunnel to the local API and prints the exact values to paste
 * into the GitHub repo webhook. Quick-tunnel URLs change on every restart.
 *
 * Usage: pnpm tunnel
 */
import { spawn, spawnSync } from "node:child_process";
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
    // Fall back to the shell environment.
  }
}

function printBanner(publicUrl) {
  const payloadUrl = `${publicUrl}/api/v1/webhooks/github`;
  process.stdout.write(
    [
      "",
      "================================================================",
      " Cloudflare quick tunnel is live",
      ` Public URL  : ${publicUrl}`,
      ` Payload URL : ${payloadUrl}`,
      " Content type: application/json",
      " Secret      : GITHUB_WEBHOOK_SECRET from your .env (run: grep -c '^GITHUB_WEBHOOK_SECRET=' .env)",
      " Events      : Issues + Pull requests",
      ` Health      : ${publicUrl}/api/v1/health`,
      "",
      " This URL changes every time you restart the tunnel. Update the",
      " GitHub webhook Payload URL after every restart.",
      "",
      " For demo:check to test the public path, run it in another shell with:",
      `   DEMO_TUNNEL_URL=${publicUrl} pnpm demo:check`,
      "================================================================",
      ""
    ].join("\n")
  );
}

/**
 * A freshly installed cloudflared is only on PATH in new terminals, so also probe the
 * standard Windows install locations before giving up.
 */
function resolveCloudflaredBin() {
  const candidates = [
    "cloudflared",
    ...(process.platform === "win32"
      ? [
          "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
          "C:\\Program Files\\cloudflared\\cloudflared.exe"
        ]
      : ["/usr/local/bin/cloudflared", "/opt/homebrew/bin/cloudflared"])
  ];
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["--version"], { stdio: "ignore" });
    if (probe.status === 0) {
      return candidate;
    }
  }
  return "cloudflared";
}

async function main() {
  await loadDotenv();
  const port = process.env.API_PORT || "4000";
  const localUrl = `http://127.0.0.1:${port}`;
  const bin = resolveCloudflaredBin();

  process.stdout.write(`Starting cloudflared quick tunnel to ${localUrl} ...\n`);

  const child = spawn(bin, ["tunnel", "--url", localUrl, "--no-autoupdate"], {
    stdio: ["ignore", "pipe", "pipe"]
  });

  let found = false;
  let sawOutput = false;

  const onChunk = (chunk) => {
    const text = chunk.toString();
    sawOutput = true;
    process.stdout.write(text);
    if (found) return;
    const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (match !== null) {
      found = true;
      printBanner(match[0]);
    }
  };

  child.stdout.on("data", onChunk);
  child.stderr.on("data", onChunk);

  child.on("error", (cause) => {
    if (cause.code === "ENOENT") {
      process.stderr.write(
        [
          "",
          "cloudflared is not installed or not on PATH.",
          "",
          "Windows (winget):  winget install --id Cloudflare.cloudflared --accept-source-agreements --accept-package-agreements",
          "macOS (brew):      brew install cloudflared",
          "Debian/Ubuntu:     see https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/",
          "",
          "Then open a new terminal and run: pnpm tunnel",
          ""
        ].join("\n")
      );
    } else {
      process.stderr.write(`Failed to start cloudflared: ${cause.message}\n`);
    }
    process.exitCode = 1;
  });

  child.on("exit", (code, signal) => {
    if (!found && !sawOutput) {
      process.stderr.write(`cloudflared exited before printing a URL (code ${code ?? "null"}, signal ${signal ?? "none"}).\n`);
    } else {
      process.stdout.write(`\ncloudflared stopped (code ${code ?? "null"}).\n`);
    }
    process.exitCode = code ?? (found ? 0 : 1);
  });

  const stop = () => {
    child.kill();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main().catch((cause) => {
  process.stderr.write(`tunnel crashed: ${cause instanceof Error ? cause.message : String(cause)}\n`);
  process.exitCode = 1;
});

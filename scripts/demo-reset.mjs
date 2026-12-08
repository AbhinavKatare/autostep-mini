import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const API_URL = (process.env.API_URL || "http://127.0.0.1:4000").replace(/\/+$/, "");
const seedSample = !process.argv.includes("--empty");

async function isApiHealthy() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${API_URL}/api/v1/health`, { signal: controller.signal });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function resetViaApi() {
  const res = await fetch(`${API_URL}/api/v1/dev/reset-demo`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ seed_sample: seedSample })
  });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(`POST /api/v1/dev/reset-demo failed (${res.status}): ${JSON.stringify(body)}`);
  }
  process.stdout.write(
    `[demo:reset] Cleared analysis/deployments/ROI via API` +
      (seedSample
        ? ` and re-seeded ${body.activities_inserted} raw sample activities.\n`
        : " (empty DB).\n")
  );
}

function resetOffline() {
  const isWin = process.platform === "win32";
  const dbReset = spawnSync("pnpm", ["db:reset"], { cwd: ROOT, stdio: "inherit", shell: isWin });
  if (dbReset.status !== 0) {
    throw new Error("pnpm db:reset failed");
  }
  if (seedSample) {
    const seed = spawnSync("node", ["scripts/seed.mjs"], {
      cwd: ROOT,
      stdio: "inherit",
      shell: isWin
    });
    if (seed.status !== 0) {
      throw new Error("node scripts/seed.mjs failed");
    }
  }
}

async function main() {
  if (await isApiHealthy()) {
    await resetViaApi();
  } else {
    resetOffline();
  }
}

main().catch((cause) => {
  const message = cause instanceof Error ? cause.message : String(cause);
  process.stderr.write(`[demo:reset] Error: ${message}\n`);
  process.exit(1);
});

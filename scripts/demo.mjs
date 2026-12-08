const API_URL = (process.env.API_URL || "http://127.0.0.1:4000").replace(/\/+$/, "");
const WEB_URL = (process.env.WEB_URL || "http://localhost:3000").replace(/\/+$/, "");
const POLL_INTERVAL_MS = 1000;
const MAX_WAIT_MS = 120_000;

async function apiJson(path, init) {
  const res = await fetch(`${API_URL}${path}`, init);
  const text = await res.text();
  let json = {};
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = { raw: text };
    }
  }
  if (!res.ok) {
    throw new Error(
      `${init?.method || "GET"} ${path} failed (${res.status}): ${JSON.stringify(json)}`
    );
  }
  return json;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  try {
    await apiJson("/api/v1/health");
  } catch {
    process.stderr.write(
      `[demo] Cannot reach Autostep API at ${API_URL}.\n` +
        `       Start the stack first with "pnpm dev" or "docker compose up -d", then re-run "pnpm run demo".\n`
    );
    process.exit(1);
  }

  process.stdout.write("[demo] 1/4 Loading sample activity logs...\n");
  const loaded = await apiJson("/api/v1/activities/load-sample", { method: "POST" });
  process.stdout.write(`       -> ${loaded.inserted} inserted, ${loaded.skipped} skipped\n`);

  process.stdout.write("[demo] 2/4 Triggering ML embedding + clustering + ranking pipeline...\n");
  const runStart = await apiJson("/api/v1/analysis/run", { method: "POST" });
  const startedAt = Date.now();
  let runStatus = runStart;

  while (runStatus.status === "running" || runStatus.status === "queued") {
    if (Date.now() - startedAt > MAX_WAIT_MS) {
      throw new Error(`Timed out waiting for analysis run #${runStart.id}`);
    }
    await sleep(POLL_INTERVAL_MS);
    runStatus = await apiJson(`/api/v1/analysis/runs/${runStart.id}`);
  }

  if (runStatus.status !== "completed") {
    throw new Error(`Analysis run #${runStart.id} ended with status "${runStatus.status}"`);
  }
  process.stdout.write(`       -> Analysis run #${runStatus.id} completed\n`);

  const opps = await apiJson("/api/v1/opportunities?limit=5");
  const top = opps.items?.[0];
  if (!top) {
    throw new Error("No automation opportunities produced by analysis run.");
  }
  process.stdout.write(
    `       -> Top opportunity #1: "${top.cluster.label}" (cluster #${top.cluster.id}, ${top.estimated_weekly_savings_hours.toFixed(1)}h/wk est. savings)\n`
  );

  process.stdout.write("[demo] 3/4 Deploying automation for top cluster...\n");
  const deployed = await apiJson("/api/v1/automations/deploy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cluster_id: top.cluster.id })
  });
  process.stdout.write(`       -> Automation #${deployed.automation.id} deployed\n`);

  process.stdout.write(
    "[demo] 4/4 Simulating 4 weeks of illustrative post-deployment data (dev)...\n"
  );
  const sim = await apiJson("/api/v1/dev/simulate-after-data", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cluster_id: top.cluster.id, weeks: 4 })
  });
  const metrics = sim.roi?.metrics;
  process.stdout.write(
    `       -> Illustrative simulation (${sim.weeks_simulated} weeks, ${sim.simulated_webhook_runs_inserted} runs, ` +
      `${metrics?.reduction_pct ?? 0}% workload reduction, ${metrics?.roi ?? 0}x ROI)\n\n` +
      `[demo] Ready! Open ${WEB_URL} (Overview, /opportunities, /roi, /agent, /activity).\n`
  );
}

main().catch((cause) => {
  const message = cause instanceof Error ? cause.message : String(cause);
  process.stderr.write(`[demo] Error: ${message}\n`);
  process.exit(1);
});

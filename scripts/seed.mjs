import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const API_URL = (process.env.API_URL || "http://127.0.0.1:4000").replace(/\/+$/, "");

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

async function seedViaHttp() {
  const res = await fetch(`${API_URL}/api/v1/activities/load-sample`, { method: "POST" });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(`API load-sample failed (${res.status}): ${JSON.stringify(body)}`);
  }
  process.stdout.write(
    `[seed] Loaded sample dataset via API (${body.inserted} inserted, ${body.skipped} skipped)\n`
  );
}

async function seedDirectlyInSqlite() {
  const apiImport = (relPath) => import(pathToFileURL(resolve(ROOT, relPath)).href);
  const { openDatabase } = await apiImport("apps/api/dist/db/client.js");
  const { applyMigrations } = await apiImport("apps/api/dist/db/migrator.js");
  const { resolveDatabasePath } = await apiImport("apps/api/dist/db/paths.js");
  const { DEFAULT_SAMPLE_ACTIVITY_PATH, loadSampleActivitiesFromFile } = await apiImport(
    "apps/api/dist/services/activity-import.js"
  );

  const dbPathRes = resolveDatabasePath();
  if (!dbPathRes.ok) {
    throw new Error(dbPathRes.error);
  }

  const dbRes = openDatabase(dbPathRes.value);
  if (!dbRes.ok) {
    throw dbRes.error;
  }

  try {
    const migRes = applyMigrations(dbRes.value.db);
    if (!migRes.ok) {
      throw migRes.error;
    }
    const seedRes = await loadSampleActivitiesFromFile(
      dbRes.value.db,
      DEFAULT_SAMPLE_ACTIVITY_PATH
    );
    if (!seedRes.ok) {
      throw new Error(seedRes.error.message);
    }
    process.stdout.write(
      `[seed] Loaded sample dataset into ${dbPathRes.value} (${seedRes.value.inserted} inserted, ${seedRes.value.skipped} skipped)\n`
    );
  } finally {
    dbRes.value.sqlite.close();
  }
}

async function main() {
  if (await isApiHealthy()) {
    await seedViaHttp();
  } else {
    await seedDirectlyInSqlite();
  }
}

main().catch((cause) => {
  const message = cause instanceof Error ? cause.message : String(cause);
  process.stderr.write(`[seed] Error: ${message}\n`);
  process.exit(1);
});

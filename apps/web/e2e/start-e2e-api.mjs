import { rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../../api/dist/config.js";
import { openDatabase } from "../../api/dist/db/client.js";
import { applyMigrations } from "../../api/dist/db/migrator.js";
import { ok } from "../../api/dist/result.js";
import { buildServer } from "../../api/dist/server.js";

const E2E_DIR = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = resolve(E2E_DIR, "..");
const TMP_DIR = resolve(WEB_DIR, ".tmp-e2e");
const DB_PATH = resolve(TMP_DIR, "autostep-e2e.db");
const API_PORT = Number(process.env.E2E_API_PORT ?? "4010");
const WEB_ORIGIN = process.env.E2E_WEB_ORIGIN ?? "http://127.0.0.1:3100,http://localhost:3100";

function embedText(text) {
  const lower = text.toLowerCase();
  if (
    lower.includes("lead") ||
    lower.includes("crm") ||
    lower.includes("form") ||
    lower.includes("hubspot")
  ) {
    return new Float32Array([1, 0, 0]);
  }
  if (
    lower.includes("invoice") ||
    lower.includes("expense") ||
    lower.includes("approval") ||
    lower.includes("billing")
  ) {
    return new Float32Array([0, 1, 0]);
  }
  return new Float32Array([0, 0, 1]);
}

function dominantAxis(embedding) {
  let bestIndex = 0;
  let bestVal = -Infinity;
  for (let i = 0; i < embedding.length; i += 1) {
    const value = embedding[i] ?? 0;
    if (value > bestVal) {
      bestVal = value;
      bestIndex = i;
    }
  }
  return bestIndex;
}

function createDeterministicMlClient() {
  return {
    async embed(input) {
      return ok({
        embeddings: input.texts.map(embedText),
        model: "e2e-deterministic-minilm",
        dimension: 3
      });
    },
    async cluster(input) {
      const buckets = new Map();
      for (let i = 0; i < input.ids.length; i += 1) {
        const id = input.ids[i];
        const vec = input.embeddings[i];
        if (!id || !vec) {
          continue;
        }
        const axis = dominantAxis(vec);
        const list = buckets.get(axis) ?? [];
        list.push(id);
        buckets.set(axis, list);
      }

      const clusters = [];
      const noise = [];
      let nextClusterId = 0;

      for (const ids of buckets.values()) {
        if (ids.length >= 2) {
          clusters.push({
            clusterId: nextClusterId,
            size: ids.length,
            ids,
            representativeIds: ids.slice(0, 5)
          });
          nextClusterId += 1;
        } else {
          noise.push(...ids);
        }
      }

      if (clusters.length === 0 && input.ids.length >= 2) {
        clusters.push({
          clusterId: 0,
          size: input.ids.length,
          ids: [...input.ids],
          representativeIds: input.ids.slice(0, 5)
        });
        noise.length = 0;
      }

      return ok({
        clusters,
        noise,
        distanceThreshold: input.distanceThreshold ?? 0.35,
        minClusterSize: input.minClusterSize ?? 2
      });
    }
  };
}

async function main() {
  rmSync(TMP_DIR, { recursive: true, force: true });

  const configResult = loadConfig({
    NODE_ENV: "test",
    LOG_LEVEL: "warn",
    API_PORT: String(API_PORT),
    WEB_ORIGIN,
    DATABASE_PATH: DB_PATH
  });

  if (!configResult.ok) {
    throw new Error(`Invalid E2E API config: ${configResult.error}`);
  }

  const dbResult = openDatabase(DB_PATH);
  if (!dbResult.ok) {
    throw dbResult.error;
  }

  const migrationResult = applyMigrations(dbResult.value.db);
  if (!migrationResult.ok) {
    throw migrationResult.error;
  }

  const serverResult = await buildServer({
    config: configResult.value,
    dbClient: dbResult.value,
    mlClient: createDeterministicMlClient()
  });

  if (!serverResult.ok) {
    throw serverResult.error;
  }

  const app = serverResult.value;

  const shutdown = async () => {
    await app.close();
    dbResult.value.sqlite.close();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });

  await app.listen({ host: "127.0.0.1", port: API_PORT });
  process.stdout.write(`E2E API listening on http://127.0.0.1:${API_PORT}\n`);
}

main().catch((cause) => {
  const message = cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);
  process.stderr.write(`${message}\n`);
  process.exit(1);
});

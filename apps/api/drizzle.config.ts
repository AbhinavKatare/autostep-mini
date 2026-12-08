import { isAbsolute, resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import { defineConfig } from "drizzle-kit";

const configDir = typeof __dirname === "string" ? __dirname : import.meta.dirname;
const repoRoot = resolve(configDir, "../..");
loadDotenv({ path: resolve(repoRoot, ".env") });

const rawDatabasePath = process.env["DATABASE_PATH"]?.trim() || "data/autostep.db";
const databaseUrl = isAbsolute(rawDatabasePath)
  ? rawDatabasePath
  : resolve(repoRoot, rawDatabasePath);

export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: databaseUrl
  },
  strict: true,
  verbose: true
});

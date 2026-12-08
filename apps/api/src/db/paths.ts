import { isAbsolute, resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
import { err, ok, type Result } from "../result.js";

export const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
export const MIGRATIONS_DIR = resolve(import.meta.dirname, "../../drizzle");

const DatabasePathSchema = z.string().trim().min(1).default("data/autostep.db");

export function resolveDatabasePath(rawPath?: string): Result<string, string> {
  loadDotenv({ path: resolve(REPO_ROOT, ".env") });

  const candidate = rawPath ?? process.env["DATABASE_PATH"];
  const parsed = DatabasePathSchema.safeParse(candidate);
  if (!parsed.success) {
    const message = parsed.error.issues.map((issue) => issue.message).join("; ");
    return err(`Invalid DATABASE_PATH: ${message}`);
  }

  const resolved = isAbsolute(parsed.data) ? parsed.data : resolve(REPO_ROOT, parsed.data);
  return ok(resolved);
}

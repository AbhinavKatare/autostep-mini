import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { err, ok, type Result } from "../result.js";
import { openDatabase, type Db } from "./client.js";
import { MIGRATIONS_DIR } from "./paths.js";

export function applyMigrations(db: Db): Result<void, Error> {
  try {
    migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    return ok(undefined);
  } catch (cause: unknown) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    return err(error);
  }
}

export function runMigrations(databasePath: string): Result<void, Error> {
  const clientResult = openDatabase(databasePath);
  if (!clientResult.ok) {
    return clientResult;
  }

  const { db, sqlite } = clientResult.value;
  try {
    return applyMigrations(db);
  } finally {
    sqlite.close();
  }
}

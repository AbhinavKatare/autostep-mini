import { rmSync } from "node:fs";
import { err, ok, type Result } from "../result.js";
import { runMigrations } from "./migrator.js";
import { resolveDatabasePath } from "./paths.js";

function removeDatabaseFiles(databasePath: string): Result<void, Error> {
  const targets = [databasePath, `${databasePath}-wal`, `${databasePath}-shm`];
  try {
    for (const target of targets) {
      rmSync(target, { force: true });
    }
    return ok(undefined);
  } catch (cause: unknown) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    return err(error);
  }
}

function main(): void {
  const pathResult = resolveDatabasePath();
  if (!pathResult.ok) {
    process.stderr.write(`${pathResult.error}\n`);
    process.exit(1);
  }

  const removeResult = removeDatabaseFiles(pathResult.value);
  if (!removeResult.ok) {
    process.stderr.write(`Failed to remove database files: ${removeResult.error.message}\n`);
    process.exit(1);
  }

  const migrationResult = runMigrations(pathResult.value);
  if (!migrationResult.ok) {
    process.stderr.write(`Migration failed after reset: ${migrationResult.error.message}\n`);
    process.exit(1);
  }

  process.stdout.write(`Reset and migrated SQLite database at ${pathResult.value}\n`);
}

main();

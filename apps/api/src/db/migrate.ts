import { runMigrations } from "./migrator.js";
import { resolveDatabasePath } from "./paths.js";

function main(): void {
  const pathResult = resolveDatabasePath();
  if (!pathResult.ok) {
    process.stderr.write(`${pathResult.error}\n`);
    process.exit(1);
  }

  const migrationResult = runMigrations(pathResult.value);
  if (!migrationResult.ok) {
    process.stderr.write(`Migration failed: ${migrationResult.error.message}\n`);
    process.exit(1);
  }

  process.stdout.write(`Applied SQLite migrations to ${pathResult.value}\n`);
}

main();

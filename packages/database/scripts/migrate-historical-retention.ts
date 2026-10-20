import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient } from "../src/client/index.js";
import { applyHistoricalRetentionMigrations } from "../src/migrations/historical-retention.js";
import { runMigrationCommand } from "../src/migrations/migrate.js";

const config = loadDatabaseToolingConfig();
const name = decodeURIComponent(new URL(config.databaseUrl).pathname.slice(1));
// This delivery authorizes disposable validation only. Original-database use needs
// a separately reviewed gate change after backup, review and execution approval.
if (
  config.appEnv !== "test" ||
  config.migrationDeploymentContext !== "test" ||
  !config.allowDestructiveTestDatabase ||
  !/^[a-z][a-z0-9_]*_test(?:_vitest_[a-f0-9]{16})?$/.test(name)
) {
  throw new Error(
    "Historical-retention CLI requires an explicitly authorized disposable *_test database",
  );
}
await runMigrationCommand(config, async () => {
  const client = createDatabaseClient({ databaseUrl: config.databaseUrl });
  try {
    await applyHistoricalRetentionMigrations({
      database: client.db,
      migrationsFolder: fileURLToPath(new URL("../src/migrations", import.meta.url)),
    });
  } finally {
    await client.close();
  }
});

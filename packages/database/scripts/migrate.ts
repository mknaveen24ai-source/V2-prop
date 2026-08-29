import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient } from "../src/client/index.js";
import { applyMigrations, runMigrationCommand } from "../src/migrations/migrate.js";

const config = loadDatabaseToolingConfig();
const migrationsFolder = fileURLToPath(new URL("../src/migrations", import.meta.url));

await runMigrationCommand(config, async () => {
  const client = createDatabaseClient({ databaseUrl: config.databaseUrl });

  try {
    await applyMigrations({ database: client.db, migrationsFolder });
  } finally {
    await client.close();
  }
});

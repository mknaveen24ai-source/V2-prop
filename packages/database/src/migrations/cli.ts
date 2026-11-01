import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient } from "../client/index.js";
import { applyMigrations, runMigrationCommand } from "./migrate.js";

// DV-01: one entry point for `pnpm db:migrate` (tsx, src/) and the deploy `migrate` job (node,
// dist/). The SQL stays in src/migrations, which resolves the same from both locations.
const config = loadDatabaseToolingConfig();
const migrationsFolder = fileURLToPath(new URL("../../src/migrations", import.meta.url));

const result = await runMigrationCommand(
  config,
  async () => {
    const client = createDatabaseClient({ databaseUrl: config.databaseUrl });

    try {
      await applyMigrations({
        database: client.db,
        migrationsFolder,
        lockTimeoutMilliseconds: config.migrationLockTimeoutSeconds * 1_000,
      });
    } finally {
      await client.close();
    }
  },
  migrationsFolder,
);
console.info(JSON.stringify({ event: "DATABASE_MIGRATIONS", result, appEnv: config.appEnv }));

import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient } from "../client/index.js";
import { runRollingBootstrapJob } from "../operations/rolling-bootstrap.js";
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

// DEPLOY-BOOT: 0066 seeds the rolling authority as PREPARING and API, Worker and Engine refuse to start until it is
// LIVE. After a successful apply, an EMPTY database (a fresh install) is activated here, so `api`, `worker` and `engine`
// can keep `depends_on: migrate`. A database that holds data is left untouched: the job still exits 0 and logs one
// ROLLING_CUTOVER_REQUIRED line (the services then refuse to boot by design until the reviewed cutover). Any other
// bootstrap failure exits non-zero. `MIGRATION_MODE=check` never activates anything.
if (result === "applied") {
  let outcome: Awaited<ReturnType<typeof runRollingBootstrapJob>>;
  try {
    outcome = await runRollingBootstrapJob({
      databaseUrl: config.databaseUrl,
      appEnv: config.appEnv,
    });
  } catch (error: unknown) {
    outcome = {
      ok: false,
      record: {
        event: "ROLLING_BOOTSTRAP_FAILED",
        appEnv: config.appEnv,
        code: "BOOTSTRAP_UNAVAILABLE",
        message: error instanceof Error ? error.message : "unknown",
      },
    };
  }
  const line = JSON.stringify(outcome.record);
  if (!outcome.ok) {
    console.error(line);
    process.exitCode = 1;
  } else if (outcome.record["event"] === "ROLLING_CUTOVER_REQUIRED") console.warn(line);
  else console.info(line);
}

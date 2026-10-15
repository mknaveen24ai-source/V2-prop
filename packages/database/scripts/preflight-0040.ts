import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { createDatabaseClient } from "../src/client/index.js";
import { inspectMigration0040 } from "../src/operations/migration-0040-preflight.js";
const config = loadDatabaseToolingConfig();
// MIGRATION_MODE must explicitly remain check even though this script has no migration writer.
if (config.migrationMode !== "check") throw new Error("Preflight requires MIGRATION_MODE=check");
const database = createDatabaseClient({
  databaseUrl: config.databaseUrl,
  pool: { max: 1, connectionTimeoutMillis: 3000 },
});
try {
  const report = await inspectMigration0040(
    database,
    fileURLToPath(new URL("../src/migrations", import.meta.url)),
    (process.env["PREFLIGHT_ENGINE_RUNTIME_ROLES"] ?? "")
      .split(",")
      .map((role) => role.trim())
      .filter(Boolean),
  );
  console.info(JSON.stringify(report, null, 2));
  if (report.blockers.length) process.exitCode = 1;
} catch {
  console.error(
    JSON.stringify({
      event: "MIGRATION_0040_PREFLIGHT_FAILED",
      action:
        "Check schema compatibility, read grants and connectivity. No financial data was changed.",
    }),
  );
  process.exitCode = 1;
} finally {
  await database.close();
}

import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { DatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import {
  hasCompatibilityLineage,
  MIGRATION_LOCK,
  readMigrationHistory,
  verifyCompatibilityMigrations,
} from "./historical-retention.js";

export interface ApplyMigrationsOptions<Schema extends Record<string, unknown>> {
  readonly database: NodePgDatabase<Schema>;
  readonly migrationsFolder: string;
}

export async function applyMigrations<Schema extends Record<string, unknown>>(
  options: ApplyMigrationsOptions<Schema>,
): Promise<void> {
  await options.database.transaction(async (transaction) => {
    await transaction.execute(sql`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`);
    if (await hasCompatibilityLineage(transaction)) {
      await verifyCompatibilityMigrations(transaction, options.migrationsFolder);
      return;
    }
    const migrations = readMigrationFiles({ migrationsFolder: options.migrationsFolder });
    const history = await readMigrationHistory(transaction);
    if (history.length > migrations.length) throw new Error("UNKNOWN_STANDARD_MIGRATION_HISTORY");
    for (const [idx, row] of history.entries()) {
      const migration = migrations[idx];
      if (
        !migration ||
        migration.folderMillis !== Number(row.created_at) ||
        migration.hash !== row.hash
      ) {
        throw new Error("UNKNOWN_STANDARD_MIGRATION_HISTORY");
      }
    }
    // Drizzle's migrator consumes the transaction's dialect/session and uses a nested
    // transaction (savepoint), preserving its canonical SQL/journal behavior while
    // sharing the compatibility runner's lock and connection.
    await migrate(transaction as unknown as NodePgDatabase<Schema>, {
      migrationsFolder: options.migrationsFolder,
    });
  });
}

export type MigrationCommandResult = "checked" | "applied";

export async function runMigrationCommand(
  config: DatabaseToolingConfig,
  apply: () => Promise<void>,
): Promise<MigrationCommandResult> {
  if (config.migrationMode === "check") {
    return "checked";
  }

  await apply();
  return "applied";
}

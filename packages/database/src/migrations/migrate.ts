import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { DatabaseToolingConfig } from "@propfirm/config/database-tooling";

export interface ApplyMigrationsOptions<Schema extends Record<string, unknown>> {
  readonly database: NodePgDatabase<Schema>;
  readonly migrationsFolder: string;
}

export function applyMigrations<Schema extends Record<string, unknown>>(
  options: ApplyMigrationsOptions<Schema>,
): Promise<void> {
  return migrate(options.database, { migrationsFolder: options.migrationsFolder });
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

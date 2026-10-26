import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { DatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";

/** Advisory-lock key every runner takes (pg_try_advisory_xact_lock) before touching the schema. */
export const MIGRATION_LOCK = 1_790_001_047;

interface MigrationHistoryRow {
  readonly hash: string;
  readonly created_at: string | number;
}

async function readMigrationHistory(
  transaction: Pick<NodePgDatabase<Record<string, unknown>>, "execute">,
): Promise<MigrationHistoryRow[]> {
  const exists = await transaction.execute(
    sql`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`,
  );
  if (!exists.rows[0]?.["present"]) return [];
  // Also block writers that do not honor our advisory lock from changing the applied
  // history while this transaction verifies it against the journal.
  await transaction.execute(
    sql`LOCK TABLE drizzle.__drizzle_migrations IN SHARE ROW EXCLUSIVE MODE`,
  );
  const result = await transaction.execute(
    sql`SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`,
  );
  return result.rows as unknown as MigrationHistoryRow[];
}

export interface ApplyMigrationsOptions<Schema extends Record<string, unknown>> {
  readonly database: NodePgDatabase<Schema>;
  readonly migrationsFolder: string;
  /** DB-03: how long to wait for a concurrent runner's lock before refusing to run. */
  readonly lockTimeoutMilliseconds?: number;
}

const DEFAULT_LOCK_TIMEOUT_MILLISECONDS = 120_000;
const LOCK_POLL_MILLISECONDS = 500;

/**
 * DB-03: migrations run only while this transaction holds the migration advisory lock. A
 * concurrent runner (another deploy's `migrate` job) is waited for a bounded time, then the run
 * is refused with MIGRATION_LOCK_UNAVAILABLE before any statement touches the schema.
 */
async function acquireMigrationLock(
  transaction: Pick<NodePgDatabase<Record<string, unknown>>, "execute">,
  timeoutMilliseconds: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMilliseconds;
  for (;;) {
    const result = await transaction.execute(
      sql`SELECT pg_try_advisory_xact_lock(${MIGRATION_LOCK}) AS locked`,
    );
    if (result.rows[0]?.["locked"] === true) return;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error("MIGRATION_LOCK_UNAVAILABLE");
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(LOCK_POLL_MILLISECONDS, remaining)),
    );
  }
}

export async function applyMigrations<Schema extends Record<string, unknown>>(
  options: ApplyMigrationsOptions<Schema>,
): Promise<void> {
  await options.database.transaction(async (transaction) => {
    await acquireMigrationLock(
      transaction,
      options.lockTimeoutMilliseconds ?? DEFAULT_LOCK_TIMEOUT_MILLISECONDS,
    );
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
    // sharing this runner's lock and connection.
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

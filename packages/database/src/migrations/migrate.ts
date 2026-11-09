import { readFile } from "node:fs/promises";
import { join } from "node:path";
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

/**
 * X8 / P2-R3: journaled migrations that were never shipped and may still be replaced. The mechanism is
 * kept for future drafts; Phase 6 landed the reviewed content of 0059 and 0060, so the list is empty.
 */
export const UNSHIPPED_DRAFT_MIGRATION_TAGS: readonly string[] = [];

export type UnshippedDraftMigrationReason = "APP_ENV_NOT_TEST" | "TEST_DATABASE_NAME_REQUIRED";

export class UnshippedDraftMigrationError extends Error {
  readonly code = "UNSHIPPED_DRAFT_MIGRATION" as const;

  constructor(
    readonly tags: readonly string[],
    readonly appEnv: string,
    readonly reason: UnshippedDraftMigrationReason = "APP_ENV_NOT_TEST",
  ) {
    super(
      reason === "APP_ENV_NOT_TEST"
        ? `UNSHIPPED_DRAFT_MIGRATION: ${tags.join(", ")} (unshipped drafts); apply is refused unless APP_ENV=test (APP_ENV=${appEnv})`
        : `UNSHIPPED_DRAFT_MIGRATION: ${tags.join(", ")} (unshipped drafts); with APP_ENV=test apply is refused unless the database name ends with _test`,
    );
    this.name = "UnshippedDraftMigrationError";
  }
}

function databaseNameOf(databaseUrl: string): string {
  try {
    return decodeURIComponent(new URL(databaseUrl).pathname.replace(/^\//, ""));
  } catch {
    // Fail closed: an unparseable URL has no provable `_test` database name.
    return "";
  }
}

async function listPresentDraftTags(
  migrationsFolder: string,
  draftTags: readonly string[],
): Promise<string[]> {
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as { readonly entries: readonly { readonly tag: string }[] };
  return journal.entries.map((entry) => entry.tag).filter((tag) => draftTags.includes(tag));
}

export async function runMigrationCommand(
  config: DatabaseToolingConfig,
  apply: () => Promise<void>,
  migrationsFolder: string,
  draftTags: readonly string[] = UNSHIPPED_DRAFT_MIGRATION_TAGS,
): Promise<MigrationCommandResult> {
  if (config.migrationMode === "check") {
    return "checked";
  }

  // A malformed or unreadable journal throws here, before apply(): the guard fails closed.
  const drafts = await listPresentDraftTags(migrationsFolder, draftTags);
  if (drafts.length > 0) {
    if (config.appEnv !== "test") {
      throw new UnshippedDraftMigrationError(drafts, config.appEnv, "APP_ENV_NOT_TEST");
    }
    // OI-1: APP_ENV=test is not proof of a disposable database; require the `_test` name too.
    if (!databaseNameOf(config.databaseUrl).endsWith("_test")) {
      throw new UnshippedDraftMigrationError(drafts, config.appEnv, "TEST_DATABASE_NAME_REQUIRED");
    }
  }

  await apply();
  return "applied";
}

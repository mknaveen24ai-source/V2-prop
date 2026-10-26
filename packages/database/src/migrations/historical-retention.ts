import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

export const HISTORICAL_RETENTION_LINEAGE = "historical-retention-v1";
export const MIGRATION_LOCK = 1_790_001_047;
export const HISTORICAL_0030 = Object.freeze({
  commit: "2c8f24a45ddd325d42a8a48144a9ab22038a29bf",
  sha256: "1d874e4fdcb11b51f0d337b2aceff3a78e1eff4b2e30a3adc606685bfb5c2336",
});
const DIRECTORY = "compatibility/historical-retention-v1";
const ORIGINAL_MANIFEST_SHA256 = "fec9ea57844ee682e2ebe6f6f979d8c665b581fa69db7af13aac184fdaf27dea";
const OPERATION_MANIFEST_SHA256 =
  "b85943f6a1785fe363e25a680253176a2aff458a0debd6d95a1a62956d4bf429";

export interface MigrationIdentity {
  readonly idx: number;
  readonly tag: string;
  readonly when: number;
  readonly sha256: string;
}
export interface MigrationHistoryRow {
  readonly hash: string;
  readonly created_at: string | number;
}
interface OriginalManifest {
  readonly baseline: string;
  readonly migrations: readonly MigrationIdentity[];
  readonly metadata: Readonly<Record<string, string>>;
}
interface Operation {
  readonly original: MigrationIdentity;
  readonly kind: "executed-original" | "superseded";
  readonly name: string;
  readonly hash: string;
  readonly contents: string;
}
interface Assets {
  readonly manifest: OriginalManifest;
  readonly operations: readonly Operation[];
  readonly preflight: string;
  readonly postflight: string;
  readonly completedValidation: string;
  readonly manifestHash: string;
}
export interface MigrationExecutor {
  execute(query: SQL): Promise<{ rows: Record<string, unknown>[] }>;
}
function digest(contents: string): string {
  return createHash("sha256").update(contents).digest("hex");
}
function reject(reason: string): never {
  throw new Error(`HISTORICAL_RETENTION_REJECTED: ${reason}`);
}

/** No timestamp maxima or blanket hash exception can authorize this lineage. */
export function verifyHistoricalPrefix(
  history: readonly MigrationHistoryRow[],
  migrations: readonly MigrationIdentity[],
): void {
  if (history.length !== 40) reject("starting history must contain exactly 0000–0039");
  for (let idx = 0; idx < 40; idx += 1) {
    const row = history[idx];
    const original = migrations[idx];
    if (!row || !original || original.idx !== idx || Number(row.created_at) !== original.when) {
      reject(`starting history order/timestamp mismatch at ${idx}`);
    }
    if (row.hash !== original.sha256 && !(idx === 30 && row.hash === HISTORICAL_0030.sha256)) {
      reject(`starting history checksum mismatch at ${idx}`);
    }
  }
}

export async function readMigrationHistory(
  executor: MigrationExecutor,
): Promise<MigrationHistoryRow[]> {
  const exists = await executor.execute(
    sql`SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS present`,
  );
  if (!exists.rows[0]?.["present"]) return [];
  // Also block writers that do not honor our advisory lock from changing the
  // authenticated prefix while this transaction executes or verifies its lineage.
  await executor.execute(sql`LOCK TABLE drizzle.__drizzle_migrations IN SHARE ROW EXCLUSIVE MODE`);
  const result = await executor.execute(
    sql`SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`,
  );
  return result.rows as unknown as MigrationHistoryRow[];
}

/** The ledger schema was named after the previous product until migration 0057. A database that
 * still carries that name took this path under the old code; it must keep selecting the
 * compatibility branch, where the missing renamed ledger fails closed, instead of being treated
 * as "no lineage" and handed to the standard Drizzle runner. */
const LEGACY_LEDGER_SCHEMA = "pipzora_migrations";

export async function hasCompatibilityLineage(executor: MigrationExecutor): Promise<boolean> {
  // Schema existence is deliberate: a missing/damaged ledger must never fall back to Drizzle.
  const result = await executor.execute(
    sql`SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname IN ('prop_venturas_migrations', ${LEGACY_LEDGER_SCHEMA})) AS present`,
  );
  return result.rows[0]?.["present"] === true;
}

async function loadAssets(folder: string): Promise<Assets> {
  const base = join(folder, DIRECTORY);
  const manifestContents = await readFile(join(base, "original-manifest.json"), "utf8");
  if (digest(manifestContents) !== ORIGINAL_MANIFEST_SHA256)
    reject("original manifest checksum changed");
  const operationManifestContents = await readFile(join(base, "operation-manifest.json"), "utf8");
  if (digest(operationManifestContents) !== OPERATION_MANIFEST_SHA256)
    reject("operation manifest checksum changed");
  const operationManifest = JSON.parse(operationManifestContents) as Record<string, string>;
  const manifest = JSON.parse(manifestContents) as OriginalManifest;
  if (
    manifest.baseline !== "c99e9b82c2ac9293bdb22d7b052452e688ef8601" ||
    manifest.migrations.length !== 48
  ) {
    reject("unknown original manifest");
  }
  const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
    entries: { idx: number; tag: string; when: number }[];
  };
  // A future original migration requires an explicit reviewed compatibility operation.
  // This guard is the future planner; it never silently re-enters Drizzle.
  if (journal.entries.length !== 48)
    reject("future migrations require an explicit compatibility plan");
  for (const original of manifest.migrations) {
    const entry = journal.entries[original.idx];
    if (
      !entry ||
      entry.idx !== original.idx ||
      entry.tag !== original.tag ||
      entry.when !== original.when
    ) {
      reject("original journal identity changed");
    }
    const contents = await readFile(join(folder, `${original.tag}.sql`), "utf8");
    if (digest(contents) !== original.sha256) reject(`original SQL changed: ${original.tag}`);
  }
  for (const [name, expected] of Object.entries(manifest.metadata)) {
    if (digest(await readFile(join(folder, name), "utf8")) !== expected)
      reject(`original metadata changed: ${name}`);
  }
  const operations: Operation[] = [];
  const checksums: Record<string, string> = {};
  for (const original of manifest.migrations.slice(40)) {
    const replacement =
      original.idx === 45
        ? "0045_retain_historical_catalog.sql"
        : original.idx === 47
          ? "0047_unlimited_canonical_evaluation.sql"
          : undefined;
    const name = replacement ?? `${original.tag}.sql`;
    const contents = await readFile(join(replacement ? base : folder, name), "utf8");
    if (replacement && digest(contents) !== operationManifest[name])
      reject(`compatibility SQL changed: ${name}`);
    operations.push({
      original,
      kind: replacement ? "superseded" : "executed-original",
      name,
      contents,
      hash: digest(contents),
    });
    checksums[name] = digest(contents);
  }
  const preflight = await readFile(join(base, "0000_validate_historical_catalog.sql"), "utf8");
  const postflight = await readFile(join(base, "9999_validate_preservation.sql"), "utf8");
  const completedValidation = await readFile(
    join(base, "9998_validate_completed_catalog.sql"),
    "utf8",
  );
  checksums["0000_validate_historical_catalog.sql"] = digest(preflight);
  checksums["9999_validate_preservation.sql"] = digest(postflight);
  checksums["9998_validate_completed_catalog.sql"] = digest(completedValidation);
  for (const name of [
    "0000_validate_historical_catalog.sql",
    "9998_validate_completed_catalog.sql",
    "9999_validate_preservation.sql",
  ]) {
    if (checksums[name] !== operationManifest[name]) reject(`compatibility SQL changed: ${name}`);
  }
  return {
    manifest,
    operations,
    preflight,
    postflight,
    completedValidation,
    manifestHash: digest(JSON.stringify({ original: digest(manifestContents), checksums })),
  };
}

/** Planning is read-only and refuses unknown future originals until reviewed mapping exists. */
export async function planHistoricalRetentionMigrations(folder: string): Promise<{
  lineage: typeof HISTORICAL_RETENTION_LINEAGE;
  manifestHash: string;
  operations: readonly { originalIdx: number; kind: string; name: string; hash: string }[];
}> {
  const assets = await loadAssets(folder);
  return {
    lineage: HISTORICAL_RETENTION_LINEAGE,
    manifestHash: assets.manifestHash,
    operations: assets.operations.map((operation) => ({
      originalIdx: operation.original.idx,
      kind: operation.kind,
      name: operation.name,
      hash: operation.hash,
    })),
  };
}

async function verifyLedger(executor: MigrationExecutor, assets: Assets): Promise<void> {
  const lineage = await executor.execute(
    sql`SELECT lineage, manifest_hash, prefix_hash, completed FROM prop_venturas_migrations.lineage`,
  );
  const row = lineage.rows[0];
  const history = await readMigrationHistory(executor);
  verifyHistoricalPrefix(history, assets.manifest.migrations);
  if (
    lineage.rows.length !== 1 ||
    row?.["lineage"] !== HISTORICAL_RETENTION_LINEAGE ||
    row["manifest_hash"] !== assets.manifestHash ||
    row["prefix_hash"] !== digest(JSON.stringify(history)) ||
    row["completed"] !== true
  )
    reject("partial, corrupt or unknown compatibility lineage");
  const ledger =
    await executor.execute(sql`SELECT original_idx, original_tag, original_hash, original_timestamp,
    operation_kind, operation_name, operation_hash FROM prop_venturas_migrations.compatibility_operations ORDER BY original_idx`);
  if (ledger.rows.length !== assets.operations.length) reject("partial compatibility ledger");
  for (const [idx, operation] of assets.operations.entries()) {
    const actual = ledger.rows[idx];
    if (
      !actual ||
      actual["original_idx"] !== operation.original.idx ||
      actual["original_tag"] !== operation.original.tag ||
      actual["original_hash"] !== operation.original.sha256 ||
      Number(actual["original_timestamp"]) !== operation.original.when ||
      actual["operation_kind"] !== operation.kind ||
      actual["operation_name"] !== operation.name ||
      actual["operation_hash"] !== operation.hash
    )
      reject("compatibility checksum/accounting mismatch");
  }
  await executor.execute(sql.raw(assets.completedValidation));
}

/** Called by the normal runner only after observing a durable lineage marker. */
export async function verifyCompatibilityMigrations(
  executor: MigrationExecutor,
  folder: string,
): Promise<void> {
  await verifyLedger(executor, await loadAssets(folder));
}

export interface HistoricalRetentionOptions<Schema extends Record<string, unknown>> {
  readonly database: NodePgDatabase<Schema>;
  readonly migrationsFolder: string;
  /** In-transaction failure injection for PostgreSQL rollback regression tests. */
  readonly afterOperation?: (originalIdx: number, transaction: MigrationExecutor) => Promise<void>;
}

export async function applyHistoricalRetentionMigrations<Schema extends Record<string, unknown>>(
  options: HistoricalRetentionOptions<Schema>,
): Promise<void> {
  const assets = await loadAssets(options.migrationsFolder);
  await options.database.transaction(async (transaction) => {
    const identity = await transaction.execute(sql`SELECT current_database() AS name`);
    if (
      !/^[a-z][a-z0-9_]*_test(?:_vitest_[a-f0-9]{16})?$/.test(String(identity.rows[0]?.["name"]))
    ) {
      reject("this implementation is authorized for disposable *_test databases only");
    }
    await transaction.execute(sql`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK})`);
    if (await hasCompatibilityLineage(transaction)) {
      await verifyLedger(transaction, assets);
      return;
    }
    const history = await readMigrationHistory(transaction);
    verifyHistoricalPrefix(history, assets.manifest.migrations);
    await transaction.execute(sql.raw(assets.preflight));
    await transaction.execute(
      sql.raw(`CREATE SCHEMA prop_venturas_migrations;
      CREATE TABLE prop_venturas_migrations.lineage (
        lineage text PRIMARY KEY CHECK(lineage='historical-retention-v1'),
        manifest_hash text NOT NULL, prefix_hash text NOT NULL, completed boolean NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp());
      CREATE TABLE prop_venturas_migrations.compatibility_operations (
        original_idx integer PRIMARY KEY CHECK(original_idx BETWEEN 40 AND 47),
        original_tag text NOT NULL, original_hash text NOT NULL, original_timestamp bigint NOT NULL,
        operation_kind text NOT NULL CHECK(operation_kind IN ('executed-original','superseded')),
        operation_name text NOT NULL, operation_hash text NOT NULL,
        executed_at timestamptz NOT NULL DEFAULT clock_timestamp());
      REVOKE ALL ON SCHEMA prop_venturas_migrations FROM PUBLIC;
      REVOKE ALL ON ALL TABLES IN SCHEMA prop_venturas_migrations FROM PUBLIC;`),
    );
    await transaction.execute(sql`INSERT INTO prop_venturas_migrations.lineage(lineage,manifest_hash,prefix_hash,completed)
      VALUES(${HISTORICAL_RETENTION_LINEAGE},${assets.manifestHash},${digest(JSON.stringify(history))},false)`);
    for (const operation of assets.operations) {
      // The full SQL file executes as authored, in original ordering, on this connection.
      await transaction.execute(sql.raw(operation.contents));
      await transaction.execute(sql`INSERT INTO prop_venturas_migrations.compatibility_operations
        (original_idx, original_tag, original_hash, original_timestamp, operation_kind, operation_name, operation_hash)
        VALUES(${operation.original.idx},${operation.original.tag},${operation.original.sha256},${operation.original.when},
        ${operation.kind},${operation.name},${operation.hash})`);
      await options.afterOperation?.(operation.original.idx, transaction);
    }
    await transaction.execute(sql.raw(assets.postflight));
    await transaction.execute(
      sql`UPDATE prop_venturas_migrations.lineage SET completed=true WHERE lineage=${HISTORICAL_RETENTION_LINEAGE}`,
    );
    await verifyLedger(transaction, assets);
  });
}

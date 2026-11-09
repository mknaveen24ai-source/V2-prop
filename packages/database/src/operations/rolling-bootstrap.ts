import type { Pool, QueryResultRow } from "pg";
import { createDatabaseClient } from "../client/create-database-client.js";
import { readAuthorityState, type LifecycleAuthoritySnapshot } from "./authority-generation.js";
import { applyAdoption } from "./rolling-adoption.js";
import {
  buildAdoptionManifest,
  readRunnerFacts,
  type AdoptionClass,
  type AdoptionManifest,
} from "./rolling-adoption-manifest.js";
import { ROLLING_ADOPTION_IMMUTABLE_TABLES, verifyAdoption } from "./rolling-adoption-verify.js";
import {
  ROLLING_ADOPTION_RUNNER_APPLICATION_NAME,
  abortFreeze,
  activateRollingAuthority,
  freezeRollingAuthority,
  type RollingCutoverOptions,
} from "./rolling-cutover.js";

/**
 * PV-ROLLING-MODEL-002 DEPLOY-BOOT: activation of the rolling authority generation on an EMPTY database.
 *
 * Migration 0066 seeds `lifecycle_authority_state` as PREPARING (generation 0), and API, Worker and Engine refuse to
 * start until it is LIVE. On a fresh install there is nothing to adopt, so the production migrate job runs this after
 * a successful apply: freeze -> adopt -> verify -> activate, each through the same guarded functions the reviewed
 * runner uses, in the runner's named sessions, under the same session fence and table locks.
 *
 *   - Only an empty database qualifies. Empty means the adoption manifest holds zero accounts and zero obligations (every
 *     class count is zero) AND no pinned money or trading evidence table (ROLLING_ADOPTION_IMMUTABLE_TABLES, minus the
 *     admin audit log and the migration-seeded price catalog) holds a row. The second rule catches a purchase with
 *     no trading account yet, which the manifest (keyed on trading accounts) cannot see.
 *   - A database with data is never touched here: the result is CUTOVER_REQUIRED, nothing was written, and the
 *     reviewed manual sequence (manifest, freeze, adopt, verify, activate with --confirm-environment) applies.
 *   - LIVE is a no-op. PREPARING is frozen and activated. A FROZEN row left behind by a crashed run is resumed when the
 *     database is still empty (activation re-checks the manifest and the fence). If a step fails after the freeze, the
 *     freeze is aborted back to PREPARING (best effort) and the original error is rethrown, so a rerun starts clean.
 *   - Two jobs at once are serialized by a session advisory lock held on a runner-named connection.
 */

/** Advisory lock key serializing bootstrap runs (the migration lock is 1_790_001_047). */
export const ROLLING_BOOTSTRAP_LOCK = 1_790_001_048;

const ADOPTION_CLASSES: readonly AdoptionClass[] = [
  "ADOPT_OPEN",
  "QUARANTINE_BLOCKING",
  "QUARANTINE_NONBLOCKING",
  "EXCLUDED",
];

/**
 * Pinned evidence tables whose rows never count as data: an operational log (`admin_audit_events`) and the price
 * catalog that migrations seed (`subscription_price_versions`, 10 rows on every fresh chain). A subscription that uses
 * a price version is still seen through `weekly_subscriptions`.
 */
const NOT_DATA_TABLES: ReadonlySet<string> = new Set([
  "admin_audit_events",
  "subscription_price_versions",
]);

/** Tables probed for rows by the emptiness rule (the pinned set; each name is a code constant, never user input). */
export const ROLLING_BOOTSTRAP_PROBED_TABLES: readonly string[] = Object.freeze(
  Object.keys(ROLLING_ADOPTION_IMMUTABLE_TABLES)
    .filter((table) => !NOT_DATA_TABLES.has(table))
    .sort(),
);

export interface RollingEmptinessAssessment {
  readonly empty: boolean;
  /** One short reason per violated rule; empty when `empty`. */
  readonly reasons: readonly string[];
  readonly classCounts: Readonly<Record<AdoptionClass, number>>;
}

/** Pure part of the rule: the manifest holds nothing and no probed table has a row. */
export function assessRollingEmptiness(
  built: AdoptionManifest,
  tablesWithRows: readonly string[],
): RollingEmptinessAssessment {
  const reasons: string[] = [];
  const counts = built.manifest.classCounts;
  for (const klass of ADOPTION_CLASSES)
    if (counts[klass] > 0) reasons.push(`${counts[klass]} ${klass} accounts`);
  if (built.manifest.accounts.length > 0 && reasons.length === 0)
    reasons.push(`${built.manifest.accounts.length} accounts`);
  if (built.manifest.obligations.length > 0)
    reasons.push(`${built.manifest.obligations.length} legacy obligations`);
  for (const table of [...tablesWithRows].sort()) reasons.push(`table ${table} has rows`);
  return { empty: reasons.length === 0, reasons, classCounts: counts };
}

/** Which probed tables hold at least one row (read-only, one `EXISTS` per table). */
export async function readTablesWithRows(pool: Pool): Promise<string[]> {
  const found: string[] = [];
  for (const table of ROLLING_BOOTSTRAP_PROBED_TABLES) {
    const row = (
      await pool.query<{ present: boolean } & QueryResultRow>(
        `SELECT EXISTS (SELECT 1 FROM public.${table}) AS present`,
      )
    ).rows[0];
    if (row?.present === true) found.push(table);
  }
  return found;
}

export type RollingBootstrapResult =
  | {
      readonly kind: "ACTIVATED";
      readonly state: LifecycleAuthoritySnapshot;
      readonly manifestSha256: string;
      /** True when a FROZEN row left by an earlier run was resumed instead of frozen here. */
      readonly resumedFrozen: boolean;
    }
  | { readonly kind: "ALREADY_LIVE"; readonly state: LifecycleAuthoritySnapshot }
  | {
      readonly kind: "CUTOVER_REQUIRED";
      readonly phase: LifecycleAuthoritySnapshot["phase"];
      readonly reasons: readonly string[];
      readonly classCounts: Readonly<Record<AdoptionClass, number>>;
    };

async function assess(pool: Pool): Promise<{
  built: AdoptionManifest;
  assessment: RollingEmptinessAssessment;
}> {
  const built = await buildAdoptionManifest(pool);
  const assessment = assessRollingEmptiness(built, await readTablesWithRows(pool));
  return { built, assessment };
}

/**
 * Activates the rolling authority on an empty database (see the header). Never writes unless the database is empty.
 * `pool` should carry the runner application name (the fence allows it) and allow at least three connections.
 */
export async function bootstrapEmptyRollingAuthority(
  pool: Pool,
  options: RollingCutoverOptions = {},
): Promise<RollingBootstrapResult> {
  const lock = await pool.connect();
  try {
    await lock.query("SELECT pg_advisory_lock($1::bigint)", [ROLLING_BOOTSTRAP_LOCK]);
    try {
      return await bootstrapLocked(pool, options);
    } finally {
      await lock.query("SELECT pg_advisory_unlock($1::bigint)", [ROLLING_BOOTSTRAP_LOCK]);
    }
  } finally {
    lock.release();
  }
}

async function bootstrapLocked(
  pool: Pool,
  options: RollingCutoverOptions,
): Promise<RollingBootstrapResult> {
  const before = await readAuthorityState(pool);
  if (before.phase === "LIVE") return { kind: "ALREADY_LIVE", state: before };

  const first = await assess(pool);
  if (!first.assessment.empty)
    return {
      kind: "CUTOVER_REQUIRED",
      phase: before.phase,
      reasons: first.assessment.reasons,
      classCounts: first.assessment.classCounts,
    };

  const resumedFrozen = before.phase === "FROZEN";
  if (!resumedFrozen) await freezeRollingAuthority(pool, options);
  try {
    // Re-read under the freeze: a row that arrived between the first read and the table locks ends the bootstrap.
    const frozen = resumedFrozen ? first : await assess(pool);
    if (!frozen.assessment.empty) {
      await abortFreeze(pool);
      return {
        kind: "CUTOVER_REQUIRED",
        phase: "PREPARING",
        reasons: frozen.assessment.reasons,
        classCounts: frozen.assessment.classCounts,
      };
    }
    const expectedSha = frozen.built.manifestSha256;
    await applyAdoption(pool, frozen.built, { expectedSha });
    const verification = await verifyAdoption(pool, { manifest: frozen.built });
    if (!verification.ok)
      throw new RollingBootstrapError(
        "BOOTSTRAP_VERIFY_FAILED",
        verification.failures.length > 0 ? verification.failures : ["verification failed"],
      );
    const activation = await activateRollingAuthority(pool, {
      ...options,
      expectedManifestSha256: expectedSha,
    });
    return {
      kind: "ACTIVATED",
      state: activation.state,
      manifestSha256: expectedSha,
      resumedFrozen,
    };
  } catch (error: unknown) {
    try {
      await abortFreeze(pool);
    } catch {
      // Already aborted, LIVE or unreachable: surface the original failure.
    }
    throw error;
  }
}

export class RollingBootstrapError extends Error {
  constructor(
    readonly code: "BOOTSTRAP_VERIFY_FAILED",
    readonly failures: readonly string[],
  ) {
    super(`${code}: ${failures.join("; ")}`);
    this.name = "RollingBootstrapError";
  }
}

// ---------------------------------------------------------------------------------------------
// The migrate job step
// ---------------------------------------------------------------------------------------------

/** Where the log line points: the document that describes the reviewed cutover. */
export const ROLLING_CUTOVER_RUNBOOK = "docs/08-infrastructure/rolling-model-release-runbook.md";

export interface RollingBootstrapJobInput {
  readonly databaseUrl: string;
  readonly appEnv: string;
}

export interface RollingBootstrapJobOutcome {
  /** True unless the bootstrap itself failed. CUTOVER_REQUIRED is exit-0 by design (the services refuse to boot instead). */
  readonly ok: boolean;
  /** The JSON log record to print (database name, migration count, class counts, result only). */
  readonly record: Readonly<Record<string, unknown>>;
}

/**
 * Runs after a successful migration apply (the migrate image entry). Opens its own runner-named connections, so no
 * migration session is left behind for the fence to count. Prints nothing itself; the caller logs `record`.
 */
export async function runRollingBootstrapJob(
  input: RollingBootstrapJobInput,
): Promise<RollingBootstrapJobOutcome> {
  const client = createDatabaseClient({
    databaseUrl: input.databaseUrl,
    pool: { application_name: ROLLING_ADOPTION_RUNNER_APPLICATION_NAME, max: 3 },
  });
  try {
    const facts = await readRunnerFacts(client.pool);
    const header = {
      database: facts.currentDatabase,
      migrations: facts.appliedMigrations,
      appEnv: input.appEnv,
    };
    try {
      const result = await bootstrapEmptyRollingAuthority(client.pool);
      if (result.kind === "CUTOVER_REQUIRED")
        return {
          ok: true,
          record: {
            event: "ROLLING_CUTOVER_REQUIRED",
            ...header,
            phase: result.phase,
            classCounts: result.classCounts,
            reasons: result.reasons.slice(0, 5),
            message: `ROLLING_CUTOVER_REQUIRED: the database holds data, so the rolling authority was not activated; API, Worker and Engine will refuse to start until the reviewed cutover is done (see ${ROLLING_CUTOVER_RUNBOOK})`,
          },
        };
      return {
        ok: true,
        record: {
          event: "ROLLING_BOOTSTRAP",
          ...header,
          result: result.kind,
          phase: result.state.phase,
          generation: result.state.generation,
        },
      };
    } catch (error: unknown) {
      return {
        ok: false,
        record: {
          event: "ROLLING_BOOTSTRAP_FAILED",
          ...header,
          code:
            typeof error === "object" && error !== null && "code" in error
              ? String(error.code)
              : "ERROR",
          message: error instanceof Error ? error.message : "unknown",
        },
      };
    }
  } finally {
    await client.close();
  }
}

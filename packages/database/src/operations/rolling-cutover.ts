import { randomUUID } from "node:crypto";
import type { Pool, QueryResultRow } from "pg";
import { listDueLifecycles, type DueLifecycleCandidate } from "./account-lifecycle-authority.js";
import {
  ROLLING_AUTHORITY_GENERATION,
  readAuthorityState,
  type LifecycleAuthoritySnapshot,
} from "./authority-generation.js";
import {
  buildAdoptionManifestFrom,
  inPoolTransaction,
  readAdoptionReview,
  type Queryable,
} from "./rolling-adoption-manifest.js";
import {
  captureAdoptionWatermark,
  verifyAdoption,
  type AdoptionWatermark,
} from "./rolling-adoption-verify.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9 (U2): freeze, activation and abort of the rolling authority generation (design 3, 5.4).
 *
 *   PREPARING --freeze--> FROZEN --activate--> LIVE        (FROZEN --abort--> PREPARING; LIVE is final)
 *
 * Freeze and activation run in this statement order, which is load bearing (review R1 M1):
 *
 *   1. `SET LOCAL lock_timeout` and `LOCK TABLE ... IN SHARE ROW EXCLUSIVE MODE` on the legacy money and trading
 *      tables. Neither statement takes the REPEATABLE READ snapshot (utility statements that need no snapshot:
 *      the snapshot starts at the first query), so the snapshot is taken only after every writer that was in
 *      flight has committed or aborted and no new writer can start until this transaction ends.
 *   2. the generation row `FOR UPDATE` (first snapshot-taking statement), then every snapshot-dependent read.
 *
 * Activation is one transaction: all preconditions, the catalog flip (R12) and the LIVE transition commit together
 * or not at all, so a refusal leaves the database FROZEN with nothing changed.
 *
 * Session fence (review R1 H1). Freeze and activation refuse while ANY other client session is connected to this
 * database, whatever its application name, except sessions of the runner itself:
 *   - the runner is identified by `application_name = ROLLING_ADOPTION_RUNNER_APPLICATION_NAME` (the adoption CLI
 *     sets it on its pool; its transaction connection is also excluded by pid);
 *   - every runtime pool (API `prop-venturas-api`, Worker `prop-venturas-worker`, Engine `prop-venturas-engine`,
 *     plus their readiness/health pools) is named, but the fence does not depend on the name: an unnamed session,
 *     a differently named session and a session of another role (whose name PostgreSQL hides) all refuse;
 *   - maintenance tooling (psql, pgAdmin, pg_dump, a migrator) is a client session like any other and must be
 *     disconnected first, or named explicitly through `allowedApplicationNames` by the operator who vouches for it;
 *   - background workers (autovacuum, WAL sender, logical replication) are not client backends and do not count;
 *   - a held Engine single-owner advisory lock refuses independently of the session rule.
 */

/** Application name of the adoption runner (the CLI pool); the only session class the fence always allows. */
export const ROLLING_ADOPTION_RUNNER_APPLICATION_NAME = "rolling-adoption-cli";

/** Tables whose writers are blocked (SHARE ROW EXCLUSIVE) for the duration of a freeze or activation transaction. */
export const ROLLING_CUTOVER_LOCKED_TABLES = Object.freeze([
  "billing_obligations",
  "payments",
  "weekly_subscriptions",
  "billing_periods",
  "risk_breaches",
  "orders",
  "trade_executions",
  "payout_requests",
] as const);

/** Default bound on waiting for in-flight writers; a timeout is a refusal, never a retry loop. */
export const ROLLING_CUTOVER_LOCK_TIMEOUT_MILLISECONDS = 5_000;

/** The Engine advisory lock key (apps/engine postgres-engine-ownership.ts): (hashtext(database), hashtext(name)). */
const ENGINE_OWNERSHIP_LOCK_NAME = "propfirm-v2-single-engine-owner";

export interface RollingCutoverOptions {
  /** Extra application names the operator vouches for (for example a maintenance tool). Default none. */
  readonly allowedApplicationNames?: readonly string[];
  /** Bound on waiting for the table locks. Default ROLLING_CUTOVER_LOCK_TIMEOUT_MILLISECONDS. */
  readonly lockTimeoutMilliseconds?: number;
}

export type RollingAuthorityRefusalCode =
  | "FREEZE_NOT_PREPARING"
  | "FREEZE_ACTIVE_SESSIONS"
  | "FREEZE_LOCK_TIMEOUT"
  | "FREEZE_DRAIN_PRECONDITION"
  | "ABORT_NOT_FROZEN"
  | "ACTIVATION_NOT_FROZEN"
  | "ACTIVATION_MANIFEST_MISMATCH"
  | "ACTIVATION_VERIFY_FAILED"
  | "ACTIVATION_QUARANTINE_ACTIVE"
  | "ACTIVATION_OBLIGATION_UNDISPOSED"
  | "ACTIVATION_DUE_LIFECYCLES"
  | "ACTIVATION_PENDING_REVIEW"
  | "ACTIVATION_DRAIN_PRECONDITION"
  | "ACTIVATION_ACTIVE_SESSIONS"
  | "ACTIVATION_LOCK_TIMEOUT"
  | "ACTIVATION_ALREADY_LIVE_OTHER_MANIFEST"
  | "ACTIVATION_CATALOG_PRECONDITION";

/** Exact equality of two PostgreSQL numeric texts ("10000.00000000" equals "10000"); never converts to a JS float. */
export function numericTextEquals(left: string, right: string): boolean {
  const canonical = (value: string): string => {
    const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(value.trim());
    if (match === null) throw new RangeError(`not a numeric text: ${value}`);
    const integer = match[2]!.replace(/^0+(?=\d)/, "");
    const fraction = (match[3] ?? "").replace(/0+$/, "");
    const magnitude = fraction.length > 0 ? `${integer}.${fraction}` : integer;
    return magnitude === "0" ? "0" : `${match[1]}${magnitude}`;
  };
  return canonical(left) === canonical(right);
}

export class RollingAuthorityRefusedError extends Error {
  constructor(
    readonly code: RollingAuthorityRefusalCode,
    readonly failures: readonly string[],
  ) {
    super(`${code}: ${failures.join("; ")}`);
    this.name = "RollingAuthorityRefusedError";
  }
}

const SHA256 = /^[0-9a-f]{64}$/;

async function lockState(q: Queryable): Promise<LifecycleAuthoritySnapshot> {
  // First statement of the transaction: the row lock is taken before any snapshot-dependent read.
  await q.query("SELECT singleton FROM lifecycle_authority_state WHERE singleton FOR UPDATE", []);
  return readAuthorityState(q);
}

/**
 * Client sessions of this database that are not the caller and not the runner (see the fence rule above). Returns one
 * entry per distinct application name; an unnamed or hidden name is reported as "(unnamed)".
 */
export async function readForeignApplicationSessions(
  q: Queryable,
  options: Pick<RollingCutoverOptions, "allowedApplicationNames"> = {},
): Promise<string[]> {
  const allowed = [
    ROLLING_ADOPTION_RUNNER_APPLICATION_NAME,
    ...(options.allowedApplicationNames ?? []),
  ];
  if (allowed.some((name) => name.length === 0))
    throw new Error("an allowed application name must not be empty");
  return (
    await q.query<{ name: string } & QueryResultRow>(
      `SELECT DISTINCT COALESCE(NULLIF(application_name, ''), '(unnamed)') AS name FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
          AND COALESCE(application_name, '') <> ALL ($1::text[])`,
      [allowed],
    )
  ).rows
    .map((row) => row.name)
    .sort(); // code-unit order: independent of the database collation
}

/** True while a session of this database holds the Engine single-owner advisory lock. */
export async function isEngineOwnershipLockHeld(q: Queryable): Promise<boolean> {
  return (
    ((
      await q.query(
        `SELECT 1 FROM pg_locks l JOIN pg_database d ON d.oid = l.database
          WHERE l.locktype = 'advisory' AND l.granted AND d.datname = current_database()
            AND l.classid = hashtext(current_database())::oid AND l.objid = hashtext($1::text)::oid
            AND l.pid <> pg_backend_pid()`,
        [ENGINE_OWNERSHIP_LOCK_NAME],
      )
    ).rowCount ?? 0) > 0
  );
}

/**
 * LIVE is final (a trigger refuses any update), so an unlocked read of it is safe. Once LIVE, a repeated freeze or
 * activation must answer from the generation row alone: the legacy tables belong to the running system and are not
 * locked by a no-op or a refusal.
 */
async function isLive(pool: Pool): Promise<boolean> {
  return (await readAuthorityState(pool)).phase === "LIVE";
}

/** Every reason the "no old process" fence refuses (empty when the database is quiet). */
async function fenceFailures(q: Queryable, options: RollingCutoverOptions): Promise<string[]> {
  const failures = (await readForeignApplicationSessions(q, options)).map(
    (name) => `session ${name}`,
  );
  if (await isEngineOwnershipLockHeld(q)) failures.push("the Engine single-owner lock is held");
  return failures;
}

/**
 * Statement 1 and 2 of a cutover transaction: bound the lock wait, then take SHARE ROW EXCLUSIVE on the legacy
 * tables. Writers (ROW EXCLUSIVE) queue behind it and in-flight writers must finish first. A timeout is refused.
 */
async function lockCutoverTables(
  q: Queryable,
  refusal: "FREEZE_LOCK_TIMEOUT" | "ACTIVATION_LOCK_TIMEOUT",
  options: RollingCutoverOptions,
): Promise<void> {
  const timeout = options.lockTimeoutMilliseconds ?? ROLLING_CUTOVER_LOCK_TIMEOUT_MILLISECONDS;
  if (!Number.isSafeInteger(timeout) || timeout <= 0)
    throw new Error("lockTimeoutMilliseconds must be a positive safe integer");
  // SET LOCAL and LOCK TABLE take no snapshot; a SELECT (even set_config) would start the REPEATABLE READ snapshot.
  await q.query(`SET LOCAL lock_timeout = '${timeout}ms'`, []);
  try {
    await q.query(
      `LOCK TABLE ${ROLLING_CUTOVER_LOCKED_TABLES.join(", ")} IN SHARE ROW EXCLUSIVE MODE`,
      [],
    );
  } catch (error: unknown) {
    if ((error as { code?: string }).code === "55P03")
      throw new RollingAuthorityRefusedError(refusal, [
        `an in-flight writer held ${ROLLING_CUTOVER_LOCKED_TABLES.join(", ")} longer than ${timeout} ms`,
      ]);
    throw error;
  }
}

/** Legacy obligations still DUE or in REVIEW that have no disposition row (design 5.3); empty when all are disposed. */
export async function listUndisposedLegacyObligations(q: Queryable): Promise<string[]> {
  return (
    await q.query<{ id: string } & QueryResultRow>(
      `SELECT o.id::text FROM billing_obligations o
        WHERE o.purchased_weeks IS NULL AND o.state IN ('DUE', 'REVIEW')
          AND NOT EXISTS (SELECT 1 FROM legacy_billing_dispositions d WHERE d.obligation_id = o.id) ORDER BY 1`,
      [],
    )
  ).rows.map((row) => row.id);
}

async function drainFailures(q: Queryable): Promise<string[]> {
  const review = await readAdoptionReview(q);
  const failures: string[] = [];
  if (review.breachProcessingAccounts.length > 0)
    failures.push(`${review.breachProcessingAccounts.length} accounts in BREACH_PROCESSING`);
  if (review.openLegacyBreachClaims > 0)
    failures.push(`${review.openLegacyBreachClaims} open legacy breach claims`);
  if (review.nonFinalPayments > 0)
    failures.push(`${review.nonFinalPayments} payments still in flight`);
  if (review.legacyIntentsOpen > 0)
    failures.push(`${review.legacyIntentsOpen} legacy Friday/news duties open`);
  if (review.fundedActivationObligationsOpen > 0)
    failures.push(`${review.fundedActivationObligationsOpen} Funded activation obligations open`);
  return failures;
}

export interface FreezeResult {
  readonly state: LifecycleAuthoritySnapshot;
  readonly watermark: AdoptionWatermark;
}

/**
 * PREPARING -> FROZEN: legacy writers locked out for the transaction, no foreign session, drain preconditions hold,
 * the immutable-table watermark is stored.
 */
export async function freezeRollingAuthority(
  pool: Pool,
  options: RollingCutoverOptions = {},
): Promise<FreezeResult> {
  const live = await isLive(pool);
  return inPoolTransaction(pool, { isolation: "REPEATABLE READ" }, async (q) => {
    if (!live) await lockCutoverTables(q, "FREEZE_LOCK_TIMEOUT", options);
    const state = await lockState(q);
    if (state.phase !== "PREPARING")
      throw new RollingAuthorityRefusedError("FREEZE_NOT_PREPARING", [`phase is ${state.phase}`]);
    const fence = await fenceFailures(q, options);
    if (fence.length > 0) throw new RollingAuthorityRefusedError("FREEZE_ACTIVE_SESSIONS", fence);
    const drain = await drainFailures(q);
    if (drain.length > 0)
      throw new RollingAuthorityRefusedError("FREEZE_DRAIN_PRECONDITION", drain);
    const watermark = await captureAdoptionWatermark(q);
    const updated = await q.query(
      `UPDATE lifecycle_authority_state
          SET phase = 'FROZEN', watermark = $2::jsonb, frozen_at = clock_timestamp(), version = version + 1
        WHERE singleton AND phase = 'PREPARING' AND version = $1::bigint`,
      [state.version.toString(), JSON.stringify(watermark)],
    );
    if (updated.rowCount !== 1)
      throw new RollingAuthorityRefusedError("FREEZE_NOT_PREPARING", ["the generation row moved"]);
    return { state: await readAuthorityState(q), watermark };
  });
}

/** FROZEN -> PREPARING (the abort path). Adoption rows already written stay: the run resumes, it is never deleted. */
export async function abortFreeze(pool: Pool): Promise<LifecycleAuthoritySnapshot> {
  return inPoolTransaction(pool, {}, async (q) => {
    const state = await lockState(q);
    if (state.phase !== "FROZEN")
      throw new RollingAuthorityRefusedError("ABORT_NOT_FROZEN", [`phase is ${state.phase}`]);
    await q.query(
      `UPDATE lifecycle_authority_state
          SET phase = 'PREPARING', manifest_sha256 = NULL, watermark = NULL, frozen_at = NULL, version = version + 1
        WHERE singleton AND phase = 'FROZEN' AND version = $1::bigint`,
      [state.version.toString()],
    );
    return readAuthorityState(q);
  });
}

/** Lifecycles whose deadline decision is still pending: due terminalization, or an expiry without its hold. */
export async function listPendingDueLifecycles(q: Queryable): Promise<DueLifecycleCandidate[]> {
  const candidates = await listDueLifecycles(
    q as unknown as Parameters<typeof listDueLifecycles>[0],
    1000,
  );
  const pending: DueLifecycleCandidate[] = [];
  for (const candidate of candidates) {
    if (candidate.reason === "INACTIVITY_DUE" || candidate.reason === "UNPAID_TERMINAL_DUE") {
      pending.push(candidate);
    } else if (candidate.reason === "SUBSCRIPTION_EXPIRED") {
      const held = await q.query(
        `SELECT 1 FROM account_lifecycle_holds h
           JOIN account_lifecycles l ON l.id = h.lifecycle_id
           JOIN weekly_subscriptions s ON s.evaluation_challenge_id = l.challenge_id
          WHERE h.lifecycle_id = $1 AND h.reason = 'SUBSCRIPTION_EXPIRY'
            AND h.source_operation_key = to_char(s.paid_through AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        [candidate.lifecycleId],
      );
      if (held.rowCount === 0) pending.push(candidate);
    }
  }
  return pending;
}

export interface CatalogFlipResult {
  readonly oneStepPublished: number;
  readonly oneStepRetired: number;
  readonly twoStepProductsActivated: number;
}

interface ProductRow extends QueryResultRow {
  id: string;
  product_version: number;
  account_size: string;
  base_price: string;
  model_id: string;
  model_rule_version_id: string;
}

/**
 * R12: publishes WEEKLY One-Step product versions at the approved prices and opens the Two-Step catalog exactly as
 * migration 0064 documented. Prices are read from `subscription_price_versions`, never typed. A catalog that does
 * not match the documented predecessor state is a refusal (no guard is bypassed, nothing is guessed).
 */
export async function flipRollingCatalog(q: Queryable): Promise<CatalogFlipResult> {
  const refuse = (detail: string): never => {
    throw new RollingAuthorityRefusedError("ACTIVATION_CATALOG_PRECONDITION", [detail]);
  };
  const prices = (
    await q.query<{ plan: string; account_size: string; unit_price: string } & QueryResultRow>(
      `SELECT plan, account_size::text AS account_size, unit_price::text AS unit_price
         FROM subscription_price_versions WHERE status = 'PUBLISHED' ORDER BY plan, account_size`,
      [],
    )
  ).rows;
  const priceOf = (plan: string, size: string): string | undefined =>
    prices.find((row) => row.plan === plan && numericTextEquals(row.account_size, size))
      ?.unit_price;

  // One-Step: one ACTIVE WEEKLY product per approved size, each moved to the approved price as version + 1.
  const active = (
    await q.query<ProductRow>(
      `SELECT id::text, product_version, account_size::text AS account_size, base_price::text AS base_price,
              model_id::text, model_rule_version_id::text
         FROM challenge_products
        WHERE challenge_type = 'ONE_STEP' AND billing_kind = 'WEEKLY' AND status = 'ACTIVE'
        ORDER BY account_size, id`,
      [],
    )
  ).rows;
  const oneStepPrices = prices.filter((row) => row.plan === "ONE_STEP");
  if (oneStepPrices.length === 0) refuse("no published One-Step price versions");
  if (active.length !== oneStepPrices.length)
    refuse(`${active.length} active One-Step products for ${oneStepPrices.length} approved prices`);
  let published = 0;
  let retired = 0;
  for (const price of oneStepPrices) {
    const current = active.find((row) => numericTextEquals(row.account_size, price.account_size));
    if (!current) {
      refuse(`no active One-Step product for size ${price.account_size}`);
      continue;
    }
    if (numericTextEquals(current.base_price, price.unit_price)) continue;
    const next = current.product_version + 1;
    await q.query(
      `INSERT INTO challenge_products
         (id, product_version, challenge_type, account_size, base_price, currency, status, created_at, updated_at,
          model_id, model_rule_version_id, billing_kind)
       SELECT md5('PV-ROLLING-PRODUCT-ONE-STEP-' || $2::text || '-' || p.account_size::text)::uuid, $2::int,
              p.challenge_type, p.account_size, $3::numeric, p.currency, 'ACTIVE',
              public.prop_venturas_risk_now(), public.prop_venturas_risk_now(), p.model_id,
              p.model_rule_version_id, p.billing_kind
         FROM challenge_products p WHERE p.id = $1`,
      [current.id, next, price.unit_price],
    );
    const retiredRow = await q.query(
      `UPDATE challenge_products SET status = 'RETIRED', updated_at = public.prop_venturas_risk_now()
        WHERE id = $1 AND status = 'ACTIVE'`,
      [current.id],
    );
    if (retiredRow.rowCount !== 1) refuse(`product ${current.id} could not be retired`);
    published += 1;
    retired += 1;
  }

  // Two-Step: the inert catalog written by 0064 becomes active exactly as documented there.
  const model = (
    await q.query<{ id: string; status: string } & QueryResultRow>(
      `SELECT id::text, status FROM challenge_models WHERE model_code = 'PROP_VENTURAS_TWO_STEP' AND challenge_type = 'TWO_STEP'`,
      [],
    )
  ).rows[0];
  if (!model) return refuse("the Two-Step model is missing");
  const rule = (
    await q.query<{ id: string; status: string } & QueryResultRow>(
      `SELECT id::text, status FROM challenge_model_rule_versions WHERE model_id = $1::uuid AND rule_version = 4`,
      [model.id],
    )
  ).rows[0];
  if (!rule) return refuse("the Two-Step rule version is missing");
  const twoProducts = (
    await q.query<ProductRow & { status: string }>(
      `SELECT id::text, product_version, account_size::text AS account_size, base_price::text AS base_price,
              model_id::text, model_rule_version_id::text, status
         FROM challenge_products WHERE model_id = $1::uuid AND billing_kind = 'WEEKLY' ORDER BY account_size`,
      [model.id],
    )
  ).rows;
  const twoPrices = prices.filter((row) => row.plan === "TWO_STEP");
  const alreadyActive =
    model.status === "ACTIVE" &&
    rule.status === "ACTIVE" &&
    twoProducts.every((row) => row.status === "ACTIVE");
  if (!alreadyActive) {
    if (model.status !== "INACTIVE" || rule.status !== "DRAFT")
      refuse(
        `Two-Step model ${model.status} / rule ${rule.status} is not the documented inert state`,
      );
    if (
      twoProducts.length !== twoPrices.length ||
      twoProducts.some(
        (row) =>
          row.status !== "INACTIVE" ||
          row.model_rule_version_id !== rule.id ||
          priceOf("TWO_STEP", row.account_size) === undefined ||
          !numericTextEquals(row.base_price, priceOf("TWO_STEP", row.account_size)!),
      )
    )
      refuse("the Two-Step products do not equal the approved Two-Step prices");
    await q.query(
      `UPDATE challenge_models SET status = 'ACTIVE', updated_at = public.prop_venturas_risk_now() WHERE id = $1::uuid AND status = 'INACTIVE'`,
      [model.id],
    );
    await q.query(
      `UPDATE challenge_model_rule_versions SET status = 'ACTIVE' WHERE id = $1::uuid AND status = 'DRAFT'`,
      [rule.id],
    );
    await q.query(
      `UPDATE challenge_products SET status = 'ACTIVE', updated_at = public.prop_venturas_risk_now()
        WHERE model_id = $1::uuid AND billing_kind = 'WEEKLY' AND status = 'INACTIVE'`,
      [model.id],
    );
  }
  return {
    oneStepPublished: published,
    oneStepRetired: retired,
    twoStepProductsActivated: alreadyActive ? 0 : twoProducts.length,
  };
}

export interface ActivationResult {
  readonly kind: "ACTIVATED" | "ALREADY_LIVE";
  readonly state: LifecycleAuthoritySnapshot;
  readonly catalog: CatalogFlipResult | null;
}

/** FROZEN -> LIVE in one transaction (design 5.4). A second call with the same manifest is a no-op. */
export async function activateRollingAuthority(
  pool: Pool,
  options: { expectedManifestSha256: string } & RollingCutoverOptions,
): Promise<ActivationResult> {
  if (!SHA256.test(options.expectedManifestSha256))
    throw new RollingAuthorityRefusedError("ACTIVATION_MANIFEST_MISMATCH", [
      "a reviewed manifest sha256 is required",
    ]);
  const alreadyLive = await isLive(pool);
  return inPoolTransaction(pool, { isolation: "REPEATABLE READ" }, async (q) => {
    if (!alreadyLive) await lockCutoverTables(q, "ACTIVATION_LOCK_TIMEOUT", options);
    const state = await lockState(q);
    if (state.phase === "LIVE") {
      if (state.manifestSha256 === options.expectedManifestSha256)
        return { kind: "ALREADY_LIVE" as const, state, catalog: null };
      throw new RollingAuthorityRefusedError("ACTIVATION_ALREADY_LIVE_OTHER_MANIFEST", [
        "the generation is LIVE with a different manifest",
      ]);
    }
    if (state.phase !== "FROZEN")
      throw new RollingAuthorityRefusedError("ACTIVATION_NOT_FROZEN", [`phase is ${state.phase}`]);

    const fence = await fenceFailures(q, options);
    if (fence.length > 0)
      throw new RollingAuthorityRefusedError("ACTIVATION_ACTIVE_SESSIONS", fence);
    const fresh = await buildAdoptionManifestFrom(q);
    if (fresh.manifestSha256 !== options.expectedManifestSha256)
      throw new RollingAuthorityRefusedError("ACTIVATION_MANIFEST_MISMATCH", [
        `reviewed ${options.expectedManifestSha256}, recomputed ${fresh.manifestSha256}`,
      ]);
    // Before verification on purpose: an obligation without a disposition row is the most specific refusal, and
    // verification would otherwise report it only as the generic OBLIGATION_DISPOSITIONS check.
    const undisposed = await listUndisposedLegacyObligations(q);
    if (undisposed.length > 0)
      throw new RollingAuthorityRefusedError(
        "ACTIVATION_OBLIGATION_UNDISPOSED",
        undisposed.map((id) => `obligation ${id}`),
      );
    const verification = await verifyAdoption(q, { manifest: fresh });
    if (!verification.ok)
      throw new RollingAuthorityRefusedError("ACTIVATION_VERIFY_FAILED", verification.failures);
    const activeQuarantine = (
      await q.query<{ id: string; status: string } & QueryResultRow>(
        `SELECT d.trading_account_id::text AS id, a.status
           FROM account_lifecycle_adoptions d JOIN trading_accounts a ON a.id = d.trading_account_id
          WHERE d.disposition = 'QUARANTINED'
            AND d.previous_account_status IN ('ACTIVE', 'LOCKED', 'BREACH_PROCESSING')
            AND a.status IN ('ACTIVE', 'BREACH_PROCESSING') ORDER BY 1`,
        [],
      )
    ).rows;
    if (activeQuarantine.length > 0)
      throw new RollingAuthorityRefusedError(
        "ACTIVATION_QUARANTINE_ACTIVE",
        activeQuarantine.map(
          (row) =>
            `account ${row.id} is ${row.status} and quarantined; lock it through the Admin lock service`,
        ),
      );
    const due = await listPendingDueLifecycles(q);
    if (due.length > 0)
      throw new RollingAuthorityRefusedError(
        "ACTIVATION_DUE_LIFECYCLES",
        due.map((row) => `${row.reason} ${row.lifecycleId}`),
      );
    if (fresh.review.pendingReviewAccounts.length > 0)
      throw new RollingAuthorityRefusedError(
        "ACTIVATION_PENDING_REVIEW",
        fresh.review.pendingReviewAccounts.map((id) => `account ${id}`),
      );
    const drain = await drainFailures(q);
    if (drain.length > 0)
      throw new RollingAuthorityRefusedError("ACTIVATION_DRAIN_PRECONDITION", drain);

    const catalog = await flipRollingCatalog(q);
    const updated = await q.query(
      `UPDATE lifecycle_authority_state
          SET phase = 'LIVE', generation = $3::smallint, manifest_sha256 = $2, switched_at = clock_timestamp(),
              version = version + 1
        WHERE singleton AND phase = 'FROZEN' AND version = $1::bigint`,
      [state.version.toString(), options.expectedManifestSha256, ROLLING_AUTHORITY_GENERATION],
    );
    if (updated.rowCount !== 1)
      throw new RollingAuthorityRefusedError("ACTIVATION_NOT_FROZEN", ["the generation row moved"]);
    const live = await readAuthorityState(q);
    await q.query(
      `INSERT INTO outbox_messages (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at, attempt_count)
       VALUES ($1, 'RollingAuthorityActivated', 'LifecycleAuthority', md5('PV-ROLLING-AUTHORITY')::uuid, $2::jsonb,
               public.prop_venturas_risk_now(), public.prop_venturas_risk_now(), 0)`,
      [
        randomUUID(),
        JSON.stringify({
          eventType: "RollingAuthorityActivated",
          schemaVersion: 1,
          generation: live.generation,
          manifestSha256: options.expectedManifestSha256,
          version: live.version.toString(),
          switchedAt: live.switchedAtText,
        }),
      ],
    );
    return { kind: "ACTIVATED" as const, state: live, catalog };
  });
}

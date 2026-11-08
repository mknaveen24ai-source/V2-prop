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
 * Every transition runs with the generation row locked FOR UPDATE as the transaction's first statement. Activation
 * is one transaction: all preconditions, the catalog flip (R12) and the LIVE transition commit together or not at
 * all, so a refusal leaves the database FROZEN with nothing changed.
 */

export type RollingAuthorityRefusalCode =
  | "FREEZE_NOT_PREPARING"
  | "FREEZE_ACTIVE_SESSIONS"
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
  | "ACTIVATION_ALREADY_LIVE_OTHER_MANIFEST"
  | "ACTIVATION_CATALOG_PRECONDITION";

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

/** Sessions of the old (or new) binaries: any non-self backend named prop-venturas-*. */
export async function readForeignApplicationSessions(q: Queryable): Promise<string[]> {
  return (
    await q.query<{ application_name: string } & QueryResultRow>(
      `SELECT DISTINCT application_name FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND application_name LIKE 'prop-venturas-%' ORDER BY 1`,
      [],
    )
  ).rows.map((row) => row.application_name);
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

/** PREPARING -> FROZEN: no foreign session, drain preconditions hold, the immutable-table watermark is stored. */
export async function freezeRollingAuthority(pool: Pool): Promise<FreezeResult> {
  return inPoolTransaction(pool, { isolation: "REPEATABLE READ" }, async (q) => {
    const state = await lockState(q);
    if (state.phase !== "PREPARING")
      throw new RollingAuthorityRefusedError("FREEZE_NOT_PREPARING", [`phase is ${state.phase}`]);
    const sessions = await readForeignApplicationSessions(q);
    if (sessions.length > 0)
      throw new RollingAuthorityRefusedError(
        "FREEZE_ACTIVE_SESSIONS",
        sessions.map((name) => `session ${name}`),
      );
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
    prices.find((row) => row.plan === plan && Number(row.account_size) === Number(size))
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
    const current = active.find((row) => Number(row.account_size) === Number(price.account_size));
    if (!current) {
      refuse(`no active One-Step product for size ${price.account_size}`);
      continue;
    }
    if (Number(current.base_price) === Number(price.unit_price)) continue;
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
          Number(row.base_price) !== Number(priceOf("TWO_STEP", row.account_size)),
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
  options: { expectedManifestSha256: string },
): Promise<ActivationResult> {
  if (!SHA256.test(options.expectedManifestSha256))
    throw new RollingAuthorityRefusedError("ACTIVATION_MANIFEST_MISMATCH", [
      "a reviewed manifest sha256 is required",
    ]);
  return inPoolTransaction(pool, { isolation: "REPEATABLE READ" }, async (q) => {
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

    const sessions = await readForeignApplicationSessions(q);
    if (sessions.length > 0)
      throw new RollingAuthorityRefusedError(
        "ACTIVATION_ACTIVE_SESSIONS",
        sessions.map((name) => `session ${name}`),
      );
    const fresh = await buildAdoptionManifestFrom(q);
    if (fresh.manifestSha256 !== options.expectedManifestSha256)
      throw new RollingAuthorityRefusedError("ACTIVATION_MANIFEST_MISMATCH", [
        `reviewed ${options.expectedManifestSha256}, recomputed ${fresh.manifestSha256}`,
      ]);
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
    const undisposed = (
      await q.query<{ id: string } & QueryResultRow>(
        `SELECT o.id::text FROM billing_obligations o
          WHERE o.purchased_weeks IS NULL AND o.state IN ('DUE', 'REVIEW')
            AND NOT EXISTS (SELECT 1 FROM legacy_billing_dispositions d WHERE d.obligation_id = o.id) ORDER BY 1`,
        [],
      )
    ).rows;
    if (undisposed.length > 0)
      throw new RollingAuthorityRefusedError(
        "ACTIVATION_OBLIGATION_UNDISPOSED",
        undisposed.map((row) => `obligation ${row.id}`),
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

import { randomUUID } from "node:crypto";
import type { DatabaseTransaction } from "../transactions/index.js";
import type { QueryResultRow } from "pg";
import {
  lockAccountLifecycle,
  lockAccountLifecycleForBilling,
  lockLifecycleAuthority,
  materializeSubscriptionExpiry,
  type DbInstant,
  type LockedAccountLifecycle,
  type SubscriptionCoverage,
} from "./account-lifecycle-authority.js";

export interface SubscriptionAuthority extends QueryResultRow {
  id: string;
  user_id: string;
  initial_checkout_id: string;
  evaluation_challenge_id: string | null;
  funded_account_id: string | null;
  account_size: string;
  weekly_fee: string;
  unlock_fee: string;
  renewal_anchor: Date;
  paid_through: Date | null;
  billing_state: string;
  version: string;
  trading_account_id: string | null;
  instance_id: string | null;
  /** Present after migration 0063 (`s.*`); null on a legacy row. */
  scope?: "EVALUATION" | "FUNDED" | null;
  plan?: string | null;
  price_version_id?: string | null;
}
const SELECT = `SELECT s.*, COALESCE(fi.trading_account_id, ea.trading_account_id) AS trading_account_id, fi.id AS instance_id
 FROM weekly_subscriptions s
 LEFT JOIN LATERAL (SELECT i.id,i.trading_account_id FROM funded_account_instances i WHERE i.funded_account_id=s.funded_account_id ORDER BY i.instance_number DESC LIMIT 1) fi ON true
 LEFT JOIN LATERAL (SELECT a.trading_account_id FROM challenge_phases p JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id WHERE p.challenge_id=s.evaluation_challenge_id ORDER BY a.started_at DESC,a.id DESC LIMIT 1) ea ON s.funded_account_id IS NULL
 WHERE s.id=$1`;

/** Discover first; never acquire a financial parent after a subscription lock. */
export async function lockBillingSubscription(
  tx: DatabaseTransaction,
  id: string,
): Promise<SubscriptionAuthority> {
  const discovered = (await tx.query<SubscriptionAuthority>(SELECT, [id])).rows[0];
  if (!discovered) throw new Error("SUBSCRIPTION_NOT_FOUND");
  if (discovered.trading_account_id)
    await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
      discovered.trading_account_id,
    ]);
  if (discovered.funded_account_id)
    await tx.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE", [
      discovered.funded_account_id,
    ]);
  if (discovered.instance_id)
    await tx.query("SELECT id FROM funded_account_instances WHERE id=$1 FOR UPDATE", [
      discovered.instance_id,
    ]);
  await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [discovered.user_id]);
  // PV-ROLLING-MODEL-002: the lifecycle row sits between users and the subscription in the lock
  // order. Without a mapping this is one primary-key read and takes no lock.
  if (discovered.trading_account_id)
    await lockAccountLifecycleForBilling(tx, discovered.trading_account_id);
  await tx.query("SELECT id FROM weekly_subscriptions WHERE id=$1 FOR UPDATE", [id]);
  const current = (await tx.query<SubscriptionAuthority>(SELECT, [id])).rows[0];
  if (
    !current ||
    current.trading_account_id !== discovered.trading_account_id ||
    current.instance_id !== discovered.instance_id ||
    current.funded_account_id !== discovered.funded_account_id ||
    current.user_id !== discovered.user_id
  )
    throw Object.assign(new Error("SUBSCRIPTION_AUTHORITY_CHANGED"), { code: "40001" });
  return current;
}

/** Called only after the existing funded financial authority has been acquired. */
export async function assertFundedBillingAllowsPayout(
  tx: Pick<DatabaseTransaction, "query">,
  fundedId: string,
  at: Date,
): Promise<void> {
  const result = await tx.query<{ allowed: boolean } & QueryResultRow>(
    `SELECT s.billing_state='PAID' AND EXISTS(SELECT 1 FROM billing_periods p WHERE p.subscription_id=s.id AND p.period_start <= $2 AND p.period_end > $2) AS allowed
     FROM weekly_subscriptions s WHERE s.funded_account_id=$1`,
    [fundedId, at],
  );
  // Preserved historical accounts have no invented subscription or paid entitlement.
  if (result.rows[0]?.allowed === false) throw new Error("PAYOUT_BILLING_LOCKED");
}

// ---------------------------------------------------------------------------------------------
// PV-ROLLING-MODEL-002 Phase 5: lock chain and the single paid_through grant writer
// ---------------------------------------------------------------------------------------------

const TEXT_INSTANT = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const INSTANT_TEXT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const textOf = (column: string): string =>
  `to_char((${column}) AT TIME ZONE 'UTC', ${TEXT_INSTANT})`;

function authorityChanged(): Error {
  return Object.assign(new Error("SUBSCRIPTION_AUTHORITY_CHANGED"), { code: "40001" });
}

/** Coverage of an unmapped (or shared legacy) row, in the Phase 3 reader's shape. */
async function coverageOfSubscription(
  tx: DatabaseTransaction,
  subscription: SubscriptionAuthority,
): Promise<SubscriptionCoverage> {
  if (subscription.evaluation_challenge_id !== null && subscription.funded_account_id !== null)
    return { kind: "UNRESOLVED_LEGACY_SHARED", subscriptionId: subscription.id };
  const row = (
    await tx.query<
      { paid_through_text: string | null; unpaid_deadline_text: string | null } & QueryResultRow
    >(
      `SELECT ${textOf("paid_through")} AS paid_through_text,
              ${textOf("paid_through + interval '240 hours'")} AS unpaid_deadline_text
         FROM weekly_subscriptions WHERE id=$1`,
      [subscription.id],
    )
  ).rows[0];
  if (!row) throw new Error("SUBSCRIPTION_NOT_FOUND");
  return {
    kind: "RESOLVED",
    subscriptionId: subscription.id,
    paidThroughText: row.paid_through_text,
    unpaidDeadlineText: row.unpaid_deadline_text,
  };
}

/**
 * OI-9. Resolves subscription -> target -> account and takes the whole chain: the Phase 3 chain
 * with the subscription (`lockLifecycleAuthority`) when the target is mapped to a lifecycle, else
 * `lockBillingSubscription`; then re-reads the SubscriptionAuthority row. `lifecycle` is null for
 * an unmapped or shared legacy row; `coverage` is then derived from the locked row itself.
 */
export async function lockRollingBillingAuthority(
  tx: DatabaseTransaction,
  subscriptionId: string,
): Promise<{
  subscription: SubscriptionAuthority;
  lifecycle: LockedAccountLifecycle | null;
  coverage: SubscriptionCoverage;
}> {
  const discovered = (
    await tx.query<
      {
        evaluation_challenge_id: string | null;
        funded_account_id: string | null;
      } & QueryResultRow
    >("SELECT evaluation_challenge_id, funded_account_id FROM weekly_subscriptions WHERE id=$1", [
      subscriptionId,
    ])
  ).rows[0];
  if (!discovered) throw new Error("SUBSCRIPTION_NOT_FOUND");
  const shared =
    discovered.evaluation_challenge_id !== null && discovered.funded_account_id !== null;
  let lifecycleId: string | undefined;
  if (!shared) {
    const evaluation = discovered.evaluation_challenge_id !== null;
    lifecycleId = (
      await tx.query<{ id: string } & QueryResultRow>(
        `SELECT l.id FROM account_lifecycles l
          WHERE ${evaluation ? "l.challenge_id" : "l.funded_account_id"} = $1
            AND EXISTS (SELECT 1 FROM account_lifecycle_accounts m WHERE m.lifecycle_id=l.id)`,
        [evaluation ? discovered.evaluation_challenge_id : discovered.funded_account_id],
      )
    ).rows[0]?.id;
  }
  if (lifecycleId !== undefined) {
    const chain = await lockLifecycleAuthority(
      tx,
      { by: "lifecycle", lifecycleId },
      { subscription: true },
    );
    if (chain) {
      const subscription = (await tx.query<SubscriptionAuthority>(SELECT, [subscriptionId]))
        .rows[0];
      if (
        !subscription ||
        subscription.evaluation_challenge_id !== discovered.evaluation_challenge_id ||
        subscription.funded_account_id !== discovered.funded_account_id ||
        chain.coverage.kind !== "RESOLVED" ||
        chain.coverage.subscriptionId !== subscriptionId
      )
        throw authorityChanged();
      return { subscription, lifecycle: chain.lifecycle, coverage: chain.coverage };
    }
  }
  const subscription = await lockBillingSubscription(tx, subscriptionId);
  // Every lifecycle writer takes the trading account first, which this chain now holds, so a
  // mapping created after the discovery above is visible here.
  const lifecycle = subscription.trading_account_id
    ? await lockAccountLifecycle(tx, subscription.trading_account_id)
    : null;
  return { subscription, lifecycle, coverage: await coverageOfSubscription(tx, subscription) };
}

export type SubscriptionGrantKind = "INITIAL" | "ADVANCE" | "LATE";

/**
 * The single writer of `weekly_subscriptions.paid_through` for rolling subscriptions (Phase 5 and
 * Phase 6). `locked` comes from `lockRollingBillingAuthority` or `lockBillingSubscription`, and
 * `now` is one post-lock `readDatabaseRiskNow` read of the same transaction (the database guard
 * proves it was sampled inside this transaction). The kind and both instants are decided in SQL
 * on microsecond values, never from a JavaScript Date. Both writes run at the caller's
 * transaction level, never inside a savepoint (R-NOSP, OI-12): the guard proves the grant by the
 * creating top-level transaction id.
 *
 * Before a LATE grant the expired interval is materialized (hold and liquidation intent) so the
 * renewal never erases the expiry; a closed lifecycle or an elapsed unpaid deadline is refused.
 */
export async function grantSubscriptionCoverage(
  tx: DatabaseTransaction,
  input: {
    subscriptionId: string;
    obligationId: string;
    paymentId: string | null;
    couponGrantId: string | null;
    purchasedWeeks: number;
    now: DbInstant;
    ledgerTransactionId: string | null;
    locked: SubscriptionAuthority;
  },
): Promise<{
  periodId: string;
  kind: SubscriptionGrantKind;
  startText: string;
  endText: string;
  previousPaidThroughText: string | null;
}> {
  if (!Number.isSafeInteger(input.purchasedWeeks) || input.purchasedWeeks < 1)
    throw new Error("SUBSCRIPTION_GRANT_WEEKS_INVALID");
  if (!INSTANT_TEXT_PATTERN.test(input.now.text)) throw new Error("SUBSCRIPTION_GRANT_NOW_INVALID");
  if ((input.paymentId === null) === (input.couponGrantId === null))
    throw new Error("SUBSCRIPTION_GRANT_AUTHORITY_INVALID");
  if (input.locked.id !== input.subscriptionId) throw new Error("SUBSCRIPTION_GRANT_LOCK_MISMATCH");

  // Lifecycle lock first (idempotent: the caller's chain already holds it).
  const lifecycle = input.locked.trading_account_id
    ? await lockAccountLifecycle(tx, input.locked.trading_account_id)
    : null;
  const current = (
    await tx.query<
      {
        previous: string | null;
        unpaid_deadline: string | null;
        expired: boolean | null;
        terminal_due: boolean | null;
        version: string;
      } & QueryResultRow
    >(
      `SELECT ${textOf("paid_through")} AS previous,
              ${textOf("paid_through + interval '240 hours'")} AS unpaid_deadline,
              (paid_through <= $2::timestamptz) AS expired,
              (paid_through + interval '240 hours' <= $2::timestamptz) AS terminal_due,
              version::text AS version
         FROM weekly_subscriptions WHERE id=$1`,
      [input.subscriptionId, input.now.text],
    )
  ).rows[0];
  if (!current) throw new Error("SUBSCRIPTION_NOT_FOUND");
  if (current.version !== String(input.locked.version))
    throw new Error("SUBSCRIPTION_GRANT_STALE_LOCK");
  if (lifecycle !== null) {
    if (lifecycle.state === "PERMANENTLY_CLOSED") throw new Error("ACCOUNT_TERMINAL");
    if (current.terminal_due === true) throw new Error("ACCOUNT_TERMINAL_DEADLINE_DUE");
    if (
      lifecycle.state === "OPEN" &&
      current.expired === true &&
      current.previous !== null &&
      current.unpaid_deadline !== null
    )
      await materializeSubscriptionExpiry(
        tx,
        lifecycle,
        {
          kind: "EXPIRED",
          paidThroughText: current.previous,
          unpaidDeadlineText: current.unpaid_deadline,
        },
        input.now,
      );
  }

  const period = (
    await tx.query<
      {
        id: string;
        kind: SubscriptionGrantKind;
        start_text: string;
        end_text: string;
        previous_text: string | null;
      } & QueryResultRow
    >(
      `INSERT INTO billing_periods
         (id, subscription_id, obligation_id, payment_id, grant_id, period_start, period_end,
          created_at, kind, purchased_weeks, duration_seconds, activated_at, previous_paid_through,
          ledger_transaction_id)
       SELECT $1::uuid, s.id, $3::uuid, $4::uuid, $5::uuid, c.start_at,
              c.start_at + make_interval(secs => (($7::integer)::bigint * 604800)::double precision),
              $6::timestamptz, c.kind, $7::integer, ($7::integer)::bigint * 604800, $6::timestamptz,
              s.paid_through, $8::uuid
         FROM weekly_subscriptions s
        CROSS JOIN LATERAL (
          SELECT CASE WHEN s.paid_through IS NULL THEN 'INITIAL'
                      WHEN s.paid_through > $6::timestamptz THEN 'ADVANCE'
                      ELSE 'LATE' END AS kind,
                 CASE WHEN s.paid_through IS NOT NULL AND s.paid_through > $6::timestamptz
                      THEN s.paid_through ELSE $6::timestamptz END AS start_at) c
        WHERE s.id = $2::uuid
       RETURNING id, kind, ${textOf("period_start")} AS start_text,
                 ${textOf("period_end")} AS end_text,
                 ${textOf("previous_paid_through")} AS previous_text`,
      [
        randomUUID(),
        input.subscriptionId,
        input.obligationId,
        input.paymentId,
        input.couponGrantId,
        input.now.text,
        input.purchasedWeeks,
        input.ledgerTransactionId,
      ],
    )
  ).rows[0];
  if (!period) throw new Error("SUBSCRIPTION_NOT_FOUND");

  const updated = await tx.query(
    `UPDATE weekly_subscriptions
        SET paid_through=$3::timestamptz, activated_at=COALESCE(activated_at, $4::timestamptz),
            billing_state='PAID', updated_at=$4::timestamptz, version=version+1
      WHERE id=$1 AND version=$2::bigint`,
    [input.subscriptionId, current.version, period.end_text, input.now.text],
  );
  if (updated.rowCount !== 1) throw authorityChanged();
  return {
    periodId: period.id,
    kind: period.kind,
    startText: period.start_text,
    endText: period.end_text,
    previousPaidThroughText: period.previous_text,
  };
}

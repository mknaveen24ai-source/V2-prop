import type { DatabaseTransaction } from "../transactions/index.js";
import type { QueryResultRow } from "pg";
import { lockAccountLifecycleForBilling } from "./account-lifecycle-authority.js";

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

import { expect } from "vitest";
export {
  createMappedEvaluation,
  recordRealizedProfit,
  reconcileQualificationDuty,
} from "../../apps/api/dist/modules/challenges/infrastructure/evaluation-lifecycle-fixtures.js";
import { PostgresUtcRiskBoundary } from "../../apps/engine/dist/modules/risk/infrastructure/postgres-utc-risk-boundary.js";
import { randomUUID } from "node:crypto";
import {
  setDatabaseRiskClock,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "../../packages/database/dist/test-utils/index.js";

/** The Monday 00:00 UTC of the week containing `at` (a UTC calendar fact of the history fixture). */
export function mondayOf(at: Date): Date {
  const day = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
  return new Date(day - ((at.getUTCDay() + 6) % 7) * 86_400_000);
}

/**
 * Plants one settled legacy weekly renewal (Monday-calendar history, through the migration 0068 seam)
 * for the subscription `seedWeeklyTradingFixture` created. No code can create such a row any more;
 * this stands for a trader who renewed week after week before the cutover, so the qualification
 * journey can be driven past day 30 on a paid-through subscription.
 */
export async function plantSettledLegacyWeek(
  database: IsolatedTestDatabase,
  subscriptionId: string,
  start: Date,
  at: Date,
): Promise<void> {
  const end = new Date(start.getTime() + 7 * 86_400_000);
  const subscription = (
    await database.client.query<{
      user_id: string;
      initial_checkout_id: string;
      weekly_fee: string;
    }>(
      "SELECT user_id, initial_checkout_id, weekly_fee::text FROM weekly_subscriptions WHERE id=$1",
      [subscriptionId],
    )
  ).rows[0]!;
  const obligation = randomUUID();
  const payment = randomUUID();
  await withLegacyHistoryFixture(database, async (tx) => {
    await tx.query(
      `INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,state,idempotency_key,created_at,updated_at) VALUES($1::uuid,$2,'SUBSCRIPTION_RENEWAL',$3,$4,$3,$5,$5,'DUE',$1::text,$6,$6)`,
      [obligation, subscriptionId, start, end, subscription.weekly_fee, at],
    );
    await tx.query(
      `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,billing_obligation_id,asset,network,status,provider,created_at,updated_at) VALUES($1::uuid,$1::text,$1::text,$2,'SUBSCRIPTION_RENEWAL',$3,'CRYPTO','NOWPAYMENTS_HOSTED','CONFIRMED','MOCK',$4,$4)`,
      [payment, subscription.user_id, obligation, at],
    );
    await tx.query(
      `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at) VALUES($1::uuid,$2,$3,$4,$5,$6,$7)`,
      [randomUUID(), subscriptionId, obligation, payment, start, end, at],
    );
    await tx.query(
      "UPDATE billing_obligations SET state='SETTLED',settled_at=$2,settlement_identifier=$1::text WHERE id=$1",
      [obligation, at],
    );
    await tx.query(
      "UPDATE weekly_subscriptions SET paid_through=$2,billing_state='PAID',updated_at=$3,version=version+1 WHERE id=$1 AND (paid_through IS NULL OR paid_through<$2)",
      [subscriptionId, end, at],
    );
  });
}

/** Advance a factory database through real committed UTC fences. Never rewrite
 * authority rows, disable triggers, or substitute legacy rollover evidence. */
export async function advanceQualificationClock(
  database: IsolatedTestDatabase,
  accountId: string,
  at: Date,
): Promise<void> {
  const boundary = new PostgresUtcRiskBoundary(database.client);
  let day = (
    await database.client.query<{ day: string }>(
      "SELECT effective_day::text AS day FROM account_day_authorities WHERE trading_account_id=$1",
      [accountId],
    )
  ).rows[0]!.day;
  const target = at.toISOString().slice(0, 10);
  expect(day <= target, "Fixture clock must move forward for this account").toBe(true);
  while (day < target) {
    const midnight = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
    await setDatabaseRiskClock(database, new Date(midnight - 119_000));
    // recoverAccount freezes and witnesses in distinct committed transactions.
    await boundary.recoverAccount(accountId);
    await setDatabaseRiskClock(database, new Date(midnight + 5_000));
    await boundary.recoverAccount(accountId);
    day = new Date(midnight).toISOString().slice(0, 10);
    expect(
      (
        await database.client.query<{ day: string; status: string }>(
          "SELECT effective_day::text AS day,status FROM account_day_authorities WHERE trading_account_id=$1",
          [accountId],
        )
      ).rows[0],
    ).toEqual({ day, status: "OPEN" });
  }
  await setDatabaseRiskClock(database, at);
}

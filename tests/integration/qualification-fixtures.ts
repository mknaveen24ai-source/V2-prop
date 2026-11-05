import { expect } from "vitest";
export {
  createMappedEvaluation,
  recordRealizedProfit,
  reconcileQualificationDuty,
} from "../../apps/api/dist/modules/challenges/infrastructure/evaluation-lifecycle-fixtures.js";
import { PostgresUtcRiskBoundary } from "../../apps/engine/dist/modules/risk/infrastructure/postgres-utc-risk-boundary.js";
import {
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "../../packages/database/dist/test-utils/index.js";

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

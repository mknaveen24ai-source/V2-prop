import { randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import type { DatabaseTransaction } from "../transactions/index.js";
import {
  lockAccountLifecycle,
  type LockedAccountLifecycle,
} from "./account-lifecycle-authority.js";

/**
 * PV-ROLLING-MODEL-002 Phase 6 (T11, design 7.3): activation primitive for a paid Funded account,
 * the FUNDED twin of `createAccountLifecycleForActivation`.
 *
 * The caller already holds `users`, `trading_accounts` (the new Funded account), `funded_accounts`
 * and the instance, and has just created the instance row (the mapping guard G3 proves the lineage
 * for the same user). This inserts the lifecycle (`PENDING_ACTIVATION`, version 0, guard G1) and the
 * ordinal-1 mapping, then returns it locked. The caller opens it with `openAccountLifecycle` using
 * the same instant as the subscription grant, so the 240 hour inactivity deadline starts exactly
 * when the paid time does. Idempotent on `funded_account_id` (a replay locks the existing row and
 * requires its ordinal-1 mapping to name the same trading account).
 */
export async function createFundedLifecycleForActivation(
  tx: DatabaseTransaction,
  input: { scope: "FUNDED"; fundedAccountId: string; tradingAccountId: string },
): Promise<LockedAccountLifecycle> {
  if (input.scope !== "FUNDED") throw new Error("ACCOUNT_LIFECYCLE_ACTIVATION_SCOPE_INVALID");
  const created = (
    await tx.query<{ id: string } & QueryResultRow>(
      `INSERT INTO account_lifecycles (id, scope, funded_account_id, state, version)
       VALUES ($1, 'FUNDED', $2, 'PENDING_ACTIVATION', 0)
       ON CONFLICT (funded_account_id) DO NOTHING
       RETURNING id`,
      [randomUUID(), input.fundedAccountId],
    )
  ).rows[0];
  const lifecycleId =
    created?.id ??
    (
      await tx.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM account_lifecycles WHERE funded_account_id=$1 FOR UPDATE",
        [input.fundedAccountId],
      )
    ).rows[0]?.id;
  if (lifecycleId === undefined) throw new Error("ACCOUNT_LIFECYCLE_ACTIVATION_RACE");
  const first = async () =>
    (
      await tx.query<{ trading_account_id: string } & QueryResultRow>(
        "SELECT trading_account_id FROM account_lifecycle_accounts WHERE lifecycle_id=$1 AND ordinal=1",
        [lifecycleId],
      )
    ).rows[0];
  const mapped = await first();
  if (mapped !== undefined && mapped.trading_account_id !== input.tradingAccountId)
    throw new Error("ACCOUNT_LIFECYCLE_ACTIVATION_MISMATCH");
  if (mapped === undefined) {
    await tx.query(
      `INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal)
       VALUES ($1, $2, 1)
       ON CONFLICT (trading_account_id) DO NOTHING`,
      [input.tradingAccountId, lifecycleId],
    );
    if ((await first())?.trading_account_id !== input.tradingAccountId)
      throw new Error("ACCOUNT_LIFECYCLE_ACTIVATION_MISMATCH");
  }
  const locked = await lockAccountLifecycle(tx, input.tradingAccountId);
  if (locked === null || locked.id !== lifecycleId) throw new Error("ACCOUNT_LIFECYCLE_UNMAPPED");
  return locked;
}

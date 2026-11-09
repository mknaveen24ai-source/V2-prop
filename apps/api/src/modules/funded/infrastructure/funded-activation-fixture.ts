import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import {
  buildFundedRuleSnapshot,
  fundedStaticFloor,
  normalizeFundedDecimal,
} from "../domain/index.js";

/**
 * TEST FIXTURE ONLY (Phase 10). Production activates a Funded shell solely through its paid
 * subscription (`activateFundedForPaidSubscription`). Suites that exercise payouts, risk or privacy
 * on an already ACTIVE Funded account need the resulting rows without running the whole commerce
 * pipeline, so this plants exactly what that activation writes: the Funded trading account, the
 * instance, the STATIC drawdown state and ACTIVE status with the legacy 30 day columns NULL. It
 * grants no billing coverage and no lifecycle; callers add those as the scenario requires.
 */
export async function activateFundedShellForTest(
  database: DatabaseClient,
  fundedAccountId: string,
  at: Date,
): Promise<{ readonly tradingAccountId: string }> {
  return withTransaction(database.pool, async (transaction) => {
    const selected = await transaction.query<
      {
        user_id: string;
        public_account_id: string;
        original_funded_size: string;
        current_funded_size: string;
        status: string;
      } & QueryResultRow
    >(
      `SELECT user_id,public_account_id,original_funded_size::text,current_funded_size::text,status
         FROM funded_accounts WHERE id=$1 FOR UPDATE`,
      [fundedAccountId],
    );
    const account = selected.rows[0];
    if (account === undefined) throw new Error("FUNDED_FIXTURE_SHELL_MISSING");
    if (account.status !== "PENDING_ACTIVATION" && account.status !== "FUNDED_ACTIVATION_PENDING")
      throw new Error("FUNDED_FIXTURE_SHELL_NOT_PENDING");
    const balance = normalizeFundedDecimal(account.current_funded_size);
    const tradingAccountId = randomUUID();
    await transaction.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
          rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,closed_at,version)
       VALUES ($1,$2,$3,'FUNDED','USD',$4,$4,$4,'0.00000000','0.00000000','0.00000000',
               'ACTIVE',NULL,$5::jsonb,2,$6,$6,$6,NULL,0)`,
      [
        tradingAccountId,
        account.user_id,
        account.public_account_id,
        balance,
        JSON.stringify(
          buildFundedRuleSnapshot({
            mode: "UNIVERSAL",
            referenceBaseline: balance,
            originalFundedSize: account.original_funded_size,
          }),
        ),
        at,
      ],
    );
    await transaction.query(
      `INSERT INTO funded_account_instances
         (id,funded_account_id,trading_account_id,instance_number,status,started_at,ended_at)
       VALUES ($1,$2,$3,1,'ACTIVE',$4,NULL)`,
      [randomUUID(), fundedAccountId, tradingAccountId, at],
    );
    await transaction.query(
      `INSERT INTO drawdown_states
         (trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,
          rule_percent,updated_at,version)
       VALUES ($1,'STATIC',NULL,$2,$3,'2.00000000',$4,0)`,
      [tradingAccountId, balance, fundedStaticFloor(balance), at],
    );
    await transaction.query(
      `UPDATE funded_accounts SET status='ACTIVE',activated_at=$2,last_closed_trade_at=NULL,
              inactivity_deadline_at=NULL,updated_at=$2,version=version+1 WHERE id=$1`,
      [fundedAccountId, at],
    );
    return { tradingAccountId };
  });
}

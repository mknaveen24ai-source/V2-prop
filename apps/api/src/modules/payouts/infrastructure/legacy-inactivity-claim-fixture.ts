import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";

interface ExpiredAccountRow extends QueryResultRow {
  readonly funded_account_id: string;
  readonly instance_id: string;
  readonly trading_account_id: string;
  readonly user_id: string;
  readonly inactivity_deadline_at: Date;
}

/**
 * TEST FIXTURE ONLY. Phase 10 removed the production funded-inactivity claim worker (the lifecycle owns
 * funded inactivity). This is a verbatim copy of the claim creator it used, so a claim made BEFORE
 * the cutover can still be created in tests and the Engine's recovery (the claim finishes its
 * liquidation) and the lock-order proofs stay covered. It is not exported by any production module
 * and starts no timer. It only ever claims accounts that have no lifecycle mapping, as the worker did.
 */
export class LegacyFundedInactivityClaimFixture {
  #running = false;

  constructor(private readonly database: DatabaseClient) {}

  runOnce(now: Date, limit = 100): Promise<number> {
    return this.#runOnce(now, limit);
  }

  async #runOnce(now: Date, limit: number): Promise<number> {
    if (this.#running) return 0;
    this.#running = true;
    try {
      // Discovery has no row locks. Each candidate has its own transaction so a batch
      // never holds one account's domain locks while acquiring another account.
      const selected = await this.database.query<ExpiredAccountRow>(
        `SELECT funded.id AS funded_account_id,instance.id AS instance_id,
                instance.trading_account_id,funded.user_id,funded.inactivity_deadline_at
           FROM funded_accounts funded
           JOIN funded_account_instances instance
             ON instance.funded_account_id=funded.id AND instance.status='ACTIVE'
          WHERE funded.mode='UNIVERSAL' AND funded.status='ACTIVE'
            AND funded.inactivity_deadline_at <= $1
            AND NOT EXISTS (SELECT 1 FROM account_lifecycle_accounts mapped
                             WHERE mapped.trading_account_id=instance.trading_account_id)
          ORDER BY funded.inactivity_deadline_at,funded.id LIMIT $2`,
        [now, limit],
      );
      let claimed = 0;
      for (const candidate of selected.rows) {
        claimed += await withTransaction(
          this.database.pool,
          async (transaction) => {
            const trading = await transaction.query(
              "SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE SKIP LOCKED",
              [candidate.trading_account_id],
            );
            if (trading.rowCount !== 1) return 0;
            const funded = await transaction.query(
              "SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE SKIP LOCKED",
              [candidate.funded_account_id],
            );
            if (funded.rowCount !== 1) return 0;
            const instance = await transaction.query(
              "SELECT id FROM funded_account_instances WHERE id=$1 FOR UPDATE SKIP LOCKED",
              [candidate.instance_id],
            );
            if (instance.rowCount !== 1) return 0;
            // Re-read after all authoritative locks: settlement may have extended the deadline
            // or a lifecycle operation may have replaced the discovered ACTIVE instance.
            const current = await transaction.query<ExpiredAccountRow>(
              `SELECT funded.id AS funded_account_id,instance.id AS instance_id,
                    instance.trading_account_id,funded.user_id,funded.inactivity_deadline_at
               FROM funded_accounts funded
               JOIN funded_account_instances instance ON instance.funded_account_id=funded.id
               JOIN trading_accounts trading ON trading.id=instance.trading_account_id
              WHERE funded.id=$1 AND instance.id=$2 AND instance.trading_account_id=$3
                AND instance.status='ACTIVE' AND funded.mode='UNIVERSAL' AND funded.status='ACTIVE'
                AND funded.inactivity_deadline_at <= $4 AND trading.status='ACTIVE'
                AND trading.purpose='FUNDED' AND trading.user_id=funded.user_id
                AND NOT EXISTS (SELECT 1 FROM account_lifecycle_accounts mapped
                                 WHERE mapped.trading_account_id=instance.trading_account_id)`,
              [
                candidate.funded_account_id,
                candidate.instance_id,
                candidate.trading_account_id,
                now,
              ],
            );
            const account = current.rows[0];
            if (account === undefined) return 0;
            // A terminal claim is the only inactivity transition. The Engine owns
            // executable-price settlement and alone may finalize the flat account.
            const riskBreachId = randomUUID();
            const claim = await transaction.query(
              `INSERT INTO risk_breaches
                (id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,
                 observed_balance,observed_equity,evidence,status,detected_at,created_at)
               SELECT $1,id,version+1,$3,'FUNDED','FUNDED_INACTIVITY',balance,equity_snapshot,
                      $4::jsonb,'PROCESSING',$5,$5 FROM trading_accounts WHERE id=$2
               ON CONFLICT (breach_key) DO NOTHING`,
              [
                riskBreachId,
                account.trading_account_id,
                `${account.trading_account_id}:FUNDED_TERMINAL_RISK`,
                JSON.stringify({
                  fundedAccountId: account.funded_account_id,
                  inactivityDeadlineAt: account.inactivity_deadline_at.toISOString(),
                  claimedAt: now.toISOString(),
                }),
                now,
              ],
            );
            if (claim.rowCount !== 1) return 0;
            const tradingUpdate = await transaction.query(
              `UPDATE trading_accounts SET status='BREACH_PROCESSING',
                    lock_reason='FUNDED_INACTIVITY',updated_at=$2,version=version+1
                WHERE id=$1 AND status='ACTIVE'`,
              [account.trading_account_id, now],
            );
            if (tradingUpdate.rowCount !== 1) throw new Error("FUNDED_INACTIVITY_STATE_CONFLICT");
            await transaction.query(
              `INSERT INTO outbox_messages
               (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,
                published_at,attempt_count)
             VALUES (gen_random_uuid(),'UniversalFundedInactivityClaimed','FundedAccount',$1,
                     $2::jsonb,$3,$3,NULL,0)`,
              [
                account.funded_account_id,
                JSON.stringify({
                  fundedAccountId: account.funded_account_id,
                  tradingAccountId: account.trading_account_id,
                  userId: account.user_id,
                  inactivityDeadlineAt: account.inactivity_deadline_at.toISOString(),
                  riskBreachId,
                  claimedAt: now.toISOString(),
                }),
                now,
              ],
            );
            return 1;
          },
          { lockTimeoutMilliseconds: 1000, statementTimeoutMilliseconds: 5000 },
        );
      }
      return claimed;
    } finally {
      this.#running = false;
    }
  }
}

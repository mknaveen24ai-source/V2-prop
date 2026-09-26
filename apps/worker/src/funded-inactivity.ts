import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";

interface ExpiredAccountRow extends QueryResultRow {
  readonly funded_account_id: string;
  readonly trading_account_id: string;
  readonly user_id: string;
  readonly inactivity_deadline_at: Date;
}

export class FundedInactivityWorker {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;

  constructor(
    private readonly database: DatabaseClient,
    private readonly intervalMilliseconds = 60_000,
  ) {}

  start(): void {
    if (this.#timer !== undefined) return;
    this.#timer = setInterval(() => void this.runOnce(new Date()), this.intervalMilliseconds);
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  async runOnce(now: Date, limit = 100): Promise<number> {
    if (this.#running) return 0;
    this.#running = true;
    try {
      return await withTransaction(this.database.pool, async (transaction) => {
        const selected = await transaction.query<ExpiredAccountRow>(
          `SELECT funded.id AS funded_account_id,instance.trading_account_id,funded.user_id,
                  funded.inactivity_deadline_at
             FROM funded_accounts funded
             JOIN funded_account_instances instance
               ON instance.funded_account_id=funded.id AND instance.status='ACTIVE'
            WHERE funded.mode='UNIVERSAL' AND funded.status='ACTIVE'
              AND funded.inactivity_deadline_at <= $1
            ORDER BY funded.inactivity_deadline_at,funded.id
            FOR UPDATE OF funded,instance SKIP LOCKED LIMIT $2`,
          [now, limit],
        );
        for (const account of selected.rows) {
          await transaction.query(
            `UPDATE trading_accounts SET status='FAILED',lock_reason='FUNDED_INACTIVITY',
                    closed_at=$2,updated_at=$2,version=version+1
              WHERE id=$1 AND status='ACTIVE'`,
            [account.trading_account_id, now],
          );
          await transaction.query(
            `UPDATE funded_account_instances SET status='FAILED',ended_at=$2
              WHERE trading_account_id=$1 AND status='ACTIVE'`,
            [account.trading_account_id, now],
          );
          await transaction.query(
            `UPDATE funded_accounts SET status='FAILED',failed_at=$2,updated_at=$2,
                    version=version+1 WHERE id=$1 AND status='ACTIVE'`,
            [account.funded_account_id, now],
          );
          await transaction.query(
            `INSERT INTO outbox_messages
               (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,
                published_at,attempt_count)
             VALUES (gen_random_uuid(),'UniversalFundedInactivityFailed','FundedAccount',$1,
                     $2::jsonb,$3,$3,NULL,0)`,
            [
              account.funded_account_id,
              JSON.stringify({
                fundedAccountId: account.funded_account_id,
                tradingAccountId: account.trading_account_id,
                userId: account.user_id,
                inactivityDeadlineAt: account.inactivity_deadline_at.toISOString(),
                failedAt: now.toISOString(),
              }),
              now,
            ],
          );
        }
        return selected.rows.length;
      });
    } finally {
      this.#running = false;
    }
  }
}

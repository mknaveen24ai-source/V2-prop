import {
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import type {
  AccountRiskHoldPort,
  PendingLateClaim,
  RiskBreachCandidate,
} from "../application/ports.js";

const PAGE = 1_000;
/** A hold whose late claim was refused is retried only after this pause. */
const RETRY_AFTER_SECONDS = 300;

interface LateClaimRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly candidate: RiskBreachCandidate | null;
}

async function lockPending(
  transaction: DatabaseTransaction,
  accountId: string,
  holdId: string,
  accountLock: "FOR UPDATE" | "FOR SHARE",
): Promise<boolean> {
  // Account first, then the hold: the order every hold writer and favorable gate uses.
  await transaction.query(`SELECT id FROM trading_accounts WHERE id=$1 ${accountLock}`, [
    accountId,
  ]);
  const hold = await transaction.query(
    `SELECT id FROM account_risk_holds
      WHERE id=$1 AND trading_account_id=$2 AND status='PENDING_RECONCILIATION' FOR UPDATE`,
    [holdId, accountId],
  );
  return hold.rowCount === 1;
}

export class PostgresAccountRiskHoldPersistence implements AccountRiskHoldPort {
  constructor(private readonly database: DatabaseClient) {}

  async pendingAccounts(): Promise<ReadonlySet<string>> {
    const accounts = new Set<string>();
    let after = "00000000-0000-0000-0000-000000000000";
    for (;;) {
      const page = await this.database.query<{ trading_account_id: string } & QueryResultRow>(
        `SELECT DISTINCT trading_account_id FROM account_risk_holds
          WHERE status='PENDING_RECONCILIATION' AND trading_account_id > $1
          ORDER BY trading_account_id LIMIT ${PAGE}`,
        [after],
      );
      for (const row of page.rows) accounts.add(row.trading_account_id);
      if (page.rows.length < PAGE) return accounts;
      after = page.rows[page.rows.length - 1]!.trading_account_id;
    }
  }

  async pendingLateClaims(limit: number): Promise<readonly PendingLateClaim[]> {
    const selected = await this.database.query<LateClaimRow>(
      `SELECT id,trading_account_id,evidence->'candidate' AS candidate FROM account_risk_holds
        WHERE status='PENDING_RECONCILIATION' AND hold_kind='EPOCH_SUPERSEDED_BREACH'
          AND (last_reconciliation_at IS NULL
               OR last_reconciliation_at < public.prop_venturas_risk_now() - make_interval(secs => $2))
        ORDER BY created_at,id LIMIT $1`,
      [limit, RETRY_AFTER_SECONDS],
    );
    return Object.freeze(
      selected.rows
        .filter(
          (row) => row.candidate !== null && row.candidate.accountId === row.trading_account_id,
        )
        .map((row) =>
          Object.freeze({
            holdId: row.id,
            accountId: row.trading_account_id,
            candidate: Object.freeze(row.candidate!),
          }),
        ),
    );
  }

  resolveLateClaim(holdId: string, riskBreachId: string, at: Date): Promise<boolean> {
    return withTransaction(this.database.pool, async (transaction) => {
      const accountId = await this.#accountOf(transaction, holdId);
      if (accountId === undefined) return false;
      if (!(await lockPending(transaction, accountId, holdId, "FOR UPDATE"))) return false;
      // The guard trigger verifies the breach belongs to this account and is uncorrected.
      const updated = await transaction.query(
        `UPDATE account_risk_holds
            SET status='RESOLVED_CLAIMED',resolution_kind='AUTOMATIC_LATE_CLAIM',
                risk_breach_id=$2,resolved_at=$3,version=version+1
          WHERE id=$1 AND status='PENDING_RECONCILIATION'`,
        [holdId, riskBreachId, at],
      );
      return updated.rowCount === 1;
    });
  }

  recordAttempt(holdId: string, code: string, at: Date): Promise<void> {
    return withTransaction(this.database.pool, async (transaction) => {
      const accountId = await this.#accountOf(transaction, holdId);
      if (accountId === undefined) return;
      if (!(await lockPending(transaction, accountId, holdId, "FOR SHARE"))) return;
      await transaction.query(
        `UPDATE account_risk_holds
            SET reconciliation_attempts=reconciliation_attempts+1,last_reconciliation_code=$2,
                last_reconciliation_at=$3,version=version+1
          WHERE id=$1 AND status='PENDING_RECONCILIATION'`,
        [holdId, code.slice(0, 200), at],
      );
    });
  }

  async resolveWithExistingBreaches(limit: number, at: Date): Promise<number> {
    const candidates = await this.database.query<
      { id: string; trading_account_id: string } & QueryResultRow
    >(
      `SELECT h.id,h.trading_account_id FROM account_risk_holds h
        WHERE h.status='PENDING_RECONCILIATION'
          AND EXISTS (SELECT 1 FROM risk_breaches b
                       WHERE b.trading_account_id=h.trading_account_id AND b.status<>'CORRECTED')
        ORDER BY h.created_at,h.id LIMIT $1`,
      [limit],
    );
    let resolved = 0;
    for (const candidate of candidates.rows) {
      const done = await withTransaction(this.database.pool, async (transaction) => {
        if (
          !(await lockPending(
            transaction,
            candidate.trading_account_id,
            candidate.id,
            "FOR UPDATE",
          ))
        )
          return false;
        const breach = await transaction.query<{ id: string } & QueryResultRow>(
          `SELECT id FROM risk_breaches
            WHERE trading_account_id=$1 AND status<>'CORRECTED'
            ORDER BY detected_at DESC,id DESC LIMIT 1`,
          [candidate.trading_account_id],
        );
        if (breach.rows[0] === undefined) return false;
        const updated = await transaction.query(
          `UPDATE account_risk_holds
              SET status='RESOLVED_CLAIMED',resolution_kind='AUTOMATIC_EXISTING_BREACH',
                  risk_breach_id=$2,resolved_at=$3,version=version+1
            WHERE id=$1 AND status='PENDING_RECONCILIATION'`,
          [candidate.id, breach.rows[0].id, at],
        );
        return updated.rowCount === 1;
      });
      if (done) resolved += 1;
    }
    return resolved;
  }

  async #accountOf(transaction: DatabaseTransaction, holdId: string): Promise<string | undefined> {
    const selected = await transaction.query<{ trading_account_id: string } & QueryResultRow>(
      "SELECT trading_account_id FROM account_risk_holds WHERE id=$1",
      [holdId],
    );
    return selected.rows[0]?.trading_account_id;
  }
}

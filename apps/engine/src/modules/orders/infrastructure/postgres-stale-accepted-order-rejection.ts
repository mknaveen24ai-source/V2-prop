import { randomUUID } from "node:crypto";
import {
  assertAccountDayWrite,
  withOrderTransaction as withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import type {
  RejectStaleAcceptedOrderInput,
  RejectStaleAcceptedOrderResult,
  StaleAcceptedOrderPersistencePort,
} from "../application/stale-accepted-order-rejection-service.js";

interface OrderStateRow extends QueryResultRow {
  readonly trading_account_id: string;
  readonly order_type: string;
  readonly status: string;
  readonly created_at: Date;
}

/**
 * D-69 durable rejection of an ACCEPTED market order that outlived an Engine restart by more than
 * 30 s. One transaction, account row first then order row (the cancel path's lock order); the
 * UPDATE itself re-checks `status = 'ACCEPTED'` and `created_at < staleBefore`, so a concurrent
 * fill, an earlier rejection or a fresher order can never be overwritten. Re-running it for the
 * same order is a no-op that reports the current status. A day-fence refusal (the UTC boundary
 * window) throws and the caller defers: a stale order is never filled instead.
 */
export class PostgresStaleAcceptedOrderRejection implements StaleAcceptedOrderPersistencePort {
  constructor(private readonly database: DatabaseClient) {}

  rejectStaleAcceptedMarketOrder(
    input: RejectStaleAcceptedOrderInput,
  ): Promise<RejectStaleAcceptedOrderResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      const account = await transaction.query<{ status: string } & QueryResultRow>(
        "SELECT status FROM trading_accounts WHERE id=$1 FOR UPDATE",
        [input.accountId],
      );
      if (account.rows[0]?.status !== "ACTIVE") {
        return Object.freeze({ outcome: "ACCOUNT_NOT_ACTIVE" as const });
      }
      await assertAccountDayWrite(transaction, input.accountId);
      const selected = await transaction.query<OrderStateRow>(
        `SELECT trading_account_id, order_type, status, created_at
           FROM orders WHERE id = $1 FOR UPDATE`,
        [input.orderId],
      );
      const row = selected.rows[0];
      if (row === undefined) {
        return Object.freeze({ outcome: "NOT_ACCEPTED" as const, status: null });
      }
      if (row.trading_account_id !== input.accountId) {
        throw new Error("Stale order rejection account mismatch");
      }
      if (row.status !== "ACCEPTED" || row.order_type !== "MARKET") {
        return Object.freeze({ outcome: "NOT_ACCEPTED" as const, status: row.status });
      }
      const updated = await transaction.query<{ id: string } & QueryResultRow>(
        `UPDATE orders
            SET status = 'REJECTED', rejected_at = $3, rejection_code = $4, version = version + 1
          WHERE id = $1 AND trading_account_id = $2
            AND status = 'ACCEPTED' AND order_type = 'MARKET' AND created_at < $5
        RETURNING id`,
        [input.orderId, input.accountId, input.rejectedAt, input.rejectionCode, input.staleBefore],
      );
      if (updated.rows.length === 0) return Object.freeze({ outcome: "NOT_STALE" as const });

      // Same completion hand-off as a cancelled working order: when the last working order of
      // an active challenge attempt reaches a terminal state, the completion worker re-evaluates.
      const attempt = await transaction.query<{ attempt_id: string } & QueryResultRow>(
        `SELECT a.id AS attempt_id FROM challenge_phase_attempts a
           JOIN trading_accounts t ON t.id=a.trading_account_id
          WHERE a.trading_account_id=$1 AND a.status='ACTIVE' AND t.status='ACTIVE'`,
        [input.accountId],
      );
      const activeAttempt = attempt.rows[0];
      if (activeAttempt !== undefined) {
        const remaining = await transaction.query<{ has_working_orders: boolean } & QueryResultRow>(
          `SELECT EXISTS (
             SELECT 1 FROM orders WHERE trading_account_id=$1
               AND status IN ('PENDING','ACCEPTED','TRIGGERED')
           ) AS has_working_orders`,
          [input.accountId],
        );
        if (remaining.rows[0]?.has_working_orders === false) {
          await transaction.query(
            `INSERT INTO outbox_messages
               (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
             VALUES ($1,'ChallengeOrderTerminalized','ChallengePhaseAttempt',$2,$3::jsonb,$4,$4,0)`,
            [
              randomUUID(),
              activeAttempt.attempt_id,
              JSON.stringify({
                attemptId: activeAttempt.attempt_id,
                tradingAccountId: input.accountId,
                orderId: input.orderId,
                terminalStatus: "REJECTED",
                occurredAt: input.rejectedAt.toISOString(),
              }),
              input.rejectedAt,
            ],
          );
        }
      }
      return Object.freeze({ outcome: "REJECTED" as const });
    }).catch((error: unknown) => {
      throw new Error("Unable to durably reject stale accepted order", { cause: error });
    });
  }
}

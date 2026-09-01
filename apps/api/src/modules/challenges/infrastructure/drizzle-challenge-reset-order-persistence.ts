import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import type {
  ChallengeResetOrderPersistencePort,
  CreateChallengeResetOrderPersistenceInput,
  CreateChallengeResetOrderResult,
} from "../application/index.js";
import { assertResetEligible, challengeError, challengeResetPrice } from "../domain/index.js";

interface ResetOrderRow extends QueryResultRow {
  readonly id: string;
  readonly failed_attempt_id: string;
  readonly new_attempt_id: string | null;
  readonly reset_pnl: string;
  readonly reset_price: string;
  readonly price_currency: "USD";
  readonly status: string;
  readonly created_at: Date;
  readonly applied_at: Date | null;
  readonly challenge_phase_id: string;
}

function result(row: ResetOrderRow, replayed: boolean): CreateChallengeResetOrderResult {
  return Object.freeze({
    id: row.id,
    failedAttemptId: row.failed_attempt_id,
    newAttemptId: row.new_attempt_id,
    resetPnl: decimalFromString(row.reset_pnl).toFixed(8),
    resetPrice: decimalFromString(row.reset_price).toFixed(8),
    priceCurrency: row.price_currency,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    appliedAt: row.applied_at?.toISOString() ?? null,
    replayed,
  });
}

const RESET_ORDER_SELECT = `SELECT reset_order.id,reset_order.failed_attempt_id,
       reset_order.new_attempt_id,reset_order.reset_pnl::text,reset_order.reset_price::text,
       reset_order.price_currency,reset_order.status,reset_order.created_at,
       reset_order.applied_at,attempt.challenge_phase_id
  FROM challenge_reset_orders reset_order
  JOIN challenge_phase_attempts attempt ON attempt.id=reset_order.failed_attempt_id`;

export class DrizzleChallengeResetOrderPersistence implements ChallengeResetOrderPersistencePort {
  constructor(private readonly database: DatabaseClient) {}

  createResetOrder(
    input: CreateChallengeResetOrderPersistenceInput,
  ): Promise<CreateChallengeResetOrderResult> {
    return withTransaction(this.database.pool, async (transaction) => {
      const initialReplay = await transaction.query<ResetOrderRow>(
        `${RESET_ORDER_SELECT} WHERE reset_order.idempotency_key=$1`,
        [input.idempotencyOperationKey],
      );
      const initial = initialReplay.rows[0];
      if (initial !== undefined) return this.replay(initial, input.phaseId);

      const ownership = await transaction.query<
        { phase_number: number; base_price: string } & QueryResultRow
      >(
        `SELECT phase.phase_number,challenge_order.base_amount::text AS base_price
           FROM challenge_phases phase
           JOIN challenges challenge ON challenge.id=phase.challenge_id
           JOIN challenge_orders challenge_order ON challenge_order.id=challenge.challenge_order_id
          WHERE phase.id=$1 AND challenge.user_id=$2`,
        [input.phaseId, input.userId],
      );
      const owned = ownership.rows[0];
      if (owned === undefined) {
        throw challengeError("CHALLENGE_NOT_FOUND", "Challenge phase was not found");
      }

      const latestAttempt = await transaction.query<
        { id: string; status: string; trading_account_id: string } & QueryResultRow
      >(
        `SELECT id,status,trading_account_id
           FROM challenge_phase_attempts
          WHERE challenge_phase_id=$1
          ORDER BY attempt_number DESC
          LIMIT 1
          FOR UPDATE`,
        [input.phaseId],
      );
      const failed = latestAttempt.rows[0];
      if (failed === undefined) {
        throw challengeError(
          "CHALLENGE_RESET_NOT_ALLOWED",
          "A Challenge phase without an attempt cannot be reset",
        );
      }

      const concurrentReplay = await transaction.query<ResetOrderRow>(
        `${RESET_ORDER_SELECT} WHERE reset_order.idempotency_key=$1`,
        [input.idempotencyOperationKey],
      );
      const concurrent = concurrentReplay.rows[0];
      if (concurrent !== undefined) return this.replay(concurrent, input.phaseId);

      assertResetEligible(failed.status as Parameters<typeof assertResetEligible>[0]);

      const validOrder = await transaction.query<{ status: string } & QueryResultRow>(
        `SELECT status FROM challenge_reset_orders
          WHERE failed_attempt_id=$1
            AND status IN ('CREATED','AWAITING_PAYMENT','PAYMENT_CONFIRMED','MISMATCH_REVIEW','COMPLETED')
          LIMIT 1`,
        [failed.id],
      );
      const existingValid = validOrder.rows[0];
      if (existingValid !== undefined) {
        throw challengeError(
          existingValid.status === "COMPLETED"
            ? "CHALLENGE_RESET_ALREADY_COMPLETED"
            : "CHALLENGE_RESET_ALREADY_PENDING",
          existingValid.status === "COMPLETED"
            ? "The failed attempt has already been reset"
            : "The failed attempt already has a valid reset order",
        );
      }

      const pnl = await transaction.query<{ reset_pnl: string } & QueryResultRow>(
        `SELECT COALESCE(SUM(net_realized_pnl),0)::text AS reset_pnl
           FROM trade_executions
          WHERE trading_account_id=$1
            AND execution_type IN ('CLOSE','PARTIAL_CLOSE','SL','TP','LIQUIDATION')
            AND net_realized_pnl IS NOT NULL`,
        [failed.trading_account_id],
      );
      const resetPnl = decimalFromString(pnl.rows[0]?.reset_pnl ?? "0").toFixed(8);
      const resetPrice = challengeResetPrice(owned.base_price, resetPnl, owned.phase_number);

      const inserted = await transaction.query<ResetOrderRow>(
        `INSERT INTO challenge_reset_orders
           (id,failed_attempt_id,new_attempt_id,reset_pnl,reset_price,price_currency,status,
            idempotency_key,created_at,updated_at,applied_at,version)
         VALUES ($1,$2,NULL,$3,$4,'USD','AWAITING_PAYMENT',$5,$6,$6,NULL,0)
         RETURNING id,failed_attempt_id,new_attempt_id,reset_pnl::text,reset_price::text,
                   price_currency,status,created_at,applied_at,$7::uuid AS challenge_phase_id`,
        [
          input.resetOrderId,
          failed.id,
          resetPnl,
          resetPrice,
          input.idempotencyOperationKey,
          input.createdAt,
          input.phaseId,
        ],
      );
      const created = inserted.rows[0];
      if (created === undefined)
        throw challengeError("STATE_CONFLICT", "Reset order was not created");
      return result(created, false);
    });
  }

  private replay(row: ResetOrderRow, phaseId: string): CreateChallengeResetOrderResult {
    if (row.challenge_phase_id !== phaseId) {
      throw challengeError(
        "IDEMPOTENCY_CONFLICT",
        "Idempotency key was already used for a different reset request",
      );
    }
    return result(row, true);
  }
}

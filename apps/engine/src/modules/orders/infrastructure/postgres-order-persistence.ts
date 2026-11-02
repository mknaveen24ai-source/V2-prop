import { randomUUID } from "node:crypto";
import {
  assertAccountDayWrite,
  assertExposureEntitlement,
  fundedNewsTriggerError,
  gateLifecycleForCommand,
  recordQualifyingAccountActivity,
  TradingEntitlementError,
  withLifecycleSavepoint,
  beginAccountTerminalReduction,
  withOrderTransaction as withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import type { OrderRecord, OrderStatus, OrderType, OrderSide } from "../domain/index.js";
import {
  OrderPersistenceFailure,
  type CancelPendingOrderPersistenceResult,
  type OrderPersistencePort,
  type PendingTriggerPersistencePort,
  type PersistOrderInput,
  type PersistOrderResult,
  type TriggerPendingOrderInput,
  type TriggerPendingOrderPersistenceResult,
} from "../application/ports.js";

interface OrderRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly client_command_id: string;
  readonly order_type: OrderType;
  readonly side: OrderSide;
  readonly symbol: string;
  readonly requested_volume: string;
  readonly requested_price: string | null;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly status: OrderStatus;
  readonly created_at: Date;
  readonly activated_at: Date | null;
  readonly triggered_at: Date | null;
  readonly filled_at: Date | null;
  readonly cancelled_at: Date | null;
  readonly rejected_at: Date | null;
  readonly rejection_code: string | null;
  readonly version: string;
}

const ORDER_COLUMNS = `id, trading_account_id, client_command_id, order_type, side, symbol,
  requested_volume, requested_price, stop_loss, take_profit, status, created_at, activated_at,
  triggered_at, filled_at, cancelled_at, rejected_at, rejection_code, version`;

/** Returned from a transaction (so terminalization or expiry commits); the caller then refuses. */
interface LifecycleBlocked {
  readonly outcome: "LIFECYCLE_BLOCKED";
  readonly code: "ACCOUNT_NOT_ACTIVE" | "BILLING_NOT_ENTITLED";
}

function lifecycleBlocked(code: LifecycleBlocked["code"]): LifecycleBlocked {
  return Object.freeze({ outcome: "LIFECYCLE_BLOCKED" as const, code });
}

export class GlobalOrderHaltError extends Error {
  override readonly name = "GlobalOrderHaltError";
}

export class AccountTradingAuthorityError extends Error {
  override readonly name = "AccountTradingAuthorityError";

  constructor(readonly reason: "NOT_ACTIVE" | "STALE_VERSION") {
    super("Durable trading-account authority rejected new risk");
  }
}

function mapOrder(row: OrderRow): OrderRecord {
  return Object.freeze({
    id: row.id,
    accountId: row.trading_account_id,
    clientCommandId: row.client_command_id,
    orderType: row.order_type,
    side: row.side,
    symbol: row.symbol,
    requestedVolume: row.requested_volume,
    requestedPrice: row.requested_price,
    stopLoss: row.stop_loss,
    takeProfit: row.take_profit,
    status: row.status,
    createdAt: row.created_at,
    activatedAt: row.activated_at,
    triggeredAt: row.triggered_at,
    filledAt: row.filled_at,
    cancelledAt: row.cancelled_at,
    rejectedAt: row.rejected_at,
    rejectionCode: row.rejection_code,
    version: BigInt(row.version),
  });
}

async function selectByCommand(
  transaction: DatabaseTransaction,
  accountId: string,
  clientCommandId: string,
): Promise<OrderRecord | undefined> {
  const result = await transaction.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS}
       FROM orders
      WHERE trading_account_id = $1 AND client_command_id = $2`,
    [accountId, clientCommandId],
  );
  const row = result.rows[0];
  return row === undefined ? undefined : mapOrder(row);
}

export class PostgresOrderPersistence
  implements OrderPersistencePort, PendingTriggerPersistencePort
{
  constructor(private readonly database: DatabaseClient) {}

  async findByCommand(
    accountId: string,
    clientCommandId: string,
  ): Promise<OrderRecord | undefined> {
    try {
      const result = await this.database.query<OrderRow>(
        `SELECT ${ORDER_COLUMNS}
           FROM orders
          WHERE trading_account_id = $1 AND client_command_id = $2`,
        [accountId, clientCommandId],
      );
      const row = result.rows[0];
      return row === undefined ? undefined : mapOrder(row);
    } catch {
      throw new OrderPersistenceFailure("Unable to recover order command outcome");
    }
  }

  async createOrReplay(input: PersistOrderInput): Promise<PersistOrderResult> {
    try {
      const persisted = await withTransaction(this.database.pool, async (transaction) => {
        const previous = await selectByCommand(
          transaction,
          input.command.accountId,
          input.command.clientCommandId,
        );
        if (previous !== undefined)
          return Object.freeze({ outcome: "REPLAY" as const, order: previous });
        const authority = await transaction.query<
          { status: string; version: string } & QueryResultRow
        >(
          `SELECT status,version::text
             FROM trading_accounts
            WHERE id=$1
            FOR UPDATE`,
          [input.command.accountId],
        );
        const account = authority.rows[0];
        if (account === undefined) throw new Error("Trading account authority row is missing");
        if (account.status !== "ACTIVE") {
          throw new AccountTradingAuthorityError("NOT_ACTIVE");
        }
        if (BigInt(account.version) !== input.expectedAccountVersion) {
          throw new AccountTradingAuthorityError("STALE_VERSION");
        }
        const halt = await transaction.query<{ halted: boolean } & QueryResultRow>(
          "SELECT halted FROM global_order_halt WHERE id=1 FOR SHARE",
          [],
        );
        if (halt.rows[0] === undefined || halt.rows[0].halted) {
          throw new GlobalOrderHaltError("New orders are globally halted");
        }
        // Lifecycle gate: commit any due terminalization or expiry, then refuse after commit.
        const gate = await gateLifecycleForCommand(transaction, input.command.accountId, "ENTRY");
        if (gate.kind === "BLOCKED") return lifecycleBlocked(gate.code);
        await assertExposureEntitlement(transaction, input.command.accountId, input.command.symbol);
        await assertAccountDayWrite(transaction, input.command.accountId);
        try {
          input.validateQuote?.();
        } catch {
          throw new TradingEntitlementError("FEED_UNAVAILABLE");
        }
        const insertOrder = async (): Promise<
          { done: true; value: OrderRow | undefined } | { done: false }
        > => {
          const inserted = await transaction.query<OrderRow>(
            `INSERT INTO orders
             (id, trading_account_id, client_command_id, order_type, side, symbol,
              requested_volume, requested_price, stop_loss, take_profit, status, created_at, version)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 0)
           ON CONFLICT (trading_account_id, client_command_id) DO NOTHING
           RETURNING ${ORDER_COLUMNS}`,
            [
              input.id,
              input.command.accountId,
              input.command.clientCommandId,
              input.command.orderType,
              input.command.side,
              input.command.symbol,
              input.command.requestedVolume,
              input.command.requestedPrice,
              input.command.stopLoss,
              input.command.takeProfit,
              input.status,
              input.createdAt,
            ],
          );
          const row = inserted.rows[0];
          if (row === undefined) return { done: true, value: undefined };
          if (gate.kind !== "CLEAR") return { done: true, value: row };
          const activity = await recordQualifyingAccountActivity(
            transaction,
            gate.lifecycle,
            {
              tradingAccountId: input.command.accountId,
              source: {
                type: "ORDER",
                orderId: row.id,
                orderType: row.order_type,
                status: row.status,
              },
              sourceVersion: BigInt(row.version),
            },
            { coverage: gate.coverage },
          );
          return activity.kind === "BLOCKED" ? { done: false } : { done: true, value: row };
        };
        let created: OrderRow | undefined;
        if (gate.kind === "CLEAR") {
          const guarded = await withLifecycleSavepoint(
            transaction,
            input.command.accountId,
            insertOrder,
          );
          if (guarded.kind === "BLOCKED") return lifecycleBlocked(guarded.gate.code);
          created = guarded.value;
        } else {
          const direct = await insertOrder();
          created = direct.done ? direct.value : undefined;
        }
        if (created !== undefined) {
          return Object.freeze({ outcome: "CREATED", order: mapOrder(created) });
        }

        const replay = await selectByCommand(
          transaction,
          input.command.accountId,
          input.command.clientCommandId,
        );
        if (replay === undefined) {
          throw new Error("Order idempotency conflict did not expose a durable row");
        }
        return Object.freeze({ outcome: "REPLAY", order: replay });
      });
      if (persisted.outcome === "LIFECYCLE_BLOCKED")
        throw new TradingEntitlementError(persisted.code);
      return persisted;
    } catch (error: unknown) {
      const newsError = fundedNewsTriggerError(error);
      if (newsError) throw newsError;
      if (
        error instanceof TradingEntitlementError ||
        error instanceof GlobalOrderHaltError ||
        error instanceof AccountTradingAuthorityError
      ) {
        throw error;
      }
      throw new OrderPersistenceFailure("Unable to durably create or replay order", {
        cause: error,
      });
    }
  }

  async cancelPending(
    accountId: string,
    orderId: string,
    cancelledAt: Date,
    systemNews = false,
  ): Promise<CancelPendingOrderPersistenceResult> {
    try {
      return await withTransaction(this.database.pool, async (transaction) => {
        // Match order entry, execution and completion's account-first lock order.
        // Concurrent cancellations must not both overlook the final working order.
        await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
          accountId,
        ]);
        const selected = await transaction.query<OrderRow>(
          `SELECT ${ORDER_COLUMNS}
             FROM orders
            WHERE id = $1
            FOR UPDATE`,
          [orderId],
        );
        const row = selected.rows[0];
        if (row === undefined) return Object.freeze({ outcome: "NOT_FOUND" as const });
        if (row.trading_account_id !== accountId) {
          return Object.freeze({ outcome: "ACCOUNT_MISMATCH" as const });
        }
        if (row.status === "CANCELLED") {
          return Object.freeze({ outcome: "ALREADY_CANCELLED" as const, order: mapOrder(row) });
        }
        if (
          row.status !== "PENDING" &&
          !(systemNews && ["ACCEPTED", "TRIGGERED"].includes(row.status))
        ) {
          return Object.freeze({ outcome: "NOT_PENDING" as const });
        }
        if (systemNews) {
          const authority = await transaction.query(
            `SELECT i.id FROM funded_news_intents i JOIN funded_news_restrictions n ON n.id=i.restriction_id JOIN trading_accounts t ON t.id=n.trading_account_id
            WHERE i.order_id=$1 AND n.trading_account_id=$2 AND n.state='LOCKED' AND t.purpose='FUNDED'
            AND NOT EXISTS(SELECT 1 FROM trade_executions WHERE order_id=$1)`,
            [orderId, accountId],
          );
          if (!authority.rowCount) throw new Error("NEWS_CANCELLATION_AUTHORITY_REQUIRED");
        }
        await assertAccountDayWrite(transaction, accountId);

        const updated = await transaction.query<OrderRow>(
          `UPDATE orders
              SET status = 'CANCELLED', cancelled_at = $3, version = version + 1
            WHERE id = $1 AND trading_account_id = $2 AND status = $5 AND version = $4
            RETURNING ${ORDER_COLUMNS}`,
          [orderId, accountId, cancelledAt, row.version, row.status],
        );
        const cancelled = updated.rows[0];
        if (cancelled === undefined) {
          throw new Error("Locked pending order could not be cancelled at its current version");
        }

        const attempt = await transaction.query<{ attempt_id: string } & QueryResultRow>(
          `SELECT a.id AS attempt_id FROM challenge_phase_attempts a
             JOIN trading_accounts t ON t.id=a.trading_account_id
            WHERE a.trading_account_id=$1 AND a.status='ACTIVE' AND t.status='ACTIVE'`,
          [accountId],
        );
        const activeAttempt = attempt.rows[0];
        if (activeAttempt !== undefined) {
          const remaining = await transaction.query<
            { has_working_orders: boolean } & QueryResultRow
          >(
            `SELECT EXISTS (
               SELECT 1 FROM orders WHERE trading_account_id=$1
                 AND status IN ('PENDING','ACCEPTED','TRIGGERED')
             ) AS has_working_orders`,
            [accountId],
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
                  tradingAccountId: accountId,
                  orderId,
                  terminalStatus: "CANCELLED",
                  occurredAt: cancelledAt.toISOString(),
                }),
                cancelledAt,
              ],
            );
          }
        }
        return Object.freeze({ outcome: "CANCELLED" as const, order: mapOrder(cancelled) });
      });
    } catch {
      throw new OrderPersistenceFailure("Unable to durably cancel pending order");
    }
  }

  async cancelOutstandingForTerminalBreach(
    accountId: string,
    cancelledAt: Date,
  ): Promise<
    readonly Readonly<{
      id: string;
      previousStatus: "PENDING" | "ACCEPTED" | "TRIGGERED";
    }>[]
  > {
    try {
      const result = await withTransaction(this.database.pool, async (transaction) => {
        const authority = await transaction.query<{ status: string } & QueryResultRow>(
          "SELECT status FROM trading_accounts WHERE id=$1 FOR UPDATE",
          [accountId],
        );
        if (authority.rows[0]?.status === "BREACH_PROCESSING")
          await beginAccountTerminalReduction(transaction, accountId);
        else await assertAccountDayWrite(transaction, accountId);
        return transaction.query<
          {
            id: string;
            previous_status: "PENDING" | "ACCEPTED" | "TRIGGERED";
          } & QueryResultRow
        >(
          `WITH candidates AS (
             SELECT id,status FROM orders
              WHERE trading_account_id=$1 AND status IN ('PENDING','ACCEPTED','TRIGGERED')
              FOR UPDATE
           ), updated AS (
             UPDATE orders target
                SET status='CANCELLED',cancelled_at=$2,version=version+1
               FROM candidates
              WHERE target.id=candidates.id
              RETURNING target.id,candidates.status AS previous_status
           )
           SELECT id,previous_status FROM updated ORDER BY id`,
          [accountId, cancelledAt],
        );
      });
      return Object.freeze(
        result.rows.map((row) =>
          Object.freeze({ id: row.id, previousStatus: row.previous_status }),
        ),
      );
    } catch (error: unknown) {
      const newsError = fundedNewsTriggerError(error);
      if (newsError) throw newsError;
      throw new OrderPersistenceFailure("Unable to cancel terminal-breach order backlog", {
        cause: error,
      });
    }
  }

  async triggerPending(
    input: TriggerPendingOrderInput,
  ): Promise<TriggerPendingOrderPersistenceResult> {
    if (!(input.triggeredAt instanceof Date) || !Number.isFinite(input.triggeredAt.getTime())) {
      throw new OrderPersistenceFailure("triggeredAt must be a valid Date");
    }
    try {
      const settled = await withTransaction(this.database.pool, async (transaction) => {
        const authority = await transaction.query<
          { status: string; version: string } & QueryResultRow
        >(
          `SELECT status,version::text
             FROM trading_accounts
            WHERE id=$1
            FOR UPDATE`,
          [input.accountId],
        );
        const account = authority.rows[0];
        if (account === undefined || account.status !== "ACTIVE") {
          return Object.freeze({ outcome: "ACCOUNT_INACTIVE" as const });
        }
        if (BigInt(account.version) !== input.expectedAccountVersion) {
          return Object.freeze({ outcome: "ACCOUNT_STATE_STALE" as const });
        }
        const replayOrder = await transaction.query<OrderRow>(
          `SELECT ${ORDER_COLUMNS} FROM orders WHERE id=$1`,
          [input.orderId],
        );
        if (replayOrder.rows[0]?.status !== "TRIGGERED")
          await assertAccountDayWrite(transaction, input.accountId);
        const selected = await transaction.query<OrderRow>(
          `SELECT ${ORDER_COLUMNS}
             FROM orders
            WHERE id = $1
            FOR UPDATE`,
          [input.orderId],
        );
        const row = selected.rows[0];
        if (row === undefined) return Object.freeze({ outcome: "NOT_FOUND" as const });
        if (row.trading_account_id !== input.accountId) {
          return Object.freeze({ outcome: "ACCOUNT_MISMATCH" as const });
        }
        if (row.status === "TRIGGERED") {
          return Object.freeze({ outcome: "ALREADY_TRIGGERED" as const, order: mapOrder(row) });
        }
        if (row.status !== "PENDING") {
          return Object.freeze({ outcome: "NOT_PENDING" as const, order: mapOrder(row) });
        }
        if (BigInt(row.version) !== input.expectedVersion) {
          return Object.freeze({ outcome: "VERSION_MISMATCH" as const, order: mapOrder(row) });
        }

        const gate = await gateLifecycleForCommand(transaction, input.accountId, "ENTRY");
        if (gate.kind === "BLOCKED") return lifecycleBlocked(gate.code);
        await assertExposureEntitlement(transaction, input.accountId, row.symbol);
        try {
          input.validateQuote?.();
        } catch {
          throw new TradingEntitlementError("FEED_UNAVAILABLE");
        }
        const updated = await transaction.query<OrderRow>(
          `UPDATE orders
              SET status = 'TRIGGERED', triggered_at = $3, version = version + 1
            WHERE id = $1 AND trading_account_id = $2 AND status = 'PENDING' AND version = $4
            RETURNING ${ORDER_COLUMNS}`,
          [input.orderId, input.accountId, input.triggeredAt, row.version],
        );
        const triggered = updated.rows[0];
        if (triggered === undefined) {
          throw new Error("Locked pending order could not be triggered at its current version");
        }
        return Object.freeze({ outcome: "TRIGGERED" as const, order: mapOrder(triggered) });
      });
      if (settled.outcome === "LIFECYCLE_BLOCKED") throw new TradingEntitlementError(settled.code);
      return settled;
    } catch (error: unknown) {
      const newsError = fundedNewsTriggerError(error);
      if (newsError) throw newsError;
      if (error instanceof TradingEntitlementError || error instanceof OrderPersistenceFailure)
        throw error;
      throw new OrderPersistenceFailure("Unable to durably trigger pending order", {
        cause: error,
      });
    }
  }
}

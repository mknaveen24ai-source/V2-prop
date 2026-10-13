import { randomUUID } from "node:crypto";
import {
  setBalanceMutationSource,
  withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import type { EngineMarketData } from "../../market-data/application/index.js";
import type { EngineRuntime } from "../../runtime/application/index.js";

export interface AdminBalanceCommand {
  readonly accountId: string;
  readonly adminId: string;
  readonly adminSessionId: string;
  readonly breakGlassId: string;
  readonly governanceRequestId: string;
  readonly targetBalance: string;
  readonly expectedBalance: string;
  readonly reason: string;
  readonly reference?: string;
  readonly requestId: string;
  readonly idempotencyKey: string;
}

interface AccountRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly status: string;
  readonly currency: string;
  readonly balance: string;
  readonly realized_pnl_snapshot: string;
}

interface AdjustmentRow extends QueryResultRow {
  readonly id: string;
  readonly before_balance: string;
  readonly after_balance: string;
  readonly direction: "DEBIT" | "CREDIT";
  readonly amount: string;
  readonly metadata: unknown;
}

export class AdminBalanceAdjustmentError extends Error {
  override readonly name = "AdminBalanceAdjustmentError";
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function target(value: string) {
  if (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/.test(value))
    throw new AdminBalanceAdjustmentError(
      "INVALID_TARGET_BALANCE",
      "Target balance must be a nonnegative numeric(24,8)",
    );
  return decimalFromString(value);
}

export class AdminBalanceAdjustmentService {
  constructor(
    private readonly database: DatabaseClient,
    private readonly runtime: EngineRuntime,
    private readonly marketData: EngineMarketData,
  ) {}

  async setBalance(command: AdminBalanceCommand) {
    const targetAmount = target(command.targetBalance);
    if (command.reason.trim().length < 3 || command.idempotencyKey.trim().length < 1)
      throw new AdminBalanceAdjustmentError(
        "INVALID_BALANCE_COMMAND",
        "Reason and idempotency key are required",
      );
    return this.runtime.executeAccountCommand(command.accountId, async (account) => {
      const settled = await withTransaction(this.database.pool, async (transaction) => {
        await transaction.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          command.idempotencyKey,
        ]);
        const selected = await transaction.query<AccountRow>(
          `SELECT id,user_id,status,currency,balance,realized_pnl_snapshot
             FROM trading_accounts WHERE id=$1 FOR UPDATE`,
          [command.accountId],
        );
        const row = selected.rows[0];
        if (row === undefined || row.currency !== "USD")
          throw new AdminBalanceAdjustmentError("ACCOUNT_NOT_ACTIVE", "USD account is required");
        const previous = await transaction.query<AdjustmentRow>(
          `SELECT adjustment.id,adjustment.before_balance,adjustment.after_balance,
                  adjustment.direction,adjustment.amount,ledger.metadata
             FROM ledger_transactions ledger
             JOIN balance_adjustments adjustment ON adjustment.ledger_transaction_id=ledger.id
            WHERE ledger.idempotency_key=$1`,
          [`admin-force-balance:${command.idempotencyKey}`],
        );
        if (previous.rows[0] !== undefined) {
          const old = previous.rows[0];
          const metadata = old.metadata as Record<string, unknown>;
          if (
            metadata["accountId"] !== command.accountId ||
            metadata["targetBalance"] !== decimalToString(targetAmount) ||
            metadata["adminId"] !== command.adminId ||
            metadata["reason"] !== command.reason ||
            metadata["reference"] !== (command.reference ?? null) ||
            metadata["governanceRequestId"] !== command.governanceRequestId ||
            metadata["expectedBalance"] !== command.expectedBalance
          )
            throw new AdminBalanceAdjustmentError(
              "IDEMPOTENCY_KEY_CONFLICT",
              "Idempotency key conflicts with a prior adjustment",
            );
          return {
            adjustmentId: old.id,
            before: old.before_balance,
            delta: decimalToString(decimalFromString(old.after_balance).minus(old.before_balance)),
            after: old.after_balance,
            realizedPnl: row.realized_pnl_snapshot,
            replay: true,
          };
        }
        if (row.status !== "ACTIVE" || account.status !== "ACTIVE")
          throw new AdminBalanceAdjustmentError(
            "ACCOUNT_NOT_ACTIVE",
            "Only active accounts can be adjusted",
          );
        for (const position of account.positions)
          this.marketData.requireTradableQuote(position.symbol);
        if (!decimalFromString(row.balance).equals(command.expectedBalance))
          throw new AdminBalanceAdjustmentError(
            "BALANCE_PREVIEW_STALE",
            "Account balance changed since preview",
          );
        const elevation = await transaction.query(
          `SELECT 1 FROM admin_break_glass_sessions
            WHERE id=$1 AND admin_id=$2 AND admin_session_id=$3 AND revoked_at IS NULL
              AND expires_at>CURRENT_TIMESTAMP FOR SHARE`,
          [command.breakGlassId, command.adminId, command.adminSessionId],
        );
        if (elevation.rowCount !== 1)
          throw new AdminBalanceAdjustmentError(
            "BREAK_GLASS_REQUIRED",
            "Active break-glass elevation is required",
          );
        {
          const approved = await transaction.query<
            { payload: unknown; execution_status: string } & QueryResultRow
          >(
            `SELECT payload,execution_status FROM admin_governance_requests
              WHERE id=$1 AND action_type='FORCE_SET_BALANCE' AND status='APPROVED'
                AND target_type='TRADING_ACCOUNT' AND target_id=$2
                AND requester_admin_id=$3 FOR UPDATE`,
            [command.governanceRequestId, command.accountId, command.adminId],
          );
          const approval = approved.rows[0];
          if (
            approval === undefined ||
            approval.execution_status !== "AWAITING_EXECUTION" ||
            (approval.payload as Record<string, unknown>)["targetBalance"] !==
              decimalToString(targetAmount)
          )
            throw new AdminBalanceAdjustmentError(
              "GOVERNANCE_APPROVAL_REQUIRED",
              "Approved immutable balance payload is required",
            );
        }
        const before = decimalFromString(row.balance);
        const delta = targetAmount.minus(before);
        if (delta.isZero())
          throw new AdminBalanceAdjustmentError(
            "BALANCE_UNCHANGED",
            "Target balance equals current balance",
          );
        const amount = delta.abs();
        const direction = delta.isPositive() ? "CREDIT" : "DEBIT";
        const counterparty = delta.isPositive() ? "DEBIT" : "CREDIT";
        const adjustmentId = randomUUID();
        const ledgerId = randomUUID();
        const now = new Date();
        const metadata = {
          accountId: command.accountId,
          adminId: command.adminId,
          targetBalance: decimalToString(targetAmount),
          breakGlassId: command.breakGlassId,
          governanceRequestId: command.governanceRequestId ?? null,
          requestId: command.requestId,
          reference: command.reference ?? null,
          reason: command.reason,
          expectedBalance: command.expectedBalance,
        };
        await transaction.query(
          `INSERT INTO ledger_transactions
             (id,transaction_type,source_type,source_id,idempotency_key,status,description,
              occurred_at,posted_at,metadata,created_at)
           VALUES ($1,'ADMIN_FORCE_BALANCE_ADJUSTMENT','BALANCE_ADJUSTMENT',$2,$3,'POSTED',$4,$5,$5,$6::jsonb,$5)`,
          [
            ledgerId,
            adjustmentId,
            `admin-force-balance:${command.idempotencyKey}`,
            command.reason,
            now,
            JSON.stringify(metadata),
          ],
        );
        await transaction.query(
          `INSERT INTO balance_adjustments
             (id,trading_account_id,ledger_transaction_id,direction,amount,before_balance,
              after_balance,reason,admin_id,created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            adjustmentId,
            command.accountId,
            ledgerId,
            direction,
            decimalToString(amount),
            row.balance,
            decimalToString(targetAmount),
            command.reason,
            command.adminId,
            now,
          ],
        );
        await transaction.query(
          `INSERT INTO ledger_entries
             (id,ledger_transaction_id,ledger_scope,account_id,user_id,entry_type,direction,
              amount,currency,metadata,created_at)
           VALUES ($1,$2,'TRADING_ACCOUNT',$3,$4,'ADMIN_FORCE_BALANCE_ADJUSTMENT',$5,$6,'USD','{}'::jsonb,$7),
                  ($8,$2,'PLATFORM',NULL,NULL,'ADMIN_FORCE_BALANCE_COUNTERPARTY',$9,$6,'USD','{}'::jsonb,$7)`,
          [
            randomUUID(),
            ledgerId,
            command.accountId,
            row.user_id,
            direction,
            decimalToString(amount),
            now,
            randomUUID(),
            counterparty,
          ],
        );
        await setBalanceMutationSource(transaction, {
          tradingAccountId: command.accountId,
          sourceType: "ADMIN_BALANCE_ADJUSTMENT",
          sourceEventId: adjustmentId,
        });
        await transaction.query(
          `UPDATE trading_accounts SET balance=$2,equity_snapshot=equity_snapshot+$3,
                  updated_at=$4,version=version+1 WHERE id=$1`,
          [command.accountId, decimalToString(targetAmount), decimalToString(delta), now],
        );
        await transaction.query(
          `UPDATE admin_governance_requests SET execution_status='EXECUTED' WHERE id=$1`,
          [command.governanceRequestId],
        );
        await transaction.query(
          `INSERT INTO security_events
             (id,principal_type,principal_id,session_id,event_type,success,metadata,created_at)
           VALUES ($1,'ADMIN',$2,$3,'FORCE_BALANCE_CHANGED',true,$4::jsonb,$5)`,
          [
            randomUUID(),
            command.adminId,
            command.adminSessionId,
            JSON.stringify({
              actorRole: "SUPER_ADMIN",
              target: { type: "TRADING_ACCOUNT", id: command.accountId },
              reason: command.reason,
              before: { balance: row.balance },
              after: {
                balance: decimalToString(targetAmount),
                delta: decimalToString(delta),
                adjustmentId,
                breakGlassId: command.breakGlassId,
                governanceRequestId: command.governanceRequestId ?? null,
              },
              requestId: command.requestId,
            }),
            now,
          ],
        );
        return {
          adjustmentId,
          before: row.balance,
          delta: decimalToString(delta),
          after: decimalToString(targetAmount),
          realizedPnl: row.realized_pnl_snapshot,
          replay: false,
        };
      });
      const hotState = this.runtime.hotState;
      if (hotState === null)
        throw new AdminBalanceAdjustmentError(
          "ENGINE_UNAVAILABLE",
          "Engine hot state is unavailable after adjustment",
        );
      if (hotState.requireAccount(command.accountId).balance !== settled.after) {
        hotState.updateAccountSettledBalance(command.accountId, settled.after, settled.realizedPnl);
      }
      // An administrative capital movement has no purchased intraday loss-offset
      // contract. Its durable authority is blocked by the same balance trigger.
      // Contain before evaluating the reduced equity against the old trading floor.
      this.runtime.containCapitalMovement(command.accountId);
      return Object.freeze({
        adjustmentId: settled.adjustmentId,
        before: settled.before,
        delta: settled.delta,
        after: settled.after,
        replay: settled.replay,
        riskStatus: "UNAVAILABLE" as const,
        riskAsOf: null,
      });
    });
  }
}

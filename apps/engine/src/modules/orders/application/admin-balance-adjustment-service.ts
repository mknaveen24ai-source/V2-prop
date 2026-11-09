import { randomUUID } from "node:crypto";
import { isIP } from "node:net";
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
  /** O-02: request origin for the admin audit event written in this transaction. */
  readonly auditIp?: string;
  readonly auditUserAgent?: string;
}

interface AccountRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly status: string;
  readonly currency: string;
  readonly purpose: string;
  readonly starting_balance: string;
  readonly equity_snapshot: string;
  readonly floating_pnl_snapshot: string;
  readonly used_margin_snapshot: string;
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
    marketData: EngineMarketData,
  ) {
    // Keep the existing composition signature; approved adjustments require flatness.
    void marketData;
  }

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
          `SELECT id,user_id,status,currency,purpose,starting_balance,balance,equity_snapshot,
                  floating_pnl_snapshot,used_margin_snapshot,realized_pnl_snapshot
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
            replay: true,
          };
        }
        if (row.status !== "ACTIVE" || account.status !== "ACTIVE")
          throw new AdminBalanceAdjustmentError(
            "ACCOUNT_NOT_ACTIVE",
            "Only active accounts can be adjusted",
          );
        // PV-ROLLING-MODEL-002 M2: a quarantined legacy account has no lifecycle and the schema
        // has no reviewed disposition that lifts a quarantine. This path locks the account and
        // restores ACTIVE at its end, so it must never run for one.
        const quarantined = await transaction.query(
          "SELECT 1 FROM account_lifecycle_adoptions WHERE trading_account_id=$1 AND disposition='QUARANTINED'",
          [command.accountId],
        );
        if (quarantined.rowCount !== 0)
          throw new AdminBalanceAdjustmentError(
            "ACCOUNT_LIFECYCLE_QUARANTINED",
            "A quarantined legacy account cannot be adjusted",
          );
        // No cashflow-offset policy was approved for evaluation or competition risk.
        // A flat funded account has only its original immutable static loss floor.
        if (row.purpose !== "FUNDED")
          throw new AdminBalanceAdjustmentError(
            "ACCOUNT_CAPITAL_POLICY_UNSUPPORTED",
            "Only funded accounts have an approved capital adjustment policy",
          );
        const discovery = await transaction.query<
          { funded_id: string; instance_id: string } & QueryResultRow
        >(
          `SELECT f.id AS funded_id,i.id AS instance_id FROM funded_accounts f
            JOIN funded_account_instances i ON i.funded_account_id=f.id
            WHERE i.trading_account_id=$1 AND i.status='ACTIVE'`,
          [command.accountId],
        );
        const funded = discovery.rows[0];
        if (discovery.rowCount !== 1 || funded === undefined)
          throw new AdminBalanceAdjustmentError(
            "ACCOUNT_AUTHORITY_CONFLICT",
            "One active funded instance is required",
          );
        await transaction.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE", [
          funded.funded_id,
        ]);
        await transaction.query("SELECT id FROM funded_account_instances WHERE id=$1 FOR UPDATE", [
          funded.instance_id,
        ]);
        await transaction.query("SELECT public.assert_account_day_write($1)", [command.accountId]);
        const authority = await transaction.query<
          { original_funded_size: string } & QueryResultRow
        >(
          `SELECT f.original_funded_size::text FROM funded_accounts f JOIN funded_account_instances i ON i.funded_account_id=f.id
           WHERE f.id=$1 AND i.id=$2 AND i.trading_account_id=$3 AND i.status='ACTIVE' AND f.status='ACTIVE'`,
          [funded.funded_id, funded.instance_id, command.accountId],
        );
        const original = authority.rows[0]?.original_funded_size;
        if (original === undefined || !decimalFromString(original).equals(row.starting_balance))
          throw new AdminBalanceAdjustmentError(
            "ACCOUNT_AUTHORITY_CONFLICT",
            "Original funded principal must match account authority",
          );
        const flatness = await transaction.query<{ flat: boolean } & QueryResultRow>(
          `SELECT NOT EXISTS(SELECT 1 FROM positions WHERE trading_account_id=$1 AND status IN ('OPEN','CLOSING'))
             AND NOT EXISTS(SELECT 1 FROM orders WHERE trading_account_id=$1 AND status IN ('PENDING','ACCEPTED','TRIGGERED')) AS flat`,
          [command.accountId],
        );
        if (
          !flatness.rows[0]?.flat ||
          account.positions.length !== 0 ||
          !decimalFromString(row.used_margin_snapshot).isZero() ||
          !decimalFromString(row.floating_pnl_snapshot).isZero() ||
          !decimalFromString(row.equity_snapshot).equals(row.balance)
        )
          throw new AdminBalanceAdjustmentError(
            "ACCOUNT_FLATNESS_UNPROVEN",
            "Adjustments require a flat settled account",
          );
        if (targetAmount.lessThanOrEqualTo(decimalFromString(original).times("0.98")))
          throw new AdminBalanceAdjustmentError(
            "STATIC_FLOOR_BREACH",
            "Adjusted equity must remain above the permanent funded floor",
          );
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
          riskPolicy: "FUNDED_STATIC_ONLY_2026_10",
          fixedFloor: decimalToString(decimalFromString(row.starting_balance).times("0.98")),
          temporaryRestriction: "ADMIN_BALANCE_ADJUSTMENT",
          riskVerification: "VERIFIED_FLAT",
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
        await transaction.query(
          "UPDATE trading_accounts SET status='LOCKED',lock_reason='ADMIN_BALANCE_ADJUSTMENT',updated_at=$2,version=version+1 WHERE id=$1",
          [command.accountId, now],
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
        // O-02: the single append-only admin audit trail, in the same transaction as the balance
        // change (the API cannot write into this transaction; it acknowledges the row instead).
        await transaction.query(
          `INSERT INTO admin_audit_events
             (id,surface,actor_id,actor_role,action,target_type,target_id,before,after,ip,
              user_agent,request_id,recorded_in_transaction)
           VALUES ($1,'ADMIN',$2,'SUPER_ADMIN','FORCE_SET_BALANCE','TRADING_ACCOUNT',$3,$4::jsonb,
                   $5::jsonb,$6::inet,$7,$8,true)`,
          [
            randomUUID(),
            command.adminId,
            command.accountId,
            JSON.stringify({ balance: row.balance }),
            JSON.stringify({
              balance: decimalToString(targetAmount),
              delta: decimalToString(delta),
              adjustmentId,
              breakGlassId: command.breakGlassId,
              governanceRequestId: command.governanceRequestId ?? null,
              reason: command.reason,
              reference: command.reference ?? null,
            }),
            command.auditIp !== undefined && isIP(command.auditIp) !== 0 ? command.auditIp : null,
            command.auditUserAgent?.slice(0, 512) ?? null,
            command.requestId.slice(0, 200),
          ],
        );
        await transaction.query("SELECT public.assert_account_day_write($1)", [command.accountId]);
        await transaction.query(
          "UPDATE trading_accounts SET status='ACTIVE',lock_reason=NULL,updated_at=$2,version=version+1 WHERE id=$1 AND status='LOCKED' AND lock_reason='ADMIN_BALANCE_ADJUSTMENT'",
          [command.accountId, now],
        );
        await transaction.query(
          `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,published_at,attempt_count)
           VALUES($1,'AdminFundedBalanceAdjusted','TradingAccount',$2,$3::jsonb,$4,$4,NULL,0)`,
          [
            randomUUID(),
            command.accountId,
            JSON.stringify({
              ...metadata,
              adjustmentId,
              beforeBalance: row.balance,
              afterBalance: decimalToString(targetAmount),
              riskPolicy: "FUNDED_STATIC_2_PERCENT",
              reopened: true,
            }),
            now,
          ],
        );
        return {
          adjustmentId,
          before: row.balance,
          delta: decimalToString(delta),
          after: decimalToString(targetAmount),
          replay: false,
        };
      });
      // Reload the complete CURRENT durable projection while still inside the
      // account serializer. Replay may follow later trading, so neither the old
      // adjustment balance nor fabricated flat snapshots can replace hot state.
      await this.runtime.rehydrateSerializedAccount(command.accountId);
      return Object.freeze({
        adjustmentId: settled.adjustmentId,
        before: settled.before,
        delta: settled.delta,
        after: settled.after,
        replay: settled.replay,
        riskStatus: settled.replay ? ("REPLAY" as const) : ("VERIFIED_FLAT" as const),
        riskAsOf: settled.replay ? null : new Date().toISOString(),
      });
    });
  }
}

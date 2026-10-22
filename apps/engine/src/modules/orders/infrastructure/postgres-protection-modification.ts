import { createHash, randomUUID } from "node:crypto";
import {
  assertAccountDayWrite,
  assertExposureEntitlement,
  withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import {
  ProtectionModificationError,
  validateProtectionLevels,
  protectionIncreasesRisk,
  type ModifyProtectionCommand,
  type ProtectionModificationResult,
} from "../domain/protection-modification.js";
import { protectionObligationKey } from "../domain/position-protection.js";
import { PROTECTION_TRIGGER_SCOPE } from "./postgres-protection-trigger-persistence.js";
interface PositionRow extends QueryResultRow {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  status: string;
  stop_loss: string | null;
  take_profit: string | null;
  version: string;
}
export class PostgresProtectionModification {
  constructor(private readonly database: DatabaseClient) {}
  modify(
    command: ModifyProtectionCommand,
    mark: (position: PositionRow) => string,
    now = new Date(),
  ): Promise<ProtectionModificationResult> {
    if (
      !/^[A-Za-z0-9._:-]{1,128}$/.test(command.clientCommandId) ||
      (command.stopLoss === undefined && command.takeProfit === undefined)
    )
      throw new ProtectionModificationError(
        "INVALID_PROTECTION",
        "Supply a protection level and a valid command key",
      );
    const key = `${command.accountId}:${command.clientCommandId}`;
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          userId: command.userId,
          positionId: command.positionId,
          stopLoss: command.stopLoss,
          takeProfit: command.takeProfit,
        }),
      )
      .digest("hex");
    return withTransaction(this.database.pool, async (tx) => {
      const accounts = await tx.query<{ status: string; user_id: string } & QueryResultRow>(
        "SELECT status,user_id FROM trading_accounts WHERE id=$1 FOR UPDATE",
        [command.accountId],
      );
      const account = accounts.rows[0];
      if (!account || account.user_id !== command.userId)
        throw new ProtectionModificationError(
          "TRADING_ACCOUNT_NOT_FOUND",
          "Trading account was not found",
        );
      const previous = await tx.query<
        {
          request_fingerprint: string;
          response_snapshot: ProtectionModificationResult;
        } & QueryResultRow
      >(
        "SELECT request_fingerprint,response_snapshot FROM idempotency_records WHERE scope='MODIFY_PROTECTION' AND idempotency_key=$1 FOR UPDATE",
        [key],
      );
      if (previous.rows[0]) {
        if (previous.rows[0].request_fingerprint !== fingerprint)
          throw new ProtectionModificationError(
            "IDEMPOTENCY_KEY_CONFLICT",
            "Command key has already been used",
          );
        return { ...previous.rows[0].response_snapshot, replayed: true };
      }
      if (account.status !== "ACTIVE")
        throw new ProtectionModificationError("ACCOUNT_NOT_ACTIVE", "Account must be active");
      await assertAccountDayWrite(tx, command.accountId);
      // A touched SL/TP is irrevocable: its durable close obligation owns the remaining exposure.
      // Capture holds this account row FOR SHARE, so the check cannot interleave with it.
      const triggered = await tx.query(
        "SELECT 1 FROM idempotency_records WHERE scope=$1 AND idempotency_key=$2 AND status='IN_PROGRESS'",
        [PROTECTION_TRIGGER_SCOPE, protectionObligationKey(command.accountId, command.positionId)],
      );
      if (triggered.rowCount !== 0)
        throw new ProtectionModificationError(
          "POSITION_NOT_OPEN",
          "A triggered protective close is pending for this position",
        );
      const positions = await tx.query<PositionRow>(
        "SELECT id,symbol,side,status,stop_loss,take_profit,version::text FROM positions WHERE id=$1 AND trading_account_id=$2 FOR UPDATE",
        [command.positionId, command.accountId],
      );
      const position = positions.rows[0];
      if (!position)
        throw new ProtectionModificationError("POSITION_NOT_FOUND", "Position was not found");
      if (position.status !== "OPEN")
        throw new ProtectionModificationError("POSITION_NOT_OPEN", "Position must be open");
      validateProtectionLevels(position.symbol, position.side, mark(position), command);
      if (protectionIncreasesRisk(position, command.stopLoss))
        await assertExposureEntitlement(tx, command.accountId, position.symbol, command.userId);
      const stopLoss = command.stopLoss === undefined ? position.stop_loss : command.stopLoss;
      const takeProfit =
        command.takeProfit === undefined ? position.take_profit : command.takeProfit;
      const updated = await tx.query<
        { stop_loss: string | null; take_profit: string | null; version: string } & QueryResultRow
      >(
        "UPDATE positions SET stop_loss=$3,take_profit=$4,version=version+1 WHERE id=$1 AND trading_account_id=$2 RETURNING stop_loss,take_profit,version::text",
        [position.id, command.accountId, stopLoss, takeProfit],
      );
      const row = updated.rows[0]!;
      const result = {
        positionId: position.id,
        stopLoss: row.stop_loss,
        takeProfit: row.take_profit,
        positionVersion: row.version,
        replayed: false,
      };
      const payload = {
        tradingAccountId: command.accountId,
        positionId: position.id,
        oldStopLoss: position.stop_loss,
        newStopLoss: row.stop_loss,
        oldTakeProfit: position.take_profit,
        newTakeProfit: row.take_profit,
        userId: command.userId,
        clientCommandId: command.clientCommandId,
        occurredAt: now.toISOString(),
      };
      await tx.query(
        `INSERT INTO account_events(id,trading_account_id,sequence,event_type,payload,occurred_at,created_at) SELECT $1,$2,COALESCE(MAX(sequence),0)+1,'PositionProtectionModified',$3::jsonb,$4,$4 FROM account_events WHERE trading_account_id=$2`,
        [randomUUID(), command.accountId, JSON.stringify(payload), now],
      );
      await tx.query(
        "INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count) VALUES($1,'PositionProtectionModified','TradingAccount',$2,$3::jsonb,$4,$4,0)",
        [randomUUID(), command.accountId, JSON.stringify(payload), now],
      );
      await tx.query(
        "INSERT INTO idempotency_records(scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,response_snapshot,created_at,updated_at) VALUES('MODIFY_PROTECTION',$1,'TRADER',$2,$3,'COMPLETED',$4::jsonb,$5,$5)",
        [key, command.userId, fingerprint, JSON.stringify(result), now],
      );
      return result;
    });
  }
}

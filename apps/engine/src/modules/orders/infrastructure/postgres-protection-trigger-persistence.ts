import { createHash } from "node:crypto";
import {
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import { protectionObligationKey, protectiveExitReason } from "../domain/index.js";
import type {
  DurableProtectedPosition,
  ProtectionObligation,
  ProtectionObligationResolution,
  ProtectionObligationResolveResult,
  ProtectionTriggerCaptureRequest,
  ProtectionTriggerCaptureResult,
  ProtectionTriggerEvidence,
  ProtectionTriggerPersistencePort,
} from "../application/ports.js";

/** One unresolved protective close per position, held in the generic idempotency store.
 * IN_PROGRESS is the pending obligation; COMPLETED is written only after PostgreSQL proves
 * the position is flat. Rows never expire. */
export const PROTECTION_TRIGGER_SCOPE = "ENGINE_PROTECTION_TRIGGER";

interface ObligationRow extends QueryResultRow {
  readonly idempotency_key: string;
  readonly status: string;
  readonly response_snapshot: ProtectionTriggerEvidence | null;
}

interface PositionRow extends QueryResultRow {
  readonly trading_account_id: string;
  readonly symbol: string;
  readonly side: "BUY" | "SELL";
  readonly status: string;
  readonly open_volume: string;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly version: string;
}

function obligation(row: ObligationRow): ProtectionObligation {
  const evidence = row.response_snapshot;
  if (evidence === null || typeof evidence !== "object" || typeof evidence.positionId !== "string")
    throw new Error("Protection trigger evidence is missing");
  return Object.freeze({ key: row.idempotency_key, evidence: Object.freeze({ ...evidence }) });
}

async function existing(
  transaction: DatabaseTransaction,
  key: string,
): Promise<ObligationRow | undefined> {
  const selected = await transaction.query<ObligationRow>(
    `SELECT idempotency_key,status,response_snapshot FROM idempotency_records
      WHERE scope=$1 AND idempotency_key=$2`,
    [PROTECTION_TRIGGER_SCOPE, key],
  );
  return selected.rows[0];
}

function existingResult(row: ObligationRow): ProtectionTriggerCaptureResult {
  return row.status === "IN_PROGRESS"
    ? { outcome: "PENDING", obligation: obligation(row) }
    : { outcome: "RESOLVED" };
}

export class PostgresProtectionTriggerPersistence implements ProtectionTriggerPersistencePort {
  constructor(private readonly database: DatabaseClient) {}

  capture(request: ProtectionTriggerCaptureRequest): Promise<ProtectionTriggerCaptureResult> {
    const key = protectionObligationKey(request.accountId, request.positionId);
    return withTransaction(this.database.pool, async (transaction) => {
      // Account first, then position: the same parent-first order as close and modification.
      const account = await transaction.query<{ status: string } & QueryResultRow>(
        "SELECT status FROM trading_accounts WHERE id=$1 FOR SHARE",
        [request.accountId],
      );
      if (account.rows[0] === undefined)
        return { outcome: "NOT_TRIGGERED", reason: "ACCOUNT_NOT_FOUND" };
      const previous = await existing(transaction, key);
      if (previous !== undefined) return existingResult(previous);
      // Terminal liquidation owns BREACH_PROCESSING exposure; locked accounts keep the
      // existing no-protection behavior.
      if (account.rows[0].status !== "ACTIVE")
        return { outcome: "NOT_TRIGGERED", reason: "ACCOUNT_NOT_ACTIVE" };
      const selected = await transaction.query<PositionRow>(
        `SELECT trading_account_id,symbol,side,status,open_volume::text AS open_volume,
                stop_loss::text AS stop_loss,take_profit::text AS take_profit,version::text AS version
           FROM positions WHERE id=$1 FOR SHARE`,
        [request.positionId],
      );
      const position = selected.rows[0];
      if (
        position === undefined ||
        position.trading_account_id !== request.accountId ||
        position.symbol !== request.symbol ||
        position.status !== "OPEN" ||
        !decimalFromString(position.open_volume).greaterThan(0)
      ) {
        return { outcome: "NOT_TRIGGERED", reason: "POSITION_NOT_OPEN" };
      }
      // Durable levels decide; a stale hot level can neither create nor change the trigger.
      const reason = protectiveExitReason(
        { side: position.side, stopLoss: position.stop_loss, takeProfit: position.take_profit },
        request.quote,
      );
      if (reason === null) return { outcome: "NOT_TRIGGERED", reason: "PROTECTION_NOT_TOUCHED" };
      const evidence: ProtectionTriggerEvidence = {
        accountId: request.accountId,
        positionId: request.positionId,
        symbol: position.symbol,
        side: position.side,
        reason,
        triggeringPositionVersion: position.version,
        protectionLevel: (reason === "STOP_LOSS" ? position.stop_loss : position.take_profit)!,
        openVolumeAtTrigger: position.open_volume,
        quote: request.quote,
        observedAt: request.observedAt.toISOString(),
      };
      const fingerprint = createHash("sha256")
        .update(JSON.stringify({ scope: PROTECTION_TRIGGER_SCOPE, key }))
        .digest("hex");
      const inserted = await transaction.query(
        `INSERT INTO idempotency_records
           (scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,
            response_snapshot,created_at,updated_at,expires_at)
         VALUES ($1,$2,'SYSTEM',$3,$4,'IN_PROGRESS',$5::jsonb,$6,$6,NULL)
         ON CONFLICT (scope,idempotency_key) DO NOTHING`,
        [
          PROTECTION_TRIGGER_SCOPE,
          key,
          request.accountId,
          fingerprint,
          JSON.stringify(evidence),
          request.observedAt,
        ],
      );
      if (inserted.rowCount === 1)
        return { outcome: "CAPTURED", obligation: Object.freeze({ key, evidence }) };
      const concurrent = await existing(transaction, key);
      if (concurrent === undefined) throw new Error("Protection trigger capture is ambiguous");
      return existingResult(concurrent);
    });
  }

  async listUnresolved(): Promise<readonly ProtectionObligation[]> {
    const selected = await this.database.query<ObligationRow>(
      `SELECT idempotency_key,status,response_snapshot FROM idempotency_records
        WHERE scope=$1 AND status='IN_PROGRESS' ORDER BY created_at,idempotency_key`,
      [PROTECTION_TRIGGER_SCOPE],
    );
    return Object.freeze(selected.rows.map(obligation));
  }

  async inspect(accountId: string, positionId: string): Promise<DurableProtectedPosition> {
    const selected = await this.database.query<
      {
        account_status: string | null;
        position_status: string | null;
        open_volume: string | null;
        version: string | null;
      } & QueryResultRow
    >(
      `SELECT t.status AS account_status,p.status AS position_status,
              p.open_volume::text AS open_volume,p.version::text AS version
         FROM (SELECT $1::uuid AS id) requested
         LEFT JOIN trading_accounts t ON t.id=requested.id
         LEFT JOIN positions p ON p.id=$2::uuid AND p.trading_account_id=requested.id`,
      [accountId, positionId],
    );
    const row = selected.rows[0];
    return Object.freeze({
      accountStatus: row?.account_status ?? null,
      positionStatus: row?.position_status ?? null,
      openVolume: row?.open_volume ?? null,
      version: row?.version ?? null,
    });
  }

  async resolve(
    key: string,
    positionId: string,
    resolution: ProtectionObligationResolution,
  ): Promise<ProtectionObligationResolveResult> {
    const settled = resolution.kind === "SETTLED";
    const record = {
      kind: resolution.kind,
      resolvedAt: resolution.resolvedAt.toISOString(),
      ...(settled
        ? {
            executionId: resolution.executionId,
            closeCommandId: resolution.closeCommandId,
            closedVolume: resolution.closedVolume,
            positionVersion: resolution.positionVersion,
          }
        : {}),
    };
    return withTransaction(this.database.pool, async (transaction) => {
      // The flat proof and the completion are one statement: no account-status inference.
      const updated = await transaction.query(
        `UPDATE idempotency_records
            SET status='COMPLETED',result_reference_type=$4,result_reference_id=$5,
                response_snapshot=response_snapshot || jsonb_build_object('resolution',$6::jsonb),
                updated_at=$7
          WHERE scope=$1 AND idempotency_key=$2 AND status='IN_PROGRESS'
            AND EXISTS (SELECT 1 FROM positions
                         WHERE id=$3::uuid AND (status='CLOSED' OR open_volume=0))`,
        [
          PROTECTION_TRIGGER_SCOPE,
          key,
          positionId,
          settled ? "TRADE_EXECUTION" : null,
          settled ? resolution.executionId : null,
          JSON.stringify(record),
          resolution.resolvedAt,
        ],
      );
      if (updated.rowCount === 1) return "RESOLVED";
      const current = await existing(transaction, key);
      return current === undefined || current.status !== "IN_PROGRESS"
        ? "ALREADY_RESOLVED"
        : "NOT_FLAT";
    });
  }
}

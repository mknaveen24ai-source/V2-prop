import { randomUUID } from "node:crypto";
import {
  assertAccountDayWrite,
  instrumentSessionStatus,
  lockAccountLifecycle,
  readDatabaseRiskNow,
  readInstrumentSchedule,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import type {
  AccountLifecycleRecoveryPersistence,
  CancelledOrder,
  ClaimOutcome,
  ClosurePlan,
  IntentLease,
  IntentScanRow,
  PlannedClosure,
  ReconcileOutcome,
  ReleaseState,
  SettledCloseEvidence,
} from "../application/account-lifecycle-recovery-service.js";

/**
 * PV-ROLLING-MODEL-002 Phase 4 (P4D section 4): the durable side of the lifecycle liquidation
 * duty. Every statement reads time from `public.prop_venturas_risk_now()`. This file writes only
 * `account_liquidation_intents`, `account_liquidation_attempts`, the cancel-only order update and
 * the reconciliation outbox row; positions, balances and lifecycle state are written by other
 * owners and are only read here.
 *
 * Lock order (always this subset): trading account, lifecycle (via `lockAccountLifecycle`),
 * intent, attempts, orders, positions read.
 */

const CLOCK = "public.prop_venturas_risk_now()";
const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const ENGINE_OWNED_STATUSES: ReadonlySet<string> = new Set(["ACTIVE", "LOCKED"]);
// Mirrors ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE and ACCOUNT_LIFECYCLE_SCHEMA_VERSION of
// @propfirm/contracts, which the Engine package does not depend on.
const OUTBOX_AGGREGATE_TYPE = "AccountLifecycle";
const OUTBOX_SCHEMA_VERSION = 1;

/** Durable evidence contradicts an invariant of the duty; retrying cannot succeed. */
export class AccountLifecycleRecoveryInvariantError extends Error {
  readonly invariant = true;
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AccountLifecycleRecoveryInvariantError";
  }
}

/** Rolls back writes made before the lease turned out lost; never escapes this file. */
class LeaseLostRollback extends Error {}

/** D2: one close identity per (intent, position, position version). */
export function lifecycleCloseCommandId(
  intentId: string,
  positionId: string,
  positionVersion: bigint | string,
): string {
  return `lifecycle-liquidation:${intentId}:${positionId}:${positionVersion.toString()}`;
}

interface IntentRow extends QueryResultRow {
  readonly id: string;
  readonly lifecycle_id: string;
  readonly trading_account_id: string;
  readonly cause: IntentLease["cause"];
  readonly state: string;
  readonly due: boolean;
  readonly lease_live: boolean | null;
  readonly attempts: number;
  readonly version: string;
}

interface LockedPrefix {
  readonly status: string;
  readonly lifecycleVersion: bigint | null;
}

export class PostgresAccountLifecycleRecoveryPersistence implements AccountLifecycleRecoveryPersistence {
  constructor(private readonly database: DatabaseClient) {}

  /** 4.1: the only statement issued on an empty table. Unlocked. */
  async scan(limit: number): Promise<readonly IntentScanRow[]> {
    const result = await this.database.query<
      {
        id: string;
        trading_account_id: string;
        cause: IntentScanRow["cause"];
        state: IntentScanRow["state"];
        required_at: Date;
        due: boolean;
        lease_live: boolean;
      } & QueryResultRow
    >(
      `SELECT i.id, i.trading_account_id, i.cause, i.state, i.required_at,
              (i.available_at <= ${CLOCK}) AS due,
              (i.lease_until IS NOT NULL AND i.lease_until > ${CLOCK}) AS lease_live
         FROM account_liquidation_intents i
        WHERE i.state <> 'RECONCILED'
        ORDER BY i.available_at, i.id
        LIMIT $1`,
      [limit],
    );
    return result.rows.map((row) => ({
      id: row.id,
      tradingAccountId: row.trading_account_id,
      cause: row.cause,
      state: row.state,
      requiredAt: row.required_at,
      due: row.due,
      leaseLive: row.lease_live,
    }));
  }

  /** 4.2. */
  claim(intentId: string, ownerId: string, leaseSeconds: number): Promise<ClaimOutcome> {
    assertPositiveInteger(leaseSeconds, "leaseSeconds");
    if (ownerId.length < 1 || ownerId.length > 200) throw new RangeError("Invalid lease owner");
    return withTransaction(this.database.pool, async (tx): Promise<ClaimOutcome> => {
      const discovered = await tx.query<{ trading_account_id: string } & QueryResultRow>(
        "SELECT trading_account_id FROM account_liquidation_intents WHERE id = $1",
        [intentId],
      );
      const accountId = discovered.rows[0]?.trading_account_id;
      if (accountId === undefined) return { kind: "SKIPPED", reason: "GONE" };
      const account = await tx.query<{ status: string } & QueryResultRow>(
        "SELECT status FROM trading_accounts WHERE id = $1 FOR UPDATE",
        [accountId],
      );
      const accountStatus = account.rows[0]?.status;
      if (accountStatus === undefined) return { kind: "SKIPPED", reason: "GONE" };
      const lifecycle = await lockAccountLifecycle(tx, accountId);
      if (lifecycle === null) return { kind: "SKIPPED", reason: "GONE" };

      const rows = await tx.query<IntentRow>(
        `SELECT id, lifecycle_id, trading_account_id, cause, state,
                (available_at <= ${CLOCK}) AS due,
                (lease_until IS NOT NULL AND lease_until > ${CLOCK}) AS lease_live,
                attempts, version::text AS version
           FROM account_liquidation_intents WHERE id = $1 FOR UPDATE`,
        [intentId],
      );
      const intent = rows.rows[0];
      if (intent === undefined) return { kind: "SKIPPED", reason: "GONE" };
      if (intent.state === "RECONCILED") return { kind: "SKIPPED", reason: "RECONCILED" };
      if (!intent.due) return { kind: "SKIPPED", reason: "NOT_DUE" };
      if (intent.lease_live === true) return { kind: "SKIPPED", reason: "LEASE_HELD" };

      const older = await tx.query(
        `SELECT 1 FROM account_liquidation_intents o
          WHERE o.trading_account_id = $2 AND o.id <> $1 AND o.state <> 'RECONCILED'
            AND (o.required_at, o.id) < (SELECT required_at, id FROM account_liquidation_intents WHERE id = $1)
          LIMIT 1`,
        [intentId, accountId],
      );
      if (older.rowCount) return { kind: "SKIPPED", reason: "NOT_LEAD" };

      const arbitration = await tx.query<{ deferred: boolean } & QueryResultRow>(
        `SELECT (a.status = 'BREACH_PROCESSING'
                 OR EXISTS (SELECT 1 FROM risk_breaches b WHERE b.trading_account_id = a.id AND b.status IN ('CLAIMED','PROCESSING'))
                 OR EXISTS (SELECT 1 FROM account_risk_holds h WHERE h.trading_account_id = a.id AND h.status = 'PENDING_RECONCILIATION')) AS deferred
           FROM trading_accounts a WHERE a.id = $1`,
        [accountId],
      );
      if (arbitration.rows[0]?.deferred !== false) {
        return { kind: "SKIPPED", reason: "DEFERRED_BREACH" };
      }

      const target =
        intent.state === "WAITING_EXECUTABLE_MARKET"
          ? "CLOSING"
          : intent.state === "CANCELLING" || intent.state === "CLOSING"
            ? intent.state
            : "CANCELLING";
      const token = randomUUID();
      const claimed = await tx.query(
        `UPDATE account_liquidation_intents
            SET state = $3, lease_owner = $4, lease_token = $5::uuid,
                lease_until = ${CLOCK} + make_interval(secs => $6::int),
                attempts = attempts + 1, version = version + 1
          WHERE id = $1 AND version = $2::bigint
          RETURNING version::text`,
        [intentId, intent.version, target, ownerId, token, leaseSeconds],
      );
      if (!claimed.rowCount) return { kind: "SKIPPED", reason: "LEASE_HELD" };
      return {
        kind: "CLAIMED",
        lease: {
          intentId,
          lifecycleId: intent.lifecycle_id,
          tradingAccountId: accountId,
          cause: intent.cause,
          state: target,
          leaseToken: token,
          ownerId,
          accountStatus,
          attempts: intent.attempts + 1,
        },
      };
    });
  }

  async renew(lease: IntentLease, leaseSeconds: number): Promise<boolean> {
    assertPositiveInteger(leaseSeconds, "leaseSeconds");
    return withTransaction(this.database.pool, async (tx) => {
      await this.#lockPrefix(tx, lease.tradingAccountId);
      const renewed = await tx.query(
        `UPDATE account_liquidation_intents
            SET lease_until = GREATEST(lease_until, ${CLOCK} + make_interval(secs => $3::int)),
                version = version + 1
          WHERE id = $1 AND lease_token = $2::uuid AND state IN ('CANCELLING', 'CLOSING')
            AND lease_until > ${CLOCK}`,
        [lease.intentId, lease.leaseToken, leaseSeconds],
      );
      return renewed.rowCount === 1;
    });
  }

  /** 4.3: T05 cancellation, atomic with the move to CLOSING. */
  async cancelAndAdvance(
    lease: IntentLease,
    leaseSeconds: number,
  ): Promise<readonly CancelledOrder[] | "LEASE_LOST"> {
    assertPositiveInteger(leaseSeconds, "leaseSeconds");
    try {
      return await this.#cancelAndAdvance(lease, leaseSeconds);
    } catch (error: unknown) {
      if (error instanceof LeaseLostRollback) return "LEASE_LOST";
      throw error;
    }
  }

  async #cancelAndAdvance(
    lease: IntentLease,
    leaseSeconds: number,
  ): Promise<readonly CancelledOrder[] | "LEASE_LOST"> {
    return withTransaction(this.database.pool, async (tx) => {
      await this.#lockPrefix(tx, lease.tradingAccountId);
      if (!(await this.#fenceIntent(tx, lease, "CANCELLING"))) return "LEASE_LOST" as const;
      await assertAccountDayWrite(tx, lease.tradingAccountId);
      const cancelled = await tx.query<
        { id: string; previous_status: CancelledOrder["previousStatus"] } & QueryResultRow
      >(
        `WITH candidates AS (
           SELECT id, status FROM orders
            WHERE trading_account_id = $1 AND status IN ('PENDING','ACCEPTED','TRIGGERED')
            ORDER BY id FOR UPDATE
         ), updated AS (
           UPDATE orders o SET status = 'CANCELLED', cancelled_at = ${CLOCK}, version = o.version + 1
             FROM candidates c WHERE o.id = c.id
           RETURNING o.id, c.status AS previous_status
         ) SELECT id, previous_status FROM updated ORDER BY id`,
        [lease.tradingAccountId],
      );
      const advanced = await tx.query(
        `UPDATE account_liquidation_intents
            SET state = 'CLOSING', lease_until = ${CLOCK} + make_interval(secs => $3::int),
                version = version + 1
          WHERE id = $1 AND lease_token = $2::uuid AND state = 'CANCELLING'
            AND lease_until > ${CLOCK}`,
        [lease.intentId, lease.leaseToken, leaseSeconds],
      );
      // The cancellations must not commit while the intent stays CANCELLING.
      if (advanced.rowCount !== 1) throw new LeaseLostRollback();
      return cancelled.rows.map((row) => ({ id: row.id, previousStatus: row.previous_status }));
    });
  }

  /** 4.4: attempts in, stale attempts out. */
  async planClosures(lease: IntentLease): Promise<ClosurePlan | "LEASE_LOST"> {
    return withTransaction(this.database.pool, async (tx): Promise<ClosurePlan | "LEASE_LOST"> => {
      const prefix = await this.#lockPrefix(tx, lease.tradingAccountId);
      if (!(await this.#fenceIntent(tx, lease, "CLOSING"))) return "LEASE_LOST";

      const open = await tx.query<
        {
          id: string;
          position_id: string;
          position_version: string;
          requested_volume: string;
          close_command_id: string;
          position_status: string;
          current_version: string;
          execution_id: string | null;
        } & QueryResultRow
      >(
        `SELECT a.id, a.position_id, a.position_version::text AS position_version,
                a.requested_volume::text AS requested_volume, a.close_command_id,
                p.status AS position_status, p.version::text AS current_version,
                r.result_reference_id AS execution_id
           FROM account_liquidation_attempts a
           JOIN positions p ON p.id = a.position_id
           LEFT JOIN idempotency_records r
                  ON r.scope = 'TRADING_POSITION_CLOSE'
                 AND r.idempotency_key = ($2::text || ':' || a.close_command_id)
                 AND r.status = 'COMPLETED'
          WHERE a.intent_id = $1 AND a.outcome = 'PENDING'
          ORDER BY a.position_id
          FOR UPDATE OF a`,
        [lease.intentId, lease.tradingAccountId],
      );
      let linkedFromReplay = 0;
      let supersededFailed = 0;
      const kept = new Map<
        string,
        { id: string; version: string; volume: string; command: string }
      >();
      for (const attempt of open.rows) {
        if (attempt.execution_id !== null) {
          const linked = await this.#resolveFromExecution(tx, attempt.id, attempt.execution_id, {
            executionId: attempt.execution_id,
            replayed: true,
          });
          if (!linked) {
            throw new AccountLifecycleRecoveryInvariantError(
              "ATTEMPT_EXECUTION_MISMATCH",
              "A committed close does not match its liquidation attempt",
            );
          }
          linkedFromReplay += 1;
        } else if (
          attempt.position_status === "CLOSED" ||
          attempt.current_version !== attempt.position_version
        ) {
          await this.#failAttempt(tx, attempt.id, {
            currentVersion: attempt.current_version,
            positionStatus: attempt.position_status,
          });
          supersededFailed += 1;
        } else {
          kept.set(attempt.position_id, {
            id: attempt.id,
            version: attempt.position_version,
            volume: attempt.requested_volume,
            command: attempt.close_command_id,
          });
        }
      }

      const exposure = await tx.query<
        {
          id: string;
          symbol: string;
          version: string;
          open_volume: string;
          status: string;
        } & QueryResultRow
      >(
        `SELECT p.id, p.symbol, p.version::text AS version, p.open_volume::text AS open_volume, p.status
           FROM positions p
          WHERE p.trading_account_id = $1 AND (p.status IN ('OPEN','CLOSING') OR p.open_volume <> 0)
          ORDER BY p.id`,
        [lease.tradingAccountId],
      );
      if (exposure.rows.some((row) => row.status === "CLOSING")) {
        return { kind: "BUSY", reason: "POSITION_CLOSING" };
      }
      if (exposure.rows.length > 0 && !ENGINE_OWNED_STATUSES.has(prefix.status)) {
        return { kind: "BUSY", reason: "ACCOUNT_STATUS_UNSUPPORTED" };
      }
      if (exposure.rows.length === 0) return { kind: "FLAT", supersededFailed };

      const closures: PlannedClosure[] = [];
      for (const position of exposure.rows) {
        if (position.status !== "OPEN") {
          throw new AccountLifecycleRecoveryInvariantError(
            "POSITION_STATE_UNSUPPORTED",
            "A position with volume is not open",
          );
        }
        const existing = kept.get(position.id);
        if (existing !== undefined) {
          closures.push({
            attemptId: existing.id,
            positionId: position.id,
            positionVersion: BigInt(existing.version),
            symbol: position.symbol,
            requestedVolume: existing.volume,
            closeCommandId: existing.command,
          });
          continue;
        }
        const commandId = lifecycleCloseCommandId(lease.intentId, position.id, position.version);
        await tx.query(
          `INSERT INTO account_liquidation_attempts
             (id, intent_id, position_id, position_version, requested_volume, close_command_id)
           VALUES ($1, $2, $3, $4::bigint, $5::numeric, $6) ON CONFLICT DO NOTHING`,
          [
            randomUUID(),
            lease.intentId,
            position.id,
            position.version,
            position.open_volume,
            commandId,
          ],
        );
        const stored = await tx.query<
          {
            id: string;
            outcome: string;
            close_command_id: string;
            requested_volume: string;
          } & QueryResultRow
        >(
          `SELECT id, outcome, close_command_id, requested_volume::text AS requested_volume
             FROM account_liquidation_attempts
            WHERE intent_id = $1 AND position_id = $2 AND position_version = $3::bigint`,
          [lease.intentId, position.id, position.version],
        );
        const attempt = stored.rows[0];
        if (attempt === undefined || attempt.outcome !== "PENDING") {
          throw new AccountLifecycleRecoveryInvariantError(
            "INVARIANT_ATTEMPT_RESOLVED_AT_OPEN_VERSION",
            "A resolved liquidation attempt exists at a still-open position version",
          );
        }
        closures.push({
          attemptId: attempt.id,
          positionId: position.id,
          positionVersion: BigInt(position.version),
          symbol: position.symbol,
          requestedVolume: attempt.requested_volume,
          closeCommandId: attempt.close_command_id,
        });
      }
      return { kind: "WORK", closures, linkedFromReplay, supersededFailed };
    });
  }

  /** Unlocked executable-session pre-check; the close transaction repeats it under lock. */
  async readSession(symbol: string): Promise<{ executable: boolean; code: string }> {
    const now = await this.database.query<{ at: Date } & QueryResultRow>(
      `SELECT ${CLOCK} AS at`,
      [],
    );
    const schedule = await readInstrumentSchedule(this.database, symbol, false);
    const status = instrumentSessionStatus(schedule, now.rows[0]!.at);
    return { executable: status.executable, code: status.code };
  }

  /** 4.5. */
  async linkAttempt(
    lease: IntentLease,
    attemptId: string,
    settled: SettledCloseEvidence,
  ): Promise<"LINKED" | "ALREADY_RESOLVED" | "LEASE_LOST"> {
    return withTransaction(this.database.pool, async (tx) => {
      await this.#lockPrefix(tx, lease.tradingAccountId);
      if (!(await this.#fenceIntent(tx, lease, "NOT_RECONCILED"))) return "LEASE_LOST" as const;
      const owned = await tx.query<{ outcome: string } & QueryResultRow>(
        "SELECT outcome FROM account_liquidation_attempts WHERE id = $1 AND intent_id = $2 FOR UPDATE",
        [attemptId, lease.intentId],
      );
      const attempt = owned.rows[0];
      if (attempt === undefined) return "LEASE_LOST" as const;
      if (attempt.outcome !== "PENDING") return "ALREADY_RESOLVED" as const;
      const linked = await this.#resolveFromExecution(tx, attemptId, settled.executionId, {
        executionId: settled.executionId,
        replayed: settled.replayed,
        remainingVolume: settled.remainingVolume,
        positionVersion: settled.positionVersion.toString(),
        balance: settled.balance,
        netRealizedPnl: settled.netRealizedPnl,
      });
      if (!linked) {
        throw new AccountLifecycleRecoveryInvariantError(
          "ATTEMPT_EXECUTION_MISMATCH",
          "The committed close does not match its liquidation attempt",
        );
      }
      return "LINKED" as const;
    });
  }

  async release(
    lease: IntentLease,
    next: ReleaseState,
    errorCode: string,
    retryAfterSeconds: number,
  ): Promise<boolean> {
    if (!ERROR_CODE.test(errorCode)) throw new RangeError("Invalid lifecycle recovery error code");
    if (!Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds < 0) {
      throw new RangeError("retryAfterSeconds must be a non-negative integer");
    }
    return withTransaction(this.database.pool, async (tx) => {
      await this.#lockPrefix(tx, lease.tradingAccountId);
      const released = await tx.query(
        `UPDATE account_liquidation_intents
            SET state = $3, lease_owner = NULL, lease_token = NULL, lease_until = NULL,
                available_at = ${CLOCK} + make_interval(secs => $5::int),
                last_error_code = $4, version = version + 1
          WHERE id = $1 AND lease_token = $2::uuid AND state IN ('CANCELLING', 'CLOSING')
            AND lease_until > ${CLOCK}`,
        [lease.intentId, lease.leaseToken, next, errorCode, retryAfterSeconds],
      );
      return released.rowCount === 1;
    });
  }

  /** 4.6: the only writer of RECONCILED. */
  async reconcile(lease: IntentLease): Promise<ReconcileOutcome | "LEASE_LOST"> {
    return withTransaction(
      this.database.pool,
      async (tx): Promise<ReconcileOutcome | "LEASE_LOST"> => {
        const prefix = await this.#lockPrefix(tx, lease.tradingAccountId);
        if (!(await this.#fenceIntent(tx, lease, "CLOSING"))) return "LEASE_LOST";
        const pending = await tx.query(
          "SELECT 1 FROM account_liquidation_attempts WHERE intent_id = $1 AND outcome = 'PENDING' LIMIT 1",
          [lease.intentId],
        );
        if (pending.rowCount) return { kind: "NOT_RECONCILABLE", reason: "PENDING_ATTEMPTS" };
        const exposure = await tx.query(
          `SELECT 1 FROM positions WHERE trading_account_id = $1 AND (status IN ('OPEN','CLOSING') OR open_volume <> 0)
           UNION ALL
           SELECT 1 FROM orders WHERE trading_account_id = $1 AND status IN ('PENDING','ACCEPTED','TRIGGERED')
           LIMIT 1`,
          [lease.tradingAccountId],
        );
        if (exposure.rowCount) return { kind: "NOT_RECONCILABLE", reason: "EXPOSURE_REMAINS" };

        const built = await tx.query<{ proof: string; generation_key: string } & QueryResultRow>(
          `SELECT jsonb_build_object(
             'kind','ACCOUNT_LIQUIDATION_RECONCILIATION_PROOF','schemaVersion',1,
             'intentId',i.id,'lifecycleId',i.lifecycle_id,'tradingAccountId',i.trading_account_id,
             'cause',i.cause,'generationKey',i.source_generation_key,
             'attempts',COALESCE((SELECT jsonb_agg(jsonb_build_object('attemptId',a.id,'positionId',a.position_id,
                'positionVersion',a.position_version::text,'requestedVolume',a.requested_volume::text,
                'executedVolume',a.executed_volume::text,'outcome',a.outcome,'tradeExecutionId',a.trade_execution_id,
                'errorCode',a.error_code,'closeCommandId',a.close_command_id) ORDER BY a.position_id, a.position_version)
                FROM account_liquidation_attempts a WHERE a.intent_id = i.id),'[]'::jsonb),
             'ordersCancelledSinceDuty',COALESCE((SELECT jsonb_agg(o.id ORDER BY o.id) FROM orders o
                WHERE o.trading_account_id = i.trading_account_id AND o.status = 'CANCELLED' AND o.cancelled_at >= i.created_at),'[]'::jsonb),
             'openPositions',0,'workingOrders',0,
             'account',(SELECT jsonb_build_object('status',t.status,'balance',t.balance::text,'equitySnapshot',t.equity_snapshot::text,
                'floatingPnlSnapshot',t.floating_pnl_snapshot::text,'usedMarginSnapshot',t.used_margin_snapshot::text,
                'snapshotsAgree',(t.equity_snapshot = t.balance AND t.floating_pnl_snapshot = 0 AND t.used_margin_snapshot = 0))
                FROM trading_accounts t WHERE t.id = i.trading_account_id))::text AS proof,
             i.source_generation_key AS generation_key
             FROM account_liquidation_intents i WHERE i.id = $1`,
          [lease.intentId],
        );
        const proof = built.rows[0];
        if (proof === undefined) return "LEASE_LOST";
        const done = await tx.query<{ completion_proof_sha256: string } & QueryResultRow>(
          `UPDATE account_liquidation_intents
              SET state = 'RECONCILED', completion_proof = $2::jsonb,
                  completion_proof_sha256 = encode(sha256(convert_to(($2::jsonb)::text, 'UTF8')), 'hex'),
                  reconciled_at = ${CLOCK}, last_error_code = NULL,
                  lease_owner = NULL, lease_token = NULL, lease_until = NULL, version = version + 1
            WHERE id = $1 AND lease_token = $3::uuid AND state = 'CLOSING' AND lease_until > ${CLOCK}
            RETURNING completion_proof_sha256`,
          [lease.intentId, proof.proof, lease.leaseToken],
        );
        const sha = done.rows[0]?.completion_proof_sha256;
        if (sha === undefined) return "LEASE_LOST";

        const now = await readDatabaseRiskNow(tx);
        const payload = {
          eventType: "AccountLiquidationReconciled",
          schemaVersion: OUTBOX_SCHEMA_VERSION,
          operationId: lease.intentId,
          aggregateId: lease.lifecycleId,
          aggregateVersion: (prefix.lifecycleVersion ?? 0n).toString(),
          correlationId: `liquidation:${lease.intentId}`,
          occurredAt: now.text,
          intentId: lease.intentId,
          tradingAccountId: lease.tradingAccountId,
          cause: lease.cause,
          generationKey: proof.generation_key,
          proofSha256: sha,
        };
        await tx.query(
          `INSERT INTO outbox_messages
             (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at, attempt_count)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz, $6::timestamptz, 0)`,
          [
            randomUUID(),
            "AccountLiquidationReconciled",
            OUTBOX_AGGREGATE_TYPE,
            lease.lifecycleId,
            JSON.stringify(payload),
            now.text,
          ],
        );
        return { kind: "RECONCILED", proofSha256: sha };
      },
    );
  }

  /** Account lock, then the lifecycle lock (which re-takes the account lock idempotently). */
  async #lockPrefix(tx: DatabaseTransaction, accountId: string): Promise<LockedPrefix> {
    const account = await tx.query<{ status: string } & QueryResultRow>(
      "SELECT status FROM trading_accounts WHERE id = $1 FOR UPDATE",
      [accountId],
    );
    const lifecycle = await lockAccountLifecycle(tx, accountId);
    return {
      status: account.rows[0]?.status ?? "UNKNOWN",
      lifecycleVersion: lifecycle?.version ?? null,
    };
  }

  /**
   * Locks the intent row and checks the lease. `NOT_RECONCILED` is the relaxed bookkeeping fence
   * of 4.5: a late link by a former owner is harmless because guard G10 verifies the execution.
   */
  async #fenceIntent(
    tx: DatabaseTransaction,
    lease: IntentLease,
    expected: "CANCELLING" | "CLOSING" | "NOT_RECONCILED",
  ): Promise<boolean> {
    const row = (
      await tx.query<
        { state: string; lease_token: string | null; live: boolean | null } & QueryResultRow
      >(
        `SELECT state, lease_token::text AS lease_token,
                (lease_until IS NOT NULL AND lease_until > ${CLOCK}) AS live
           FROM account_liquidation_intents WHERE id = $1 FOR UPDATE`,
        [lease.intentId],
      )
    ).rows[0];
    if (row === undefined) return false;
    if (expected === "NOT_RECONCILED") return row.state !== "RECONCILED";
    return row.state === expected && row.lease_token === lease.leaseToken && row.live === true;
  }

  /** SETTLED or PARTIALLY_SETTLED from a committed execution; guard G10 re-verifies it. */
  async #resolveFromExecution(
    tx: DatabaseTransaction,
    attemptId: string,
    executionId: string,
    evidence: Record<string, unknown>,
  ): Promise<boolean> {
    const linked = await tx.query(
      `UPDATE account_liquidation_attempts a
          SET outcome = CASE WHEN e.volume = a.requested_volume THEN 'SETTLED' ELSE 'PARTIALLY_SETTLED' END,
              trade_execution_id = e.id, executed_volume = e.volume, evidence = $3::jsonb
         FROM trade_executions e
        WHERE a.id = $1 AND a.outcome = 'PENDING' AND e.id = $2 AND e.provider_reference = a.close_command_id
        RETURNING a.outcome`,
      [attemptId, executionId, JSON.stringify(evidence)],
    );
    return linked.rowCount === 1;
  }

  async #failAttempt(
    tx: DatabaseTransaction,
    attemptId: string,
    evidence: Record<string, unknown>,
  ): Promise<boolean> {
    const failed = await tx.query(
      `UPDATE account_liquidation_attempts
          SET outcome = 'FAILED', error_code = 'POSITION_SUPERSEDED', evidence = $2::jsonb
        WHERE id = $1 AND outcome = 'PENDING'`,
      [attemptId, JSON.stringify(evidence)],
    );
    return failed.rowCount === 1;
  }
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer`);
  }
}

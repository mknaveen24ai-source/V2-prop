import { randomUUID } from "node:crypto";
import {
  assertAccountDayWrite,
  lockCompetitionTradingAccounts,
  assertCompetitionAccountMembership,
  setBalanceMutationSource,
  withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import {
  assertCompetitionRuleSnapshot,
  type CompetitionRuleSnapshot,
} from "@propfirm/shared/competitions";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import type { Clock } from "@propfirm/shared/time";
import type { PostgresOrderPersistence } from "../orders/infrastructure/postgres-order-persistence.js";
import type { PositionCloseService } from "../orders/application/position-close-service.js";
import type { EngineRuntime } from "../runtime/application/engine-runtime.js";
import type { PostgresEngineHydrationRepository } from "../runtime/infrastructure/postgres-engine-hydration.js";
import type { BrokerCalendarPort } from "../risk/application/ports.js";

interface OperationRow extends QueryResultRow {
  readonly id: string;
  readonly competition_id: string;
  readonly operation_type: "START" | "END";
  readonly attempt_count: number;
}

interface CompetitionRow extends QueryResultRow {
  readonly id: string;
  readonly status: string;
  readonly duration_seconds: number;
  readonly current_rule_version: number;
  readonly rule_snapshot: CompetitionRuleSnapshot;
}

interface AccountRow extends QueryResultRow {
  readonly id: string;
  readonly status: string;
}

interface RecoverableBreachRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly competition_id: string;
  readonly entry_id: string;
}

function floor(reference: string, percent: string): string {
  return decimalToString(
    decimalFromString(reference).times(
      decimalFromString("1").minus(decimalFromString(percent).dividedBy(100)),
    ),
  );
}

function errorCode(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code.slice(0, 120);
  }
  if (error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)) {
    return error.message.slice(0, 120);
  }
  return "COMPETITION_OPERATION_FAILED";
}

export interface CompetitionExecutionRunResult {
  readonly operationsAttempted: number;
  readonly operationsSucceeded: number;
  readonly breachesAttempted: number;
  readonly breachesFinalized: number;
}

/**
 * Owns execution-sensitive competition work inside the Engine process. Database jobs remain the
 * durable queue; claims are replayable and use SKIP LOCKED so a future multi-instance dispatcher
 * cannot execute one lifecycle edge twice.
 */
export class CompetitionExecutionWorker {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running: Promise<CompetitionExecutionRunResult> | undefined;

  constructor(
    private readonly database: DatabaseClient,
    private readonly runtime: EngineRuntime,
    private readonly hydration: PostgresEngineHydrationRepository,
    private readonly orders: Pick<PostgresOrderPersistence, "cancelOutstandingForTerminalBreach">,
    private readonly positions: Pick<PositionCloseService, "close">,
    private readonly brokerCalendar: BrokerCalendarPort,
    private readonly clock: Clock,
    private readonly instanceId: string,
    private readonly intervalMilliseconds = 1_000,
  ) {
    if (!Number.isSafeInteger(intervalMilliseconds) || intervalMilliseconds < 250) {
      throw new RangeError("Competition execution interval must be at least 250 milliseconds");
    }
  }

  start(): void {
    if (this.#timer !== undefined) return;
    const run = () => void this.runOnce().catch(() => undefined);
    run();
    this.#timer = setInterval(run, this.intervalMilliseconds);
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  runOnce(): Promise<CompetitionExecutionRunResult> {
    if (this.#running !== undefined) return this.#running;
    const running = this.#runOnce();
    this.#running = running;
    const clear = () => {
      if (this.#running === running) this.#running = undefined;
    };
    void running.then(clear, clear);
    return running;
  }

  async #runOnce(): Promise<CompetitionExecutionRunResult> {
    if (!this.runtime.status().ready) {
      const breaches = this.runtime.terminalRecoveryAvailable
        ? await this.#recoverBreaches()
        : { attempted: 0, finalized: 0 };
      return Object.freeze({
        operationsAttempted: 0,
        operationsSucceeded: 0,
        breachesAttempted: breaches.attempted,
        breachesFinalized: breaches.finalized,
      });
    }
    const breaches = await this.#recoverBreaches();
    const operation = await this.#claimOperation();
    if (operation === undefined) {
      return Object.freeze({
        operationsAttempted: 0,
        operationsSucceeded: 0,
        breachesAttempted: breaches.attempted,
        breachesFinalized: breaches.finalized,
      });
    }
    try {
      if (operation.operation_type === "START")
        await this.#startCompetition(operation.competition_id);
      else await this.#endCompetition(operation.competition_id);
      await this.#completeOperation(operation.id);
      return Object.freeze({
        operationsAttempted: 1,
        operationsSucceeded: 1,
        breachesAttempted: breaches.attempted,
        breachesFinalized: breaches.finalized,
      });
    } catch (error: unknown) {
      await this.#failOperation(operation, error);
      return Object.freeze({
        operationsAttempted: 1,
        operationsSucceeded: 0,
        breachesAttempted: breaches.attempted,
        breachesFinalized: breaches.finalized,
      });
    }
  }

  #claimOperation(): Promise<OperationRow | undefined> {
    const now = this.clock.now();
    const staleLock = new Date(now.getTime() - 30_000);
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<OperationRow>(
        `SELECT id,competition_id,operation_type,attempt_count
           FROM competition_operations
          WHERE operation_type IN ('START','END') AND available_at<=$1
            AND (status IN ('PENDING','RETRYABLE_FAILURE')
                 OR (status='RUNNING' AND locked_at<$2))
          ORDER BY available_at,created_at,id
          FOR UPDATE SKIP LOCKED LIMIT 1`,
        [now, staleLock],
      );
      const row = selected.rows[0];
      if (row === undefined) return undefined;
      await transaction.query(
        `UPDATE competition_operations SET status='RUNNING',locked_by=$2,locked_at=$3,
                attempt_count=attempt_count+1,last_error_code=NULL WHERE id=$1`,
        [row.id, this.instanceId, now],
      );
      return row;
    });
  }

  async #completeOperation(operationId: string): Promise<void> {
    const now = this.clock.now();
    await this.database.query(
      `UPDATE competition_operations SET status='SUCCEEDED',completed_at=$2,locked_by=NULL,
              locked_at=NULL,last_error_code=NULL WHERE id=$1 AND locked_by=$3`,
      [operationId, now, this.instanceId],
    );
  }

  async #failOperation(operation: OperationRow, error: unknown): Promise<void> {
    const now = this.clock.now();
    const attempts = operation.attempt_count + 1;
    const terminal = attempts >= 20;
    await withTransaction(this.database.pool, async (transaction) => {
      await transaction.query(
        `UPDATE competition_operations
            SET status=$2,last_error_code=$3,available_at=$4,locked_by=NULL,locked_at=NULL,
                completed_at=CASE WHEN $2='FINAL_FAILURE' THEN $5::timestamptz ELSE NULL END
          WHERE id=$1 AND locked_by=$6`,
        [
          operation.id,
          terminal ? "FINAL_FAILURE" : "RETRYABLE_FAILURE",
          errorCode(error),
          new Date(now.getTime() + Math.min(60_000, 1_000 * 2 ** Math.min(attempts, 6))),
          now,
          this.instanceId,
        ],
      );
      if (terminal) {
        await transaction.query(
          `INSERT INTO competition_reconciliation_issues
             (id,competition_id,entry_id,deduplication_key,issue_code,severity,evidence,status,detected_at)
           VALUES ($1,$2,NULL,$3,'LIFECYCLE_OPERATION_FINAL_FAILURE','CRITICAL',$4::jsonb,'OPEN',$5)
           ON CONFLICT (deduplication_key) DO UPDATE
             SET evidence=EXCLUDED.evidence,detected_at=EXCLUDED.detected_at,status='OPEN',
                 resolved_at=NULL,resolved_by_admin_id=NULL,resolution=NULL`,
          [
            randomUUID(),
            operation.competition_id,
            `lifecycle-final-failure:${operation.id}`,
            JSON.stringify({
              operationId: operation.id,
              operationType: operation.operation_type,
              errorCode: errorCode(error),
            }),
            now,
          ],
        );
      }
    });
  }

  async #startCompetition(competitionId: string): Promise<void> {
    const now = this.clock.now();
    const brokerTradingDay = this.brokerCalendar.brokerTradingDay(now);
    await withTransaction(this.database.pool, async (transaction) => {
      const lockedAccountIds = await lockCompetitionTradingAccounts(transaction, competitionId);
      const result = await transaction.query<CompetitionRow>(
        `SELECT competition.id,competition.status,competition.duration_seconds,
                competition.current_rule_version,rules.rule_snapshot
           FROM competitions competition
           JOIN competition_rule_versions rules
             ON rules.competition_id=competition.id
            AND rules.version=competition.current_rule_version
          WHERE competition.id=$1 FOR UPDATE OF competition,rules`,
        [competitionId],
      );
      const competition = result.rows[0];
      if (competition === undefined) throw new Error("COMPETITION_NOT_FOUND");
      await assertCompetitionAccountMembership(transaction, competitionId, lockedAccountIds);
      const rules = assertCompetitionRuleSnapshot(competition.rule_snapshot);
      if (competition.status === "ACTIVE") return;
      if (!["REGISTRATION_OPEN", "WAITING_FOR_START"].includes(competition.status)) {
        throw new Error("COMPETITION_START_STATE_CONFLICT");
      }
      const accounts = await transaction.query<
        {
          id: string;
          starting_balance: string;
          balance: string;
          equity_snapshot: string;
          rule_snapshot_version: number;
        } & QueryResultRow
      >(
        `SELECT account.id,account.starting_balance,account.balance,account.equity_snapshot,
                account.rule_snapshot_version
           FROM trading_accounts account
           JOIN competition_entries entry ON entry.trading_account_id=account.id
          WHERE entry.competition_id=$1 AND entry.status='REGISTERED'
            AND account.status='PENDING'
          ORDER BY entry.registration_sequence FOR UPDATE OF account,entry`,
        [competition.id],
      );
      if (accounts.rows.length === 0) throw new Error("COMPETITION_HAS_NO_REAL_PARTICIPANTS");
      for (const account of accounts.rows) {
        const dailyLoss = rules.risk.maxDailyLossPercent ?? "100";
        const maximumLoss = rules.risk.maxDrawdownPercent ?? "100";
        await transaction.query(
          `INSERT INTO daily_risk_states
             (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
              daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
           VALUES ($1,$2,$3,$4,$5,$4,$6,'BROKER_DAY_START_BALANCE',$7,$8)
           ON CONFLICT(trading_account_id,broker_trading_day) DO NOTHING`,
          [
            randomUUID(),
            account.id,
            brokerTradingDay,
            account.balance,
            account.equity_snapshot,
            floor(account.balance, dailyLoss),
            now,
            account.rule_snapshot_version,
          ],
        );
        await transaction.query(
          `INSERT INTO drawdown_states
             (trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,
              rule_percent,updated_at,version)
           VALUES ($1,'STATIC',NULL,$2,$3,$4,$5,0)
           ON CONFLICT(trading_account_id) DO NOTHING`,
          [
            account.id,
            account.starting_balance,
            floor(account.starting_balance, maximumLoss),
            maximumLoss,
            now,
          ],
        );
      }
      const endsAt = new Date(now.getTime() + competition.duration_seconds * 1_000);
      await transaction.query(
        `UPDATE trading_accounts account
            SET status='ACTIVE',activated_at=COALESCE(account.activated_at,$2),updated_at=$2,
                version=account.version+1
           FROM competition_entries entry
          WHERE entry.competition_id=$1 AND entry.trading_account_id=account.id
            AND account.status='PENDING' AND entry.status='REGISTERED'`,
        [competition.id, now],
      );
      await transaction.query(
        `UPDATE competition_entries SET status='ACTIVE',activated_at=COALESCE(activated_at,$2),
                updated_at=$2,version=version+1
          WHERE competition_id=$1 AND status='REGISTERED'`,
        [competition.id, now],
      );
      await transaction.query(
        `UPDATE competitions SET status='ACTIVE',starts_at=$2,ends_at=$3,updated_at=$2,
                version=version+1 WHERE id=$1`,
        [competition.id, now, endsAt],
      );
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'CompetitionStarted','Competition',$2,$3::jsonb,$4,$4,0)`,
        [
          randomUUID(),
          competition.id,
          JSON.stringify({
            competitionId: competition.id,
            startsAt: now.toISOString(),
            endsAt: endsAt.toISOString(),
          }),
          now,
        ],
      );
    });
    const hotState = this.runtime.hotState;
    if (hotState === null) throw new Error("ENGINE_NOT_READY");
    const snapshot = await this.hydration.load();
    for (const account of snapshot.accounts) {
      if (account.purpose === "COMPETITION" && hotState.getAccount(account.id) === undefined) {
        hotState.addAccount(account);
      }
    }
    this.runtime.synchronizeMarketDataRequirements();
  }

  async #endCompetition(competitionId: string): Promise<void> {
    const now = this.clock.now();
    const accounts = await withTransaction(this.database.pool, async (transaction) => {
      const lockedAccountIds = await lockCompetitionTradingAccounts(transaction, competitionId);
      const competition = await transaction.query<
        { status: string; ended_at: Date | null } & QueryResultRow
      >(`SELECT status,ended_at FROM competitions WHERE id=$1 FOR UPDATE`, [competitionId]);
      const current = competition.rows[0];
      if (current === undefined) throw new Error("COMPETITION_NOT_FOUND");
      await assertCompetitionAccountMembership(transaction, competitionId, lockedAccountIds);
      const status = current.status;
      if (
        status === "ENDED" ||
        status === "FINALIZING" ||
        status === "COMPLETED" ||
        (status === "CANCELLED" && current.ended_at !== null)
      ) {
        return null;
      }
      if (status !== "ACTIVE" && status !== "CANCELLED") {
        throw new Error("COMPETITION_END_STATE_CONFLICT");
      }
      const selected = await transaction.query<AccountRow>(
        `SELECT account.id,account.status
           FROM trading_accounts account
           JOIN competition_entries entry ON entry.trading_account_id=account.id
          WHERE entry.competition_id=$1 AND account.status IN ('ACTIVE','LOCKED','BREACH_PROCESSING')
          ORDER BY account.id FOR UPDATE OF account`,
        [competitionId],
      );
      await transaction.query(
        `UPDATE trading_accounts account SET status='BREACH_PROCESSING',
                lock_reason='COMPETITION_END',updated_at=$2,version=account.version+1
           FROM competition_entries entry
          WHERE entry.competition_id=$1 AND entry.trading_account_id=account.id
            AND account.status='ACTIVE'`,
        [competitionId, now],
      );
      return selected.rows;
    });
    if (accounts === null) return;
    const hotState = this.runtime.hotState;
    if (hotState === null) throw new Error("ENGINE_NOT_READY");
    for (const account of accounts) {
      const hotAccount = hotState.getAccount(account.id);
      if (hotAccount === undefined) continue;
      if (hotAccount.status === "ACTIVE")
        hotState.updateAccountStatus(account.id, "BREACH_PROCESSING");
      const cancelled = await this.orders.cancelOutstandingForTerminalBreach(account.id, now);
      for (const order of cancelled) {
        if (order.previousStatus === "PENDING") hotState.removePendingOrder(order.id, account.id);
        else if (order.previousStatus === "ACCEPTED")
          hotState.removeAcceptedOrder(order.id, account.id);
        else hotState.removeTriggeredOrder(order.id, account.id);
      }
      for (const position of [...hotState.requireAccount(account.id).positions]) {
        await this.positions.close({
          accountId: account.id,
          positionId: position.id,
          clientCommandId: `competition-end:${competitionId}:${position.id}`,
          volume: position.openVolume,
          reason: "COMPETITION_END",
          occurredAt: now,
        });
      }
    }
    await withTransaction(this.database.pool, async (transaction) => {
      const lockedAccountIds = await lockCompetitionTradingAccounts(transaction, competitionId);
      const competition = await transaction.query<
        { status: string; ended_at: Date | null } & QueryResultRow
      >(`SELECT status,ended_at FROM competitions WHERE id=$1 FOR UPDATE`, [competitionId]);
      const current = competition.rows[0];
      if (current === undefined) throw new Error("COMPETITION_NOT_FOUND");
      await assertCompetitionAccountMembership(transaction, competitionId, lockedAccountIds);
      const status = current.status;
      if (
        status === "ENDED" ||
        status === "FINALIZING" ||
        status === "COMPLETED" ||
        (status === "CANCELLED" && current.ended_at !== null)
      ) {
        return;
      }
      if (status !== "ACTIVE" && status !== "CANCELLED") {
        throw new Error("COMPETITION_END_STATE_CONFLICT");
      }
      const exposure = await transaction.query(
        `SELECT 1 FROM competition_entries entry
           JOIN positions position ON position.trading_account_id=entry.trading_account_id
          WHERE entry.competition_id=$1 AND position.status IN ('OPEN','CLOSING') LIMIT 1`,
        [competitionId],
      );
      const orders = await transaction.query(
        `SELECT 1 FROM competition_entries entry
           JOIN orders active_order ON active_order.trading_account_id=entry.trading_account_id
          WHERE entry.competition_id=$1 AND active_order.status IN ('PENDING','ACCEPTED','TRIGGERED') LIMIT 1`,
        [competitionId],
      );
      if (exposure.rowCount !== 0 || orders.rowCount !== 0) {
        throw new Error("COMPETITION_SETTLEMENT_INCOMPLETE");
      }
      await transaction.query(
        `UPDATE competition_entries entry
            SET status=CASE WHEN entry.status='ACTIVE' THEN 'ENDED' ELSE entry.status END,
                ended_at=COALESCE(entry.ended_at,$2),final_balance=account.balance,
                final_equity=account.equity_snapshot,updated_at=$2,version=entry.version+1
           FROM trading_accounts account
          WHERE entry.competition_id=$1 AND entry.trading_account_id=account.id`,
        [competitionId, now],
      );
      await transaction.query(
        `UPDATE trading_accounts account SET status='CLOSED',closed_at=COALESCE(closed_at,$2),
                updated_at=$2,version=account.version+1
           FROM competition_entries entry
          WHERE entry.competition_id=$1 AND entry.trading_account_id=account.id
            AND account.status IN ('ACTIVE','LOCKED','BREACH_PROCESSING')`,
        [competitionId, now],
      );
      if (status !== "CANCELLED") {
        await transaction.query(
          `UPDATE competitions SET status='ENDED',ended_at=$2,updated_at=$2,version=version+1
            WHERE id=$1`,
          [competitionId, now],
        );
        await transaction.query(
          `INSERT INTO competition_operations
             (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
           VALUES ($1,$2,'RECONCILE',$3,'PENDING',0,$4,$4)
           ON CONFLICT(deduplication_key) DO NOTHING`,
          [randomUUID(), competitionId, `RECONCILE:END:${competitionId}`, now],
        );
      } else {
        await transaction.query(
          `UPDATE competitions SET ended_at=$2,updated_at=$2,version=version+1 WHERE id=$1`,
          [competitionId, now],
        );
      }
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'CompetitionEnded','Competition',$2,$3::jsonb,$4,$4,0)`,
        [
          randomUUID(),
          competitionId,
          JSON.stringify({
            competitionId,
            endedAt: now.toISOString(),
            cancelled: status === "CANCELLED",
          }),
          now,
        ],
      );
    });
    for (const account of accounts) hotState.removeAccount(account.id);
    this.runtime.synchronizeMarketDataRequirements();
  }

  async #recoverBreaches(): Promise<{ attempted: number; finalized: number }> {
    const result = await this.database.query<RecoverableBreachRow>(
      `SELECT breach.id,breach.trading_account_id,entry.competition_id,entry.id AS entry_id
         FROM risk_breaches breach
         JOIN competition_entries entry ON entry.trading_account_id=breach.trading_account_id
        WHERE breach.profile_type='COMPETITION' AND breach.status='PROCESSING'
        ORDER BY breach.detected_at,breach.id LIMIT 25`,
      [],
    );
    let finalized = 0;
    for (const breach of result.rows) {
      try {
        const hotState = this.runtime.hotState;
        const account = hotState?.getAccount(breach.trading_account_id);
        if (hotState === null || account === undefined)
          throw new Error("COMPETITION_BREACH_ACCOUNT_ABSENT");
        const now = this.clock.now();
        const cancelled = await this.orders.cancelOutstandingForTerminalBreach(account.id, now);
        for (const order of cancelled) {
          if (order.previousStatus === "PENDING") hotState.removePendingOrder(order.id, account.id);
          else if (order.previousStatus === "ACCEPTED")
            hotState.removeAcceptedOrder(order.id, account.id);
          else hotState.removeTriggeredOrder(order.id, account.id);
        }
        for (const position of [...hotState.requireAccount(account.id).positions]) {
          await this.positions.close({
            accountId: account.id,
            positionId: position.id,
            clientCommandId: `competition-breach:${breach.id}:${position.id}`,
            volume: position.openVolume,
            reason: "BREACH_LIQUIDATION",
            occurredAt: now,
          });
        }
        const settled = hotState.requireAccount(account.id);
        const committed = await withTransaction(this.database.pool, async (transaction) => {
          const authority = await transaction.query<
            { status: string; purpose: string; balance: string } & QueryResultRow
          >("SELECT status,purpose,balance::text FROM trading_accounts WHERE id=$1 FOR UPDATE", [
            account.id,
          ]);
          const entry = await transaction.query<
            { trading_account_id: string; competition_id: string; status: string } & QueryResultRow
          >(
            "SELECT trading_account_id,competition_id,status FROM competition_entries WHERE id=$1 FOR UPDATE",
            [breach.entry_id],
          );
          const lockedBreach = await transaction.query<
            { status: string; trading_account_id: string; profile_type: string } & QueryResultRow
          >(
            "SELECT status,trading_account_id,profile_type FROM risk_breaches WHERE id=$1 FOR UPDATE",
            [breach.id],
          );
          if (
            authority.rows[0]?.purpose !== "COMPETITION" ||
            entry.rows[0]?.trading_account_id !== account.id ||
            entry.rows[0].competition_id !== breach.competition_id ||
            entry.rows[0].status !== "DISQUALIFIED" ||
            lockedBreach.rows[0]?.trading_account_id !== account.id ||
            lockedBreach.rows[0].profile_type !== "COMPETITION"
          )
            throw new Error("COMPETITION_BREACH_AUTHORITY_CONFLICT");
          if (lockedBreach.rows[0].status === "FINALIZED") return false;
          if (
            authority.rows[0].status !== "BREACH_PROCESSING" ||
            lockedBreach.rows[0].status !== "PROCESSING"
          )
            throw new Error("COMPETITION_BREACH_AUTHORITY_CONFLICT");
          const open = await transaction.query(
            `SELECT 1 FROM positions WHERE trading_account_id=$1 AND status IN ('OPEN','CLOSING') LIMIT 1`,
            [account.id],
          );
          if (open.rowCount !== 0) throw new Error("COMPETITION_BREACH_SETTLEMENT_INCOMPLETE");
          const outstanding = await transaction.query(
            "SELECT 1 FROM orders WHERE trading_account_id=$1 AND status IN ('PENDING','ACCEPTED','TRIGGERED') LIMIT 1",
            [account.id],
          );
          if (outstanding.rowCount !== 0)
            throw new Error("COMPETITION_BREACH_SETTLEMENT_INCOMPLETE");
          if (!decimalFromString(settled.balance).equals(settled.equitySnapshot))
            throw new Error("COMPETITION_BREACH_SETTLEMENT_INCOMPLETE");
          if (!decimalFromString(authority.rows[0].balance).equals(settled.balance))
            await assertAccountDayWrite(transaction, account.id, now);
          await transaction.query(
            `UPDATE risk_breaches SET status='FINALIZED',finalized_at=$2
              WHERE id=$1 AND status='PROCESSING'`,
            [breach.id, now],
          );
          await setBalanceMutationSource(transaction, {
            tradingAccountId: account.id,
            sourceType: "COMPETITION_BREACH_FINALIZATION",
            sourceEventId: breach.id,
          });
          await transaction.query(
            `UPDATE trading_accounts SET status='LOCKED',lock_reason='COMPETITION_DISQUALIFIED',
                    balance=$2,equity_snapshot=$3,updated_at=$4,version=version+1
              WHERE id=$1 AND status='BREACH_PROCESSING'`,
            [account.id, settled.balance, settled.equitySnapshot, now],
          );
          await transaction.query(
            `UPDATE competition_entries SET final_balance=$2,final_equity=$3,updated_at=$4,
                    version=version+1 WHERE id=$1`,
            [breach.entry_id, settled.balance, settled.equitySnapshot, now],
          );
          await transaction.query(
            `INSERT INTO outbox_messages
               (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
             VALUES ($1,'CompetitionDisqualificationSettled','Competition',$2,$3::jsonb,$4,$4,0)`,
            [
              randomUUID(),
              breach.competition_id,
              JSON.stringify({
                competitionId: breach.competition_id,
                entryId: breach.entry_id,
                riskBreachId: breach.id,
              }),
              now,
            ],
          );
          return true;
        });
        hotState.removeAccount(account.id);
        this.runtime.synchronizeMarketDataRequirements();
        if (committed) finalized += 1;
      } catch {
        // Durable PROCESSING state is intentionally left for the next bounded retry.
      }
    }
    return { attempted: result.rows.length, finalized };
  }
}

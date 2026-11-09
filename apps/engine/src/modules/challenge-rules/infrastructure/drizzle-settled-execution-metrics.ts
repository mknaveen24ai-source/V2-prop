import { createHash, randomUUID } from "node:crypto";
import {
  DAILY_REFERENCE_MODES,
  isEndOfDayDailyReferenceMode,
} from "@propfirm/shared/challenge-products";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { withTransaction, type DatabaseClient, type DatabaseTransaction } from "@propfirm/database";
import type { BrokerCalendarPort } from "../../risk/application/index.js";
import { evaluationFloor } from "../../risk/domain/index.js";
import type {
  ChallengeSettledExecutionMetricsPersistencePort,
  SettledExecutionMetricsResult,
} from "../application/index.js";
import {
  classifyHoldingDuration,
  consistencyPercentage,
  scalpingPercentage,
} from "../domain/index.js";

const IDEMPOTENCY_SCOPE = "CHALLENGE_SETTLED_EXECUTION_METRICS";
const REALIZATION_TYPES = new Set(["CLOSE", "PARTIAL_CLOSE", "SL", "TP"]);

interface ExecutionRow extends Record<string, unknown> {
  readonly execution_id: string;
  readonly trading_account_id: string;
  readonly execution_type: string;
  readonly position_id: string | null;
  readonly position_trading_account_id: string;
  readonly symbol: string;
  readonly volume: string;
  readonly net_realized_pnl: string | null;
  readonly executed_at: Date;
  readonly position_opened_at: Date;
  readonly attempt_id: string;
  readonly account_status: string;
  readonly account_purpose: string;
  readonly starting_balance: string;
  readonly settled_balance: string;
  readonly profit_target_pct: string;
  readonly duration_days: number | null;
  readonly daily_loss_percent: string;
  readonly daily_reference_mode: string | null;
  readonly purchased_rule_version_id: string | null;
  readonly model_rule_version_id: string | null;
}

interface IdempotencyRow extends Record<string, unknown> {
  readonly request_fingerprint: string;
  readonly status: string;
  readonly response_snapshot: Record<string, unknown> | null;
}

interface DailyRow extends Record<string, unknown> {
  readonly id: string;
  readonly broker_trading_day: string;
  readonly realized_net_pnl: string;
  readonly trade_count: string | bigint;
  readonly version: string | bigint;
}

interface TrailingRow extends Record<string, unknown> {
  readonly highest_balance: string;
  readonly rule_percent: string;
}

interface ScalpingRow extends Record<string, unknown> {
  readonly scalping_realized_net_profit: string;
}

export type ChallengeSettledMetricsErrorCode =
  | "SETTLED_EXECUTION_NOT_FOUND"
  | "SETTLED_EXECUTION_NOT_REALIZED"
  | "SETTLED_EXECUTION_NOT_ELIGIBLE"
  | "IDEMPOTENCY_CONFLICT"
  | "PROJECTION_STATE_MISSING";

export class ChallengeSettledMetricsError extends Error {
  constructor(
    readonly code: ChallengeSettledMetricsErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ChallengeSettledMetricsError";
  }
}

function fingerprint(row: ExecutionRow): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        executionId: row.execution_id,
        tradingAccountId: row.trading_account_id,
        executionType: row.execution_type,
        positionId: row.position_id,
        positionTradingAccountId: row.position_trading_account_id,
        symbol: row.symbol,
        volume: row.volume,
        netRealizedPnl: row.net_realized_pnl,
        executedAt: row.executed_at.toISOString(),
        positionOpenedAt: row.position_opened_at.toISOString(),
        attemptId: row.attempt_id,
      }),
    )
    .digest("hex");
}

function replayResult(snapshot: Record<string, unknown> | null): SettledExecutionMetricsResult {
  if (snapshot === null) {
    throw new ChallengeSettledMetricsError(
      "PROJECTION_STATE_MISSING",
      "Idempotent result is missing",
    );
  }
  return { ...(snapshot as unknown as SettledExecutionMetricsResult), replayed: true };
}

export class DrizzleChallengeSettledExecutionMetrics implements ChallengeSettledExecutionMetricsPersistencePort {
  constructor(
    private readonly database: DatabaseClient,
    private readonly brokerCalendar: BrokerCalendarPort,
  ) {}

  apply(executionId: string): Promise<SettledExecutionMetricsResult> {
    return withTransaction(this.database.pool, (transaction) =>
      this.applyInTransaction(transaction, executionId),
    );
  }

  async applyInTransaction(
    transaction: DatabaseTransaction,
    executionId: string,
  ): Promise<SettledExecutionMetricsResult> {
    const loaded = await transaction.query<ExecutionRow>(
      `SELECT e.id AS execution_id, e.trading_account_id, e.execution_type, e.position_id,
                e.symbol, e.volume, e.net_realized_pnl, e.executed_at,
                pos.opened_at AS position_opened_at,
                pos.trading_account_id AS position_trading_account_id, a.id AS attempt_id,
                t.status AS account_status, t.purpose AS account_purpose,
                t.starting_balance, t.balance AS settled_balance, p.profit_target_pct,
                CASE WHEN c.model_rule_version_id IS NOT NULL THEN rv.duration_days
                     ELSE NULLIF(p.rule_snapshot->>'durationDays','')::integer END AS duration_days,
                COALESCE(rv.daily_loss_percent::text,
                         p.rule_snapshot->>'dailyLossPercent') AS daily_loss_percent,
                t.rule_snapshot->>'dailyReferenceMode' AS daily_reference_mode,
                c.model_rule_version_id, rv.id AS purchased_rule_version_id
           FROM trade_executions e
           JOIN positions pos ON pos.id = e.position_id
           JOIN trading_accounts t ON t.id = e.trading_account_id
           JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
           JOIN challenge_phases p ON p.id = a.challenge_phase_id
           JOIN challenges c ON c.id = p.challenge_id
           LEFT JOIN challenge_model_rule_versions rv
             ON rv.id = c.model_rule_version_id AND rv.model_id = c.challenge_model_id
          WHERE e.id = $1
          FOR UPDATE OF t`,
      [executionId],
    );
    const execution = loaded.rows[0];
    if (execution === undefined) {
      throw new ChallengeSettledMetricsError(
        "SETTLED_EXECUTION_NOT_FOUND",
        "Authoritative settled execution was not found",
      );
    }
    if (execution.model_rule_version_id !== null && execution.purchased_rule_version_id === null) {
      throw new ChallengeSettledMetricsError(
        "PROJECTION_STATE_MISSING",
        "Purchased challenge rule is unavailable",
      );
    }
    const requestFingerprint = fingerprint(execution);
    const found = await transaction.query<IdempotencyRow>(
      `SELECT request_fingerprint, status, response_snapshot
           FROM idempotency_records
          WHERE scope = $1 AND idempotency_key = $2 FOR UPDATE`,
      [IDEMPOTENCY_SCOPE, execution.execution_id],
    );
    const existing = found.rows[0];
    if (existing !== undefined) {
      if (existing.request_fingerprint !== requestFingerprint) {
        throw new ChallengeSettledMetricsError(
          "IDEMPOTENCY_CONFLICT",
          "Execution evidence differs from the previously applied evidence",
        );
      }
      if (existing.status !== "COMPLETED") {
        throw new ChallengeSettledMetricsError(
          "PROJECTION_STATE_MISSING",
          "Settled execution projection is incomplete",
        );
      }
      return replayResult(existing.response_snapshot);
    }

    if (!REALIZATION_TYPES.has(execution.execution_type) || execution.net_realized_pnl === null) {
      throw new ChallengeSettledMetricsError(
        "SETTLED_EXECUTION_NOT_REALIZED",
        "Execution is not an authoritative closing realization",
      );
    }
    if (execution.position_trading_account_id !== execution.trading_account_id) {
      throw new ChallengeSettledMetricsError(
        "SETTLED_EXECUTION_NOT_ELIGIBLE",
        "Execution and parent position belong to different accounts",
      );
    }
    if (execution.account_purpose !== "CHALLENGE" || execution.account_status !== "ACTIVE") {
      throw new ChallengeSettledMetricsError(
        "SETTLED_EXECUTION_NOT_ELIGIBLE",
        "Challenge account is not ACTIVE",
      );
    }

    decimalFromString(execution.net_realized_pnl);
    await transaction.query(
      `INSERT INTO idempotency_records
           (scope, idempotency_key, actor_type, actor_id, request_fingerprint, status,
            created_at, updated_at)
         VALUES ($1, $2, 'SYSTEM', $3, $4, 'IN_PROGRESS', $5, $5)`,
      [
        IDEMPOTENCY_SCOPE,
        execution.execution_id,
        execution.trading_account_id,
        requestFingerprint,
        execution.executed_at,
      ],
    );
    const brokerTradingDay = this.brokerCalendar.brokerTradingDay(execution.executed_at);
    await transaction.query(
      `UPDATE challenge_phase_attempts
            SET started_at = $2,
                deadline_at = CASE WHEN $3::integer IS NULL THEN NULL
                                   ELSE $2::timestamptz + make_interval(days => $3::integer) END,
                version = version + 1
          WHERE id = $1 AND (started_at IS NULL OR started_at > $2) AND status = 'ACTIVE'`,
      [execution.attempt_id, execution.executed_at, execution.duration_days],
    );

    // End-of-day contracts (closed balance, or verified EOD equity from rule version 4) retain
    // the reference captured at 00:00 UTC throughout the broker day.
    // Only legacy models with no end-of-day mode keep their intraday closed-balance ratchet.
    if (!isEndOfDayDailyReferenceMode(execution.daily_reference_mode)) {
      const dailyFloor = decimalToString(
        decimalFromString(execution.settled_balance)
          .times(decimalFromString("100").minus(execution.daily_loss_percent))
          .dividedBy(100),
      );
      await transaction.query(
        `INSERT INTO daily_risk_states
           (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
            daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
         VALUES ($1,$2,$3,$4,$4,$4,$5,'EOD_MAX',$6,1)
         ON CONFLICT (trading_account_id, broker_trading_day) DO UPDATE
             SET reference_balance = EXCLUDED.reference_balance,
                 reference_equity = EXCLUDED.reference_balance,
                 daily_reference = EXCLUDED.daily_reference,
                 daily_floor = EXCLUDED.daily_floor,
                 captured_at = EXCLUDED.captured_at
           WHERE daily_risk_states.daily_reference < EXCLUDED.daily_reference`,
        [
          randomUUID(),
          execution.trading_account_id,
          brokerTradingDay,
          execution.settled_balance,
          dailyFloor,
          execution.executed_at,
        ],
      );
    }
    if (execution.daily_reference_mode === DAILY_REFERENCE_MODES.EQUITY) {
      // Spec D3: H is the highest committed closed balance, raised at every committed realized
      // close (liquidation closes included), intraday, never lowered, no lock at S. The account
      // row is already locked above; the trailing row is locked after it, like the boundary.
      const trailing = await transaction.query<TrailingRow>(
        `SELECT highest_balance::text, rule_percent::text
           FROM drawdown_states
          WHERE trading_account_id = $1 AND drawdown_type = 'TRAILING_BALANCE'
          FOR UPDATE`,
        [execution.trading_account_id],
      );
      const state = trailing.rows[0];
      if (state === undefined) {
        throw new ChallengeSettledMetricsError(
          "PROJECTION_STATE_MISSING",
          "Trailing drawdown state is unavailable",
        );
      }
      if (decimalFromString(execution.settled_balance).greaterThan(state.highest_balance)) {
        await transaction.query(
          `UPDATE drawdown_states
              SET highest_balance = $2, current_floor = $3, updated_at = $4, version = version + 1
            WHERE trading_account_id = $1 AND drawdown_type = 'TRAILING_BALANCE'`,
          [
            execution.trading_account_id,
            execution.settled_balance,
            evaluationFloor(
              execution.settled_balance,
              execution.starting_balance,
              state.rule_percent,
            ),
            execution.executed_at,
          ],
        );
      }
    }
    await transaction.query(
      `UPDATE challenge_trading_ideas idea
            SET open_exposure = exposure.remaining_exposure,
                status = CASE WHEN exposure.remaining_exposure = 0 THEN 'CLOSED' ELSE 'ACTIVE' END,
                closed_at = CASE WHEN exposure.remaining_exposure = 0 THEN $2::timestamptz ELSE NULL END,
                updated_at = $2
           FROM (
             SELECT evidence.trading_idea_id,
                    COALESCE(SUM(position.open_volume),0) AS remaining_exposure
               FROM challenge_idea_position_evidence evidence
               JOIN positions position ON position.id = evidence.position_id
              WHERE evidence.trading_idea_id = (
                SELECT own.trading_idea_id
                  FROM challenge_idea_position_evidence own
                 WHERE own.position_id = $1
              )
              GROUP BY evidence.trading_idea_id
           ) exposure
          WHERE idea.id = exposure.trading_idea_id AND idea.status = 'ACTIVE'`,
      [execution.position_id, execution.executed_at],
    );
    const classification = classifyHoldingDuration(
      execution.position_opened_at,
      execution.executed_at,
    );
    const currentDaily = await transaction.query<DailyRow>(
      `SELECT id, broker_trading_day::text AS broker_trading_day, realized_net_pnl,
                trade_count, version
           FROM challenge_daily_profit
          WHERE challenge_phase_attempt_id = $1 AND broker_trading_day = $2`,
      [execution.attempt_id, brokerTradingDay],
    );
    const daily = currentDaily.rows[0];
    const nextDailyProfit = decimalToString(
      decimalFromString(daily?.realized_net_pnl ?? "0").plus(
        decimalFromString(execution.net_realized_pnl),
      ),
    );
    if (daily === undefined) {
      await transaction.query(
        `INSERT INTO challenge_daily_profit
             (id, challenge_phase_attempt_id, broker_trading_day, realized_net_pnl,
              trade_count, updated_at, version)
           VALUES ($1, $2, $3, $4, 1, $5, 0)`,
        [
          randomUUID(),
          execution.attempt_id,
          brokerTradingDay,
          nextDailyProfit,
          execution.executed_at,
        ],
      );
    } else {
      await transaction.query(
        `UPDATE challenge_daily_profit
              SET realized_net_pnl = $2, trade_count = trade_count + 1,
                  updated_at = $3, version = version + 1
            WHERE id = $1`,
        [daily.id, nextDailyProfit, execution.executed_at],
      );
    }

    const allDays = await transaction.query<DailyRow>(
      `SELECT id, broker_trading_day::text AS broker_trading_day, realized_net_pnl,
                trade_count, version
           FROM challenge_daily_profit
          WHERE challenge_phase_attempt_id = $1`,
      [execution.attempt_id],
    );
    let total = decimalFromString("0");
    let highest = decimalFromString("0");
    for (const row of allDays.rows) {
      const value = decimalFromString(row.realized_net_pnl);
      total = total.plus(value);
      if (value.greaterThan(0) && value.greaterThan(highest)) highest = value;
    }
    const totalNetProfit = decimalToString(total);
    const highestProfitableDay = decimalToString(highest);
    const consistencyPct = consistencyPercentage(highestProfitableDay, totalNetProfit);

    const scalpingState = await transaction.query<ScalpingRow>(
      `SELECT scalping_realized_net_profit
           FROM challenge_scalping_aggregates
          WHERE challenge_phase_attempt_id = $1 FOR UPDATE`,
      [execution.attempt_id],
    );
    const currentScalping = scalpingState.rows[0];
    if (currentScalping === undefined) {
      throw new ChallengeSettledMetricsError(
        "PROJECTION_STATE_MISSING",
        "Challenge scalping aggregate is missing",
      );
    }
    const scalpingRealizedNetProfit = decimalToString(
      decimalFromString(currentScalping.scalping_realized_net_profit).plus(
        classification === "SCALPING" ? decimalFromString(execution.net_realized_pnl) : 0,
      ),
    );
    const scalpingPct = scalpingPercentage(scalpingRealizedNetProfit, totalNetProfit);
    // Scalping is retained as historical telemetry only. It is never a qualification hold.
    const completionHold = false;

    const profitUpdate = await transaction.query(
      `UPDATE challenge_profit_aggregates
            SET total_net_profit = $2, highest_profitable_day = $3, consistency_pct = $4,
                updated_at = $5, version = version + 1
          WHERE challenge_phase_attempt_id = $1`,
      [
        execution.attempt_id,
        totalNetProfit,
        highestProfitableDay,
        consistencyPct,
        execution.executed_at,
      ],
    );
    const scalpingUpdate = await transaction.query(
      `UPDATE challenge_scalping_aggregates
            SET scalping_realized_net_profit = $2, total_net_profit = $3, scalping_pct = $4,
                completion_hold = $5, updated_at = $6, version = version + 1
          WHERE challenge_phase_attempt_id = $1`,
      [
        execution.attempt_id,
        scalpingRealizedNetProfit,
        totalNetProfit,
        scalpingPct,
        completionHold,
        execution.executed_at,
      ],
    );
    if (profitUpdate.rowCount !== 1 || scalpingUpdate.rowCount !== 1) {
      throw new ChallengeSettledMetricsError(
        "PROJECTION_STATE_MISSING",
        "Challenge projection aggregates are missing",
      );
    }

    // With no market exposure, durable settled equity is exactly the settled balance.
    // This runs inside position settlement's transaction, never from a quote frame.
    await transaction.query(
      `UPDATE trading_accounts t SET equity_snapshot=t.balance,floating_pnl_snapshot=0
        WHERE t.id=$1 AND NOT EXISTS (
          SELECT 1 FROM positions pos WHERE pos.trading_account_id=t.id AND pos.status<>'CLOSED'
        )`,
      [execution.trading_account_id],
    );
    await transaction.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
       VALUES ($1,'ChallengeSettlementEvaluated','ChallengePhaseAttempt',$2,$3::jsonb,$4,$4,0)`,
      [
        randomUUID(),
        execution.attempt_id,
        JSON.stringify({
          attemptId: execution.attempt_id,
          tradingAccountId: execution.trading_account_id,
          executionId: execution.execution_id,
          occurredAt: execution.executed_at.toISOString(),
        }),
        execution.executed_at,
      ],
    );

    const result: SettledExecutionMetricsResult = {
      executionId: execution.execution_id,
      attemptId: execution.attempt_id,
      brokerTradingDay,
      classification,
      totalNetProfit,
      highestProfitableDay,
      consistencyPct,
      scalpingRealizedNetProfit,
      scalpingPct,
      completionHold,
      replayed: false,
    };
    await transaction.query(
      `UPDATE idempotency_records
            SET status = 'COMPLETED', result_reference_type = 'TRADE_EXECUTION',
                result_reference_id = $3, response_snapshot = $4::jsonb, updated_at = $5
          WHERE scope = $1 AND idempotency_key = $2 AND status = 'IN_PROGRESS'`,
      [
        IDEMPOTENCY_SCOPE,
        execution.execution_id,
        execution.execution_id,
        JSON.stringify(result),
        execution.executed_at,
      ],
    );
    return result;
  }
}

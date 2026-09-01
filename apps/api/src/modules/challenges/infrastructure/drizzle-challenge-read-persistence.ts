import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import type { ChallengeListInput, ChallengeReadPort } from "../application/index.js";
import {
  challengeError,
  completionRequiredProfit,
  evaluateChallengeCompletion,
  qualifyingExecutionAt,
} from "../domain/index.js";

interface ChallengeRow extends QueryResultRow {
  readonly id: string;
  readonly challenge_order_id: string;
  readonly challenge_type: string;
  readonly original_account_size: string;
  readonly product_version: number;
  readonly current_phase_number: number;
  readonly status: string;
  readonly created_at: Date;
  readonly completed_at: Date | null;
  readonly failed_at: Date | null;
  readonly public_account_id: string | null;
}

interface PhaseRow extends QueryResultRow {
  readonly id: string;
  readonly challenge_id: string;
  readonly phase_number: number;
  readonly profit_target_pct: string;
  readonly status: string;
  readonly created_at: Date;
  readonly completed_at: Date | null;
  readonly attempt_id: string | null;
  readonly attempt_number: number | null;
  readonly public_account_id: string | null;
  readonly attempt_status: string | null;
  readonly started_at: Date | null;
  readonly deadline_at: Date | null;
  readonly attempt_completed_at: Date | null;
  readonly failed_at: Date | null;
  readonly failure_reason: string | null;
}

interface ChallengeDetailEvidenceRow extends QueryResultRow {
  readonly public_order_id: string;
  readonly public_checkout_id: string;
  readonly code_application_type: string;
  readonly attempt_status: string | null;
  readonly review_requested_at: Date | null;
  readonly review_decision: "APPROVE" | "HOLD" | "REJECT" | null;
  readonly reviewed_at: Date | null;
  readonly active_reset_order_status: string | null;
}

function challengeDto(row: ChallengeRow) {
  return Object.freeze({
    id: row.id,
    challengeOrderId: row.challenge_order_id,
    model: row.challenge_type,
    accountSize: row.original_account_size,
    productVersion: row.product_version,
    status: row.status,
    currentPhase: row.current_phase_number,
    displayId: row.public_account_id,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
    failedAt: row.failed_at?.toISOString() ?? null,
  });
}

function phaseDto(row: PhaseRow) {
  return Object.freeze({
    id: row.id,
    challengeId: row.challenge_id,
    phase: row.phase_number,
    status: row.status,
    profitTargetPercent: row.profit_target_pct,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
    currentAttempt:
      row.attempt_id === null
        ? null
        : Object.freeze({
            id: row.attempt_id,
            attempt: row.attempt_number,
            displayId: row.public_account_id,
            status: row.attempt_status,
            startedAt: row.started_at?.toISOString() ?? null,
            deadlineAt: row.deadline_at?.toISOString() ?? null,
            completedAt: row.attempt_completed_at?.toISOString() ?? null,
            failedAt: row.failed_at?.toISOString() ?? null,
            failureReason: row.failure_reason,
          }),
  });
}

export class DrizzleChallengeReadPersistence implements ChallengeReadPort {
  constructor(private readonly database: DatabaseClient) {}

  async list(input: ChallengeListInput) {
    const result = await this.database.query<ChallengeRow>(
      `SELECT challenge.id,challenge.challenge_order_id,challenge.challenge_type,
              challenge.original_account_size::text,challenge.product_version,
              challenge.current_phase_number,challenge.status,challenge.created_at,
              challenge.completed_at,challenge.failed_at,current_attempt.public_account_id
         FROM challenges challenge
         LEFT JOIN LATERAL (
           SELECT attempt.public_account_id
             FROM challenge_phases phase
             JOIN challenge_phase_attempts attempt ON attempt.challenge_phase_id=phase.id
            WHERE phase.challenge_id=challenge.id
              AND phase.phase_number=challenge.current_phase_number
            ORDER BY attempt.attempt_number DESC LIMIT 1
         ) current_attempt ON true
        WHERE challenge.user_id=$1
          AND ($2::text IS NULL OR challenge.status=$2)
          AND ($3::text IS NULL OR challenge.challenge_type=$3)
          AND ($4::timestamptz IS NULL OR challenge.created_at >= $4)
          AND ($5::timestamptz IS NULL OR challenge.created_at < $5)
          AND ($6::text IS NULL OR current_attempt.public_account_id=$6)
        ORDER BY challenge.created_at DESC,challenge.id`,
      [
        input.userId,
        input.status ?? null,
        input.model ?? null,
        input.from ?? null,
        input.to ?? null,
        input.displayId ?? null,
      ],
    );
    return Object.freeze(result.rows.map(challengeDto));
  }

  async detail(userId: string, challengeId: string) {
    const result = await this.database.query<ChallengeRow>(
      `SELECT challenge.id,challenge.challenge_order_id,challenge.challenge_type,
              challenge.original_account_size::text,challenge.product_version,
              challenge.current_phase_number,challenge.status,challenge.created_at,
              challenge.completed_at,challenge.failed_at,current_attempt.public_account_id
         FROM challenges challenge
         LEFT JOIN LATERAL (
           SELECT attempt.public_account_id
             FROM challenge_phases phase
             JOIN challenge_phase_attempts attempt ON attempt.challenge_phase_id=phase.id
            WHERE phase.challenge_id=challenge.id
              AND phase.phase_number=challenge.current_phase_number
            ORDER BY attempt.attempt_number DESC LIMIT 1
         ) current_attempt ON true
        WHERE challenge.user_id=$1 AND challenge.id=$2`,
      [userId, challengeId],
    );
    const row = result.rows[0];
    if (row === undefined) throw challengeError("CHALLENGE_NOT_FOUND", "Challenge was not found");
    const phaseHistory = await this.phases(userId, row.id);
    const currentPhase = phaseHistory.find((phase) => phase["phase"] === row.current_phase_number);
    const progressSummary =
      currentPhase === undefined || currentPhase["currentAttempt"] === null
        ? null
        : await this.progress(userId, currentPhase["id"]);
    const evidenceResult = await this.database.query<ChallengeDetailEvidenceRow>(
      `SELECT challenge_order.public_order_id,checkout.public_checkout_id,
              challenge_order.code_application_type,attempt.status AS attempt_status,
              review_request.requested_at AS review_requested_at,
              latest_review.decision AS review_decision,
              latest_review.created_at AS reviewed_at,
              reset_order.status AS active_reset_order_status
         FROM challenges challenge
         JOIN challenge_orders challenge_order ON challenge_order.id=challenge.challenge_order_id
         JOIN challenge_checkouts checkout ON checkout.id=challenge_order.checkout_id
         LEFT JOIN LATERAL (
           SELECT candidate.id,candidate.status
             FROM challenge_phases phase
             JOIN challenge_phase_attempts candidate ON candidate.challenge_phase_id=phase.id
            WHERE phase.challenge_id=challenge.id
              AND phase.phase_number=challenge.current_phase_number
            ORDER BY candidate.attempt_number DESC LIMIT 1
         ) attempt ON true
         LEFT JOIN challenge_review_requests review_request
           ON review_request.challenge_phase_attempt_id=attempt.id
         LEFT JOIN LATERAL (
           SELECT review.decision,review.created_at
             FROM challenge_reviews review
            WHERE review.challenge_phase_attempt_id=attempt.id
            ORDER BY review.created_at DESC,review.id DESC LIMIT 1
         ) latest_review ON true
         LEFT JOIN LATERAL (
           SELECT candidate.status
             FROM challenge_reset_orders candidate
            WHERE candidate.failed_attempt_id=attempt.id
              AND candidate.status IN
                ('CREATED','AWAITING_PAYMENT','PAYMENT_CONFIRMED','MISMATCH_REVIEW','COMPLETED')
            ORDER BY candidate.created_at DESC,candidate.id DESC LIMIT 1
         ) reset_order ON true
        WHERE challenge.id=$1 AND challenge.user_id=$2`,
      [row.id, userId],
    );
    const evidence = evidenceResult.rows[0];
    if (evidence === undefined) {
      throw challengeError("CHALLENGE_NOT_FOUND", "Challenge was not found");
    }
    const reviewState =
      evidence.review_requested_at === null
        ? "NOT_REQUESTED"
        : evidence.review_decision === null
          ? "PENDING"
          : evidence.review_decision;
    return Object.freeze({
      ...challengeDto(row),
      phases: phaseHistory,
      purchaseSource: Object.freeze({
        type: "CHALLENGE_PURCHASE",
        publicOrderId: evidence.public_order_id,
        publicCheckoutId: evidence.public_checkout_id,
        promotionType: evidence.code_application_type,
      }),
      progressSummary,
      reviewStatus: Object.freeze({
        status: reviewState,
        requestedAt: evidence.review_requested_at?.toISOString() ?? null,
        decision: evidence.review_decision,
        reviewedAt: evidence.reviewed_at?.toISOString() ?? null,
      }),
      resetAvailability: Object.freeze({
        available:
          evidence.attempt_status === "FAILED" && evidence.active_reset_order_status === null,
        activeOrderStatus: evidence.active_reset_order_status,
      }),
    });
  }

  async phases(userId: string, challengeId: string) {
    const ownership = await this.database.query<QueryResultRow>(
      "SELECT 1 FROM challenges WHERE id=$1 AND user_id=$2",
      [challengeId, userId],
    );
    if (ownership.rowCount !== 1) {
      throw challengeError("CHALLENGE_NOT_FOUND", "Challenge was not found");
    }
    const result = await this.database.query<PhaseRow>(
      `SELECT phase.id,phase.challenge_id,phase.phase_number,phase.profit_target_pct::text,
              phase.status,phase.created_at,phase.completed_at,attempt.id AS attempt_id,
              attempt.attempt_number,attempt.public_account_id,attempt.status AS attempt_status,
              attempt.started_at,attempt.deadline_at,attempt.completed_at AS attempt_completed_at,
              attempt.failed_at,attempt.failure_reason
         FROM challenge_phases phase
         LEFT JOIN LATERAL (
           SELECT * FROM challenge_phase_attempts candidate
            WHERE candidate.challenge_phase_id=phase.id
            ORDER BY candidate.attempt_number DESC LIMIT 1
         ) attempt ON true
        WHERE phase.challenge_id=$1 ORDER BY phase.phase_number`,
      [challengeId],
    );
    return Object.freeze(result.rows.map(phaseDto));
  }

  async phase(userId: string, phaseId: string) {
    const row = await this.phaseRow(userId, phaseId);
    const attempts = await this.database.query<
      {
        id: string;
        attempt_number: number;
        public_account_id: string;
        status: string;
        started_at: Date | null;
        deadline_at: Date | null;
        completed_at: Date | null;
        failed_at: Date | null;
        failure_reason: string | null;
      } & QueryResultRow
    >(
      `SELECT id,attempt_number,public_account_id,status,started_at,deadline_at,
              completed_at,failed_at,failure_reason
         FROM challenge_phase_attempts
        WHERE challenge_phase_id=$1 ORDER BY attempt_number`,
      [phaseId],
    );
    return Object.freeze({
      ...phaseDto(row),
      attempts: Object.freeze(
        attempts.rows.map((attempt) =>
          Object.freeze({
            id: attempt.id,
            attempt: attempt.attempt_number,
            displayId: attempt.public_account_id,
            status: attempt.status,
            startedAt: attempt.started_at?.toISOString() ?? null,
            deadlineAt: attempt.deadline_at?.toISOString() ?? null,
            completedAt: attempt.completed_at?.toISOString() ?? null,
            failedAt: attempt.failed_at?.toISOString() ?? null,
            failureReason: attempt.failure_reason,
          }),
        ),
      ),
    });
  }

  async progress(userId: string, phaseId: string) {
    await this.phaseRow(userId, phaseId);
    const result = await this.database.query<
      {
        attempt_id: string;
        public_account_id: string;
        attempt_status: string;
        challenge_status: string;
        phase_status: string;
        trading_account_id: string;
        trading_account_status: string;
        started_at: Date | null;
        deadline_at: Date | null;
        profit_target_pct: string;
        starting_balance: string;
        equity: string;
        total_net_profit: string | null;
        consistency_pct: string | null;
        scalping_pct: string | null;
        completion_hold: boolean | null;
        daily_reference: string | null;
        daily_floor: string | null;
        broker_trading_day: string | null;
        reference_source: string | null;
        drawdown_type: string | null;
        drawdown_reference: string | null;
        drawdown_floor: string | null;
        warning_count: number;
        terminal_breach_exists: boolean;
      } & QueryResultRow
    >(
      `SELECT attempt.id AS attempt_id,attempt.public_account_id,
              attempt.status AS attempt_status,challenge.status AS challenge_status,
              phase.status AS phase_status,account.id AS trading_account_id,
              account.status AS trading_account_status,attempt.started_at,attempt.deadline_at,
              phase.profit_target_pct::text,account.starting_balance::text,
              account.equity_snapshot::text AS equity,profit.total_net_profit::text,
              profit.consistency_pct::text,scalping.scalping_pct::text,scalping.completion_hold,
              daily.daily_reference::text,daily.daily_floor::text,
              daily.broker_trading_day::text,daily.reference_source,
              drawdown.drawdown_type,
              COALESCE(drawdown.highest_balance,drawdown.reference_balance)::text AS drawdown_reference,
              drawdown.current_floor::text AS drawdown_floor,
              (SELECT COUNT(*)::int FROM risk_warnings warning
                WHERE warning.trading_account_id=account.id) AS warning_count,
              EXISTS (SELECT 1 FROM risk_breaches breach
                WHERE breach.trading_account_id=account.id
                  AND breach.status IN ('CLAIMED','PROCESSING','FINALIZED')) AS terminal_breach_exists
         FROM challenge_phase_attempts attempt
         JOIN challenge_phases phase ON phase.id=attempt.challenge_phase_id
         JOIN challenges challenge ON challenge.id=phase.challenge_id
         JOIN trading_accounts account ON account.id=attempt.trading_account_id
         LEFT JOIN challenge_profit_aggregates profit ON profit.challenge_phase_attempt_id=attempt.id
         LEFT JOIN challenge_scalping_aggregates scalping ON scalping.challenge_phase_attempt_id=attempt.id
         LEFT JOIN LATERAL (
           SELECT * FROM daily_risk_states state
            WHERE state.trading_account_id=account.id
            ORDER BY state.broker_trading_day DESC LIMIT 1
         ) daily ON true
         LEFT JOIN drawdown_states drawdown ON drawdown.trading_account_id=account.id
        WHERE phase.id=$1
        ORDER BY attempt.attempt_number DESC LIMIT 1`,
      [phaseId],
    );
    const row = result.rows[0];
    if (row === undefined)
      throw challengeError("CHALLENGE_NOT_FOUND", "Challenge phase was not found");
    const totalNetProfit = row.total_net_profit ?? "0.00000000";
    const requiredProfit = decimalFromString(
      completionRequiredProfit(row.starting_balance, row.profit_target_pct),
    ).toFixed(8);
    const targetReached = decimalFromString(totalNetProfit).greaterThanOrEqualTo(requiredProfit);
    const equity = decimalFromString(row.equity);
    const limit = decimalFromString("20.00000000");
    const realizations = await this.database.query<
      { net_realized_pnl: string; executed_at: Date } & QueryResultRow
    >(
      `SELECT net_realized_pnl::text,executed_at
         FROM trade_executions
        WHERE trading_account_id=$1
          AND execution_type IN ('CLOSE','PARTIAL_CLOSE','SL','TP')
          AND net_realized_pnl IS NOT NULL
        ORDER BY executed_at,id`,
      [row.trading_account_id],
    );
    const qualifiedAt = qualifyingExecutionAt(
      realizations.rows.map((realization) => ({
        netRealizedPnl: realization.net_realized_pnl,
        executedAt: realization.executed_at,
      })),
      requiredProfit,
    );
    const completionPolicy =
      row.deadline_at === null
        ? null
        : evaluateChallengeCompletion({
            challengeStatus: row.challenge_status,
            phaseStatus: row.phase_status,
            attemptStatus: row.attempt_status,
            tradingAccountStatus: row.trading_account_status,
            startingBalance: row.starting_balance,
            profitTargetPct: row.profit_target_pct,
            totalNetProfit,
            consistencyPct: row.consistency_pct,
            scalpingPct: row.scalping_pct,
            terminalBreachExists: row.terminal_breach_exists,
            deadlineAt: row.deadline_at,
            qualifyingExecutionAt: qualifiedAt,
          });
    return Object.freeze({
      phaseId,
      attemptId: row.attempt_id,
      displayId: row.public_account_id,
      status: row.attempt_status,
      startedAt: row.started_at?.toISOString() ?? null,
      deadlineAt: row.deadline_at?.toISOString() ?? null,
      target: Object.freeze({
        requiredPercent: row.profit_target_pct,
        requiredNetProfit: requiredProfit,
        currentNetProfit: totalNetProfit,
        reached: targetReached,
      }),
      consistency: Object.freeze({
        currentPercent: row.consistency_pct,
        requiredMaximumPercent: "20.00000000",
        compliant:
          row.consistency_pct === null
            ? null
            : decimalFromString(row.consistency_pct).lessThanOrEqualTo(limit),
      }),
      scalping: Object.freeze({
        currentPercent: row.scalping_pct,
        requiredMaximumPercent: "20.00000000",
        completionHold: row.completion_hold ?? false,
      }),
      dailyLoss:
        row.daily_reference === null || row.daily_floor === null
          ? null
          : Object.freeze({
              reference: row.daily_reference,
              floor: row.daily_floor,
              equity: row.equity,
              remainingBuffer: equity.minus(decimalFromString(row.daily_floor)).toFixed(8),
              brokerDay: row.broker_trading_day,
              source: row.reference_source,
            }),
      maximumDrawdown:
        row.drawdown_reference === null || row.drawdown_floor === null
          ? null
          : Object.freeze({
              type: row.drawdown_type,
              reference: row.drawdown_reference,
              floor: row.drawdown_floor,
              equity: row.equity,
              remainingBuffer: equity.minus(decimalFromString(row.drawdown_floor)).toFixed(8),
            }),
      warnings: row.warning_count,
      completion: Object.freeze({
        targetReached,
        eligibleForAdminReview: completionPolicy?.type === "ELIGIBLE",
        holdReasons: Object.freeze([
          ...(row.completion_hold === true ? ["SCALPING_CONTRIBUTION_ABOVE_LIMIT"] : []),
          ...(row.consistency_pct !== null &&
          decimalFromString(row.consistency_pct).greaterThan(limit)
            ? ["CONSISTENCY_ABOVE_LIMIT"]
            : []),
        ]),
      }),
    });
  }

  private async phaseRow(userId: string, phaseId: string): Promise<PhaseRow> {
    const result = await this.database.query<PhaseRow>(
      `SELECT phase.id,phase.challenge_id,phase.phase_number,phase.profit_target_pct::text,
              phase.status,phase.created_at,phase.completed_at,attempt.id AS attempt_id,
              attempt.attempt_number,attempt.public_account_id,attempt.status AS attempt_status,
              attempt.started_at,attempt.deadline_at,attempt.completed_at AS attempt_completed_at,
              attempt.failed_at,attempt.failure_reason
         FROM challenge_phases phase
         JOIN challenges challenge ON challenge.id=phase.challenge_id
         LEFT JOIN LATERAL (
           SELECT * FROM challenge_phase_attempts candidate
            WHERE candidate.challenge_phase_id=phase.id
            ORDER BY candidate.attempt_number DESC LIMIT 1
         ) attempt ON true
        WHERE phase.id=$1 AND challenge.user_id=$2`,
      [phaseId, userId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw challengeError("CHALLENGE_NOT_FOUND", "Challenge phase was not found");
    }
    return row;
  }
}

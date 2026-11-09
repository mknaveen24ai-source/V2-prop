import type { JsonObject } from "@propfirm/contracts/api";
import {
  appendQualificationReconciliation,
  assertAccountRiskSettled,
  enforceLifecycleDeadlines,
  lockLifecycleAuthority,
  materializeEvaluationQualification,
  readDatabaseRiskNow,
  type DatabaseTransaction,
  type SubscriptionCoverage,
  type LockedAccountLifecycle,
} from "@propfirm/database";
import {
  buildChallengeEligibilitySnapshot,
  challengeError,
  completionConsistencyPct,
  evaluateEvaluationQualification,
  evaluateQualificationFinalization,
  evaluationRequiredProfit,
  type EquityEvidence,
} from "../domain/index.js";
import type {
  CompletionReviewRequestResult,
  RequestCompletionReviewPersistenceInput,
} from "../application/index.js";
import {
  lifecycleResult,
  loadLifecycle,
  toBigInt,
  transitionToPendingAdminReview,
  utcDayOf,
  versions,
  type LifecycleRow,
} from "./drizzle-challenge-lifecycle.persistence.js";

/**
 * PV-ROLLING-MODEL-002 Phase 6 (T08/T09): the lifecycle-mapped branch of `requestCompletionReview`.
 * One idempotent state machine per attempt (design 5.2). It runs only for an attempt whose trading
 * account has an `account_lifecycle_accounts` row; the legacy body in the lifecycle persistence is
 * untouched for every other account. Lock order: the account is discovered unlocked, then
 * `lockLifecycleAuthority` (account, lifecycle, subscription), then challenge, phase and attempt.
 */

interface EvidenceRow extends Record<string, unknown> {
  readonly starting_balance: string;
  readonly settled_balance: string;
  readonly equity: string;
  readonly rule_mode: string | null;
  readonly balance_version: string;
  readonly account_version_now: string;
  readonly daily_loss_percent: string | null;
  readonly snapshots_agree: boolean;
  readonly profit_target_pct: string;
  readonly total_net_profit: string;
  readonly highest_profitable_day: string;
  readonly consistency_pct: string | null;
  readonly profit_version: string | bigint;
  readonly scalping_realized_net_profit: string;
  readonly scalping_pct: string | null;
  readonly completion_hold: boolean;
  readonly consistency_limit_percent: string | null;
  readonly minimum_trading_days: number;
  readonly required_profitable_days: number;
  readonly required_green_days: number;
  readonly qualifying_day_percent: string | null;
  readonly required_profitable_weeks: number;
  readonly journey_minimum_trading_days: number;
  readonly special_rule_type: "NONE" | "PRECISION_SCORE" | "AXIS_IDEA_RISK";
  readonly purchased_rule_version_id: string | null;
  readonly purchased_rule_version: number | null;
  readonly purchased_duration_days: number | null;
  readonly model_rule_version_id: string | null;
  readonly trading_days: number;
  readonly profitable_days: number;
  readonly qualifying_days: number;
  readonly profitable_weeks: number;
  readonly journey_trading_days: number;
  readonly average_planned_risk_percent: string | null;
  readonly all_ideas_have_valid_stop_loss: boolean;
  readonly worst_day_percent: string | null;
  readonly precision_average_planned_risk_percent: string | null;
  readonly precision_max_best_day_percent: string | null;
  readonly precision_max_single_day_loss_percent: string | null;
  readonly scalping_version: string | bigint;
  readonly broker_trading_day: string | null;
  readonly daily_reference: string | null;
  readonly daily_floor: string | null;
  readonly highest_balance: string | null;
  readonly trailing_floor: string | null;
  readonly drawdown_version: string | bigint | null;
  readonly news_warning_count: string;
  readonly news_violation_count: string;
  readonly terminal_breach_count: string;
  readonly open_position_count: string;
  readonly pending_order_count: string;
}

interface QualificationRow extends Record<string, unknown> {
  readonly id: string;
  readonly provenance_sha256: string;
  readonly realized_balance: string;
  readonly execution_watermark_id: string;
  readonly execution_watermark_at: string;
  readonly status:
    "QUALIFIED_PENDING_LIQUIDATION" | "RECONCILED" | "REVIEW_REQUIRED" | "RISK_BLOCKED";
  readonly reason_code: string | null;
  readonly intent_id: string;
  readonly intent_state: string;
}

interface WitnessRow extends Record<string, unknown> {
  readonly equity: string;
  readonly quotes: readonly unknown[];
  readonly schedules: readonly unknown[];
  readonly position_versions: readonly { readonly id: string; readonly version: string }[];
  readonly sequence: string;
  readonly observed_at: string;
  readonly valid_until: string;
}

interface ProofRow extends Record<string, unknown> {
  readonly id: string;
  readonly completion_proof: {
    readonly kind?: unknown;
    readonly attempts?: unknown;
  } | null;
}

interface ExecutionRow extends Record<string, unknown> {
  readonly id: string;
  readonly net_realized_pnl: string | null;
  readonly close_reason: string | null;
}

interface ReviewRequestRow extends Record<string, unknown> {
  readonly eligibility_snapshot: JsonObject;
}

const EVIDENCE_SQL = `SELECT t.starting_balance, t.balance AS settled_balance, t.equity_snapshot AS equity,
                t.rule_snapshot->>'dailyReferenceMode' AS rule_mode,
                t.balance_version::text AS balance_version, t.version::text AS account_version_now,
                rv.daily_loss_percent::text AS daily_loss_percent,
                (t.equity_snapshot = t.balance AND t.floating_pnl_snapshot = 0
                  AND t.used_margin_snapshot = 0) AS snapshots_agree,
                p.profit_target_pct, pa.total_net_profit, pa.highest_profitable_day,
                pa.consistency_pct, pa.version AS profit_version,
                sa.scalping_realized_net_profit, sa.scalping_pct, sa.completion_hold,
                sa.version AS scalping_version,
                CASE WHEN c.model_rule_version_id IS NULL THEN NULLIF(p.rule_snapshot->>'consistencyPercent','')
                     ELSE rv.consistency_percent::text END AS consistency_limit_percent,
                COALESCE(pr.minimum_trading_days,0) AS minimum_trading_days,
                COALESCE(pr.required_profitable_days,0) AS required_profitable_days,
                COALESCE(pr.required_green_days,0) AS required_green_days,
                pr.qualifying_day_percent::text,
                COALESCE(pr.required_profitable_weeks,0) AS required_profitable_weeks,
                COALESCE(rv.journey_minimum_trading_days,0) AS journey_minimum_trading_days,
                COALESCE(rv.special_rule_type,'NONE') AS special_rule_type,
                rv.id AS purchased_rule_version_id,
                rv.rule_version AS purchased_rule_version,rv.duration_days AS purchased_duration_days,
                c.model_rule_version_id,
                rv.precision_average_planned_risk_percent::text,
                rv.precision_max_best_day_percent::text,
                rv.precision_max_single_day_loss_percent::text,
                (SELECT COUNT(*)::int FROM challenge_daily_profit dp
                  WHERE dp.challenge_phase_attempt_id=a.id) AS trading_days,
                (SELECT COUNT(*)::int FROM challenge_daily_profit dp
                  WHERE dp.challenge_phase_attempt_id=a.id AND dp.realized_net_pnl>0) AS profitable_days,
                (SELECT COUNT(*)::int FROM challenge_daily_profit dp
                  WHERE dp.challenge_phase_attempt_id=a.id
                    AND pr.qualifying_day_percent IS NOT NULL
                    AND dp.realized_net_pnl >= t.starting_balance*pr.qualifying_day_percent/100) AS qualifying_days,
                (SELECT COUNT(*)::int FROM (
                   SELECT date_trunc('week',dp.broker_trading_day::timestamp)
                     FROM challenge_daily_profit dp
                    WHERE dp.challenge_phase_attempt_id=a.id
                    GROUP BY date_trunc('week',dp.broker_trading_day::timestamp)
                   HAVING pr.qualifying_week_percent IS NOT NULL
                      AND SUM(dp.realized_net_pnl)>=t.starting_balance*pr.qualifying_week_percent/100
                 ) weeks) AS profitable_weeks,
                (SELECT COUNT(DISTINCT jdp.broker_trading_day)::int
                   FROM challenge_phases jp
                   JOIN challenge_phase_attempts ja ON ja.challenge_phase_id=jp.id
                   JOIN challenge_daily_profit jdp ON jdp.challenge_phase_attempt_id=ja.id
                  WHERE jp.challenge_id=p.challenge_id) AS journey_trading_days,
                (SELECT AVG(idea.planned_risk_percent)::text FROM challenge_trading_ideas idea
                  WHERE idea.challenge_phase_attempt_id=a.id) AS average_planned_risk_percent,
                COALESCE((SELECT BOOL_AND(idea.valid_stop_loss) FROM challenge_trading_ideas idea
                  WHERE idea.challenge_phase_attempt_id=a.id),false) AS all_ideas_have_valid_stop_loss,
                (SELECT (MIN(dp.realized_net_pnl)/t.starting_balance*100)::text
                   FROM challenge_daily_profit dp
                  WHERE dp.challenge_phase_attempt_id=a.id) AS worst_day_percent,
                dr.broker_trading_day::text AS broker_trading_day,
                dr.daily_reference, dr.daily_floor,
                dd.highest_balance, dd.current_floor AS trailing_floor,
                dd.version AS drawdown_version,
                (SELECT COUNT(*)::text FROM risk_warnings rw
                  WHERE rw.trading_account_id = t.id
                    AND rw.warning_type = 'NEWS_RESTRICTION_WARNING') AS news_warning_count,
                (SELECT COUNT(*)::text FROM news_rule_events ne
                  WHERE ne.trading_account_id = t.id) AS news_violation_count,
                (SELECT COUNT(*)::text FROM risk_breaches rb
                  WHERE rb.trading_account_id = t.id
                    AND rb.status IN ('CLAIMED', 'PROCESSING', 'FINALIZED')) AS terminal_breach_count,
                (SELECT COUNT(*)::text FROM positions pos
                  WHERE pos.trading_account_id = t.id AND pos.status <> 'CLOSED') AS open_position_count,
                (SELECT COUNT(*)::text FROM orders o
                  WHERE o.trading_account_id = t.id AND o.status IN ('PENDING','ACCEPTED','TRIGGERED')) AS pending_order_count
           FROM challenge_phase_attempts a
           JOIN challenge_phases p ON p.id = a.challenge_phase_id
           JOIN challenges c ON c.id=p.challenge_id
           JOIN trading_accounts t ON t.id = a.trading_account_id
           LEFT JOIN challenge_model_rule_versions rv
             ON rv.id=c.model_rule_version_id AND rv.model_id=c.challenge_model_id
           LEFT JOIN challenge_model_phase_rules pr ON pr.rule_version_id=rv.id AND pr.phase_number=p.phase_number
           JOIN challenge_profit_aggregates pa ON pa.challenge_phase_attempt_id = a.id
           JOIN challenge_scalping_aggregates sa ON sa.challenge_phase_attempt_id = a.id
           LEFT JOIN LATERAL (
             SELECT broker_trading_day, daily_reference, daily_floor
               FROM daily_risk_states
              WHERE trading_account_id = t.id
              ORDER BY broker_trading_day DESC LIMIT 1
           ) dr ON true
           LEFT JOIN drawdown_states dd
             ON dd.trading_account_id = t.id AND dd.drawdown_type = 'TRAILING_BALANCE'
          WHERE a.id = $1`;

function evidenceIncomplete(message: string): Error {
  return challengeError("CHALLENGE_COMPLETION_EVIDENCE_INCOMPLETE", message);
}

function dateFromInstantText(text: string): Date {
  return new Date(`${text.slice(0, 23)}Z`);
}

async function loadEvidence(
  transaction: DatabaseTransaction,
  attemptId: string,
): Promise<EvidenceRow> {
  const result = await transaction.query<EvidenceRow>(EVIDENCE_SQL, [attemptId]);
  const evidence = result.rows[0];
  if (evidence === undefined)
    throw challengeError("STATE_CONFLICT", "Challenge completion projections are incomplete");
  return evidence;
}

function qualificationInput(ev: EvidenceRow) {
  return {
    consistencyLimitPercent: ev.consistency_limit_percent,
    tradingDays: ev.trading_days,
    profitableDays: ev.profitable_days,
    greenDays: ev.qualifying_days,
    qualifyingDays: ev.qualifying_days,
    profitableWeeks: ev.profitable_weeks,
    journeyTradingDays: ev.journey_trading_days,
    minimumTradingDays: ev.minimum_trading_days,
    requiredProfitableDays: ev.required_profitable_days,
    requiredGreenDays: ev.required_green_days,
    qualifyingDayPercent: ev.qualifying_day_percent,
    requiredProfitableWeeks: ev.required_profitable_weeks,
    journeyMinimumTradingDays: ev.journey_minimum_trading_days,
    specialRuleType: ev.special_rule_type,
    averagePlannedRiskPercent: ev.average_planned_risk_percent,
    allIdeasHaveValidStopLoss: ev.all_ideas_have_valid_stop_loss,
    worstDayPercent: ev.worst_day_percent,
    precisionAveragePlannedRiskPercentLimit: ev.precision_average_planned_risk_percent,
    precisionMaxBestDayPercent: ev.precision_max_best_day_percent,
    precisionMaxSingleDayLossPercent: ev.precision_max_single_day_loss_percent,
  };
}

function currentDayFloors(ev: EvidenceRow, today: string) {
  return ev.broker_trading_day === today && ev.daily_floor !== null && ev.trailing_floor !== null
    ? { dailyFloor: ev.daily_floor, trailingFloor: ev.trailing_floor }
    : null;
}

function consistencyOf(ev: EvidenceRow): string | null {
  return ev.consistency_pct === null
    ? null
    : completionConsistencyPct(ev.highest_profitable_day, ev.total_net_profit);
}

export async function requestMappedCompletionReview(
  transaction: DatabaseTransaction,
  input: RequestCompletionReviewPersistenceInput,
): Promise<CompletionReviewRequestResult | null> {
  // Discovery is unlocked; the canonical lock order starts at the lifecycle authority.
  const discovered = await transaction.query<
    { trading_account_id: string } & Record<string, unknown>
  >(
    `SELECT a.trading_account_id FROM challenge_phase_attempts a
       JOIN account_lifecycle_accounts m ON m.trading_account_id = a.trading_account_id
      WHERE a.id = $1`,
    [input.attemptId],
  );
  const accountId = discovered.rows[0]?.trading_account_id;
  if (accountId === undefined) return null;
  const authority = await lockLifecycleAuthority(
    transaction,
    { by: "account", tradingAccountId: accountId },
    { subscription: true },
  );
  if (authority === null)
    throw challengeError("STATE_CONFLICT", "Account lifecycle authority is unavailable");
  const row = await loadLifecycle(transaction, input.attemptId, true);

  const existing = await transaction.query<ReviewRequestRow>(
    `SELECT eligibility_snapshot FROM challenge_review_requests
      WHERE challenge_phase_attempt_id = $1`,
    [input.attemptId],
  );
  const replay = existing.rows[0];
  if (replay !== undefined) {
    return {
      type: "REPLAYED",
      lifecycle: lifecycleResult(row),
      eligibilitySnapshot: replay.eligibility_snapshot,
    };
  }

  const now = await readDatabaseRiskNow(transaction);
  const qualification = (
    await transaction.query<QualificationRow>(
      `SELECT q.id, q.provenance_sha256, q.realized_balance::text,
              to_char(q.execution_watermark_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS execution_watermark_at,
              q.execution_watermark_execution_id AS execution_watermark_id,
              r.status, r.reason_code, r.liquidation_intent_id AS intent_id, i.state AS intent_state
         FROM evaluation_qualifications q
         JOIN LATERAL (SELECT status, reason_code, liquidation_intent_id
                         FROM evaluation_qualification_reconciliations
                        WHERE qualification_id = q.id ORDER BY sequence DESC LIMIT 1) r ON true
         JOIN account_liquidation_intents i ON i.id = r.liquidation_intent_id
        WHERE q.challenge_phase_attempt_id = $1`,
      [input.attemptId],
    )
  ).rows[0];

  // Global transition contract C and D15: clocks continue during liquidation. Commit due
  // terminality before returning the refusal, even when the deadline worker has not run yet.
  const deadline = await enforceLifecycleDeadlines(transaction, authority.lifecycle, {
    coverage: authority.coverage,
  });
  if (deadline.kind === "TERMINAL_COMMITTED" || deadline.kind === "ALREADY_TERMINAL") {
    if (qualification?.status === "QUALIFIED_PENDING_LIQUIDATION") {
      await appendQualificationReconciliation(transaction, authority.lifecycle, {
        qualificationId: qualification.id,
        status: "RISK_BLOCKED",
        reasonCode: "LIFECYCLE_TERMINAL",
      });
    }
    return { type: "RISK_BLOCKED", reasons: ["LIFECYCLE_TERMINAL"] };
  }
  await assertAccountRiskSettled(transaction, row.trading_account_id);
  if (qualification === undefined)
    return qualify(transaction, input, row, authority.lifecycle, authority.coverage, now);
  return finalize(transaction, input, row, authority.lifecycle, qualification, now);
}

async function qualify(
  transaction: DatabaseTransaction,
  input: RequestCompletionReviewPersistenceInput,
  row: LifecycleRow,
  lifecycle: LockedAccountLifecycle,
  coverage: SubscriptionCoverage,
  now: { readonly text: string; readonly date: Date },
): Promise<CompletionReviewRequestResult> {
  const ev = await loadEvidence(transaction, input.attemptId);
  if (ev.model_rule_version_id !== null && ev.purchased_rule_version_id === null)
    throw challengeError("STATE_CONFLICT", "Purchased challenge rule is unavailable");
  const flat = BigInt(ev.open_position_count) === 0n && BigInt(ev.pending_order_count) === 0n;
  let equity: string | null = null;
  let equityEvidence: EquityEvidence = "UNAVAILABLE";
  let provenance: {
    quotes: readonly unknown[];
    schedules: readonly unknown[];
    safetyGates: Record<string, unknown>;
  } = { quotes: [], schedules: [], safetyGates: { flat: true } };
  if (flat) {
    equity = ev.settled_balance;
    equityEvidence = "FLAT";
  } else {
    const witness = (
      await transaction.query<WitnessRow>(
        `SELECT w.equity::text, w.quotes, w.schedules, w.position_versions, w.sequence::text,
                to_char(w.observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at,
                to_char(w.valid_until AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS valid_until
           FROM evaluation_equity_witnesses w
          WHERE w.challenge_phase_attempt_id = $1 AND w.balance_version = $2::bigint
            AND w.account_version = $3::bigint AND w.valid_until > $4::timestamptz
            AND w.position_versions = COALESCE((
              SELECT jsonb_agg(jsonb_build_object('id', pos.id, 'version', pos.version::text) ORDER BY pos.id)
                FROM positions pos WHERE pos.trading_account_id=w.trading_account_id
                  AND pos.status IN ('OPEN','CLOSING')
            ), '[]'::jsonb)`,
        [input.attemptId, ev.balance_version, ev.account_version_now, now.text],
      )
    ).rows[0];
    if (witness !== undefined) {
      equity = witness.equity;
      equityEvidence = "WITNESS";
      provenance = {
        quotes: witness.quotes,
        schedules: witness.schedules,
        safetyGates: {
          flat: false,
          witnessSequence: witness.sequence,
          positionVersions: witness.position_versions,
          observedAt: witness.observed_at,
          validUntil: witness.valid_until,
        },
      };
    }
  }
  const decision = evaluateEvaluationQualification({
    challengeStatus: row.challenge_status,
    phaseStatus: row.phase_status,
    attemptStatus: row.attempt_status,
    tradingAccountStatus: row.trading_account_status,
    lifecycleState: lifecycle.state,
    coverageActive:
      coverage.kind === "RESOLVED" &&
      coverage.paidThroughText !== null &&
      coverage.paidThroughText > now.text,
    ruleMode: ev.rule_mode,
    startingBalance: ev.starting_balance,
    profitTargetPct: ev.profit_target_pct,
    realizedBalance: ev.settled_balance,
    equity,
    equityEvidence,
    totalNetProfit: ev.total_net_profit,
    consistencyPct: consistencyOf(ev),
    qualification: qualificationInput(ev),
    terminalBreachExists: BigInt(ev.terminal_breach_count) > 0n,
    riskFloors: currentDayFloors(ev, utcDayOf(now.date)),
  });
  if (decision.type === "NOT_QUALIFIED") return { type: "NOT_ELIGIBLE", reasons: decision.reasons };
  if (decision.type === "DEFERRED")
    throw evidenceIncomplete(`Qualification is deferred: ${decision.reason}`);
  if (
    equity === null ||
    ev.model_rule_version_id === null ||
    ev.consistency_limit_percent === null ||
    ev.daily_loss_percent === null
  )
    throw evidenceIncomplete("Qualification evidence is incomplete");
  const outcome = await materializeEvaluationQualification(transaction, lifecycle, {
    attemptId: input.attemptId,
    modelRuleVersionId: ev.model_rule_version_id,
    profitTargetPct: ev.profit_target_pct,
    targetBalance: decision.targetBalance,
    equity,
    netRealizedProfit: ev.total_net_profit,
    highestProfitableDayProfit: ev.highest_profitable_day,
    consistencyLimitPct: ev.consistency_limit_percent,
    dailyLossPct: ev.daily_loss_percent,
    provenance: { ...provenance, equityEvidence, evaluatedAt: now.text },
  });
  return { type: "QUALIFIED", qualificationId: outcome.qualificationId };
}

/**
 * The Phase 6 reconciliation proof, shared by the Worker finalization and the Admin REVIEW_REQUIRED
 * resolution (design 5.2): one function, one set of rules. It reads durable evidence only and never
 * writes; the caller appends the outcome under its own locks.
 */
async function proveQualificationFinalization(
  transaction: DatabaseTransaction,
  row: LifecycleRow,
  qualification: QualificationRow,
  ev: EvidenceRow,
  now: { readonly text: string; readonly date: Date },
) {
  const floors = currentDayFloors(ev, utcDayOf(now.date));
  if (floors === null)
    throw evidenceIncomplete("Current-day risk floors are unavailable; finalization is deferred");
  const proofs = (
    await transaction.query<ProofRow>(
      `SELECT i.id, i.completion_proof
         FROM account_liquidation_intents i
         JOIN evaluation_qualifications q ON q.id = $1
        WHERE i.trading_account_id = q.trading_account_id AND i.state = 'RECONCILED'
          AND (i.id = $2 OR i.reconciled_at >= q.qualified_at)
        ORDER BY i.required_at, i.id`,
      [qualification.id, qualification.intent_id],
    )
  ).rows;
  const executions = (
    await transaction.query<ExecutionRow>(
      `SELECT id, net_realized_pnl::text, close_reason FROM trade_executions
        WHERE trading_account_id = $1 AND (executed_at, id) > ($2::timestamptz, $3::uuid)
        ORDER BY executed_at, id`,
      [
        row.trading_account_id,
        qualification.execution_watermark_at,
        qualification.execution_watermark_id,
      ],
    )
  ).rows;
  const decision = evaluateQualificationFinalization({
    intentState: qualification.intent_state,
    openPositionCount: ev.open_position_count,
    workingOrderCount: ev.pending_order_count,
    preLiquidationBalance: qualification.realized_balance,
    postLiquidationBalance: ev.settled_balance,
    postEquity: ev.settled_balance,
    floors,
    recordedBreach: BigInt(ev.terminal_breach_count) > 0n,
    proofs: proofs.map((proof) => {
      const attempts = proof.completion_proof?.attempts;
      const valid =
        proof.completion_proof?.kind === "ACCOUNT_LIQUIDATION_RECONCILIATION_PROOF" &&
        Array.isArray(attempts);
      return {
        intentId: proof.id,
        proofValid: valid,
        attempts: valid
          ? (attempts as readonly { outcome?: unknown; tradeExecutionId?: unknown }[]).map(
              (attempt) => ({
                outcome: String(attempt.outcome),
                tradeExecutionId:
                  typeof attempt.tradeExecutionId === "string" ? attempt.tradeExecutionId : null,
              }),
            )
          : [],
      };
    }),
    executionsSinceQualification: executions.map((execution) => ({
      id: execution.id,
      netRealizedPnl: execution.net_realized_pnl,
      closeReason: execution.close_reason,
    })),
    accountSnapshotsAgree: ev.snapshots_agree,
  });
  return decision;
}

async function finalize(
  transaction: DatabaseTransaction,
  input: RequestCompletionReviewPersistenceInput,
  row: LifecycleRow,
  lifecycle: LockedAccountLifecycle,
  qualification: QualificationRow,
  now: { readonly text: string; readonly date: Date },
): Promise<CompletionReviewRequestResult> {
  if (qualification.status === "REVIEW_REQUIRED")
    return { type: "REVIEW_REQUIRED", reason: qualification.reason_code ?? "REVIEW_REQUIRED" };
  if (qualification.status === "RISK_BLOCKED")
    return { type: "RISK_BLOCKED", reasons: [qualification.reason_code ?? "RISK_BLOCKED"] };
  if (qualification.intent_state !== "RECONCILED") return { type: "LIQUIDATION_PENDING" };
  if (row.attempt_status !== "ACTIVE")
    return { type: "NOT_ELIGIBLE", reasons: ["ATTEMPT_NOT_ACTIVE"] };

  const ev = await loadEvidence(transaction, input.attemptId);
  if (qualification.status === "QUALIFIED_PENDING_LIQUIDATION") {
    const decision = await proveQualificationFinalization(transaction, row, qualification, ev, now);
    if (decision.type === "LIQUIDATION_PENDING") return { type: "LIQUIDATION_PENDING" };
    if (decision.type === "RISK_BLOCKED") {
      await appendQualificationReconciliation(transaction, lifecycle, {
        qualificationId: qualification.id,
        status: "RISK_BLOCKED",
        reasonCode: decision.reasons[0] ?? "RISK_BLOCKED",
      });
      return { type: "RISK_BLOCKED", reasons: decision.reasons };
    }
    if (decision.type === "REVIEW_REQUIRED") {
      await appendQualificationReconciliation(transaction, lifecycle, {
        qualificationId: qualification.id,
        status: "REVIEW_REQUIRED",
        reasonCode: decision.reason,
      });
      return { type: "REVIEW_REQUIRED", reason: decision.reason };
    }
    await appendQualificationReconciliation(transaction, lifecycle, {
      qualificationId: qualification.id,
      status: "RECONCILED",
      preLiquidationBalance: qualification.realized_balance,
      postLiquidationBalance: ev.settled_balance,
      attributionEvidence: decision.attribution as unknown as Record<string, unknown>,
    });
  }

  // RECONCILED and no review request: the existing Admin review (flatness is enforced here).
  if (BigInt(ev.open_position_count) !== 0n || BigInt(ev.pending_order_count) !== 0n)
    return { type: "NOT_ELIGIBLE", reasons: ["OPEN_POSITIONS_REMAIN"] };
  const startedAt =
    row.started_at ??
    (lifecycle.activatedAtText === null ? null : dateFromInstantText(lifecycle.activatedAtText));
  if (startedAt === null)
    return { type: "NOT_ELIGIBLE", reasons: ["EVALUATION_CLOCK_NOT_STARTED"] };
  const sourceVersions = versions(row);
  const snapshot = buildChallengeEligibilitySnapshot({
    challengeId: row.challenge_id,
    phaseId: row.phase_id,
    attemptId: row.attempt_id,
    tradingAccountId: row.trading_account_id,
    publicAccountId: row.public_account_id,
    challengeType: row.challenge_type,
    phaseNumber: row.phase_number,
    attemptNumber: row.attempt_number,
    ruleSnapshotVersion: row.rule_snapshot_version,
    ...(ev.purchased_rule_version_id === null || ev.purchased_rule_version === null
      ? {}
      : {
          purchasedRule: {
            ruleVersionId: ev.purchased_rule_version_id,
            ruleVersion: ev.purchased_rule_version,
            durationDays: ev.purchased_duration_days,
          },
        }),
    startingBalance: ev.starting_balance,
    settledBalance: ev.settled_balance,
    equity: ev.settled_balance,
    totalNetProfit: ev.total_net_profit,
    profitTargetPct: ev.profit_target_pct,
    requiredProfit: evaluationRequiredProfit(ev.starting_balance, ev.profit_target_pct),
    brokerTradingDay: ev.broker_trading_day,
    highestProfitableDay: ev.highest_profitable_day,
    consistencyPct: consistencyOf(ev),
    scalpingRealizedNetProfit: ev.scalping_realized_net_profit,
    scalpingPct: ev.scalping_pct,
    scalpingCompletionHold: ev.completion_hold,
    dailyReference: ev.daily_reference,
    dailyFloor: ev.daily_floor,
    highestBalance: ev.highest_balance,
    trailingFloor: ev.trailing_floor,
    newsWarningCount: ev.news_warning_count,
    newsViolationCount: ev.news_violation_count,
    terminalBreachExists: BigInt(ev.terminal_breach_count) > 0n,
    openPositionCount: ev.open_position_count,
    pendingOrderCount: ev.pending_order_count,
    startedAt,
    deadlineAt: row.deadline_at,
    // Target attainment is read from the immutable qualification, not recomputed (D15).
    qualifyingExecutionAt: dateFromInstantText(qualification.execution_watermark_at),
    evaluatedAt: input.evaluatedAt,
    qualification: {
      id: qualification.id,
      status: "RECONCILED",
      snapshotSha256: qualification.provenance_sha256,
    },
    sourceVersions: {
      challenge: sourceVersions.challenge,
      attempt: sourceVersions.attempt,
      account: sourceVersions.account,
      profitAggregate: toBigInt(ev.profit_version),
      scalpingAggregate: toBigInt(ev.scalping_version),
      drawdown: ev.drawdown_version === null ? null : toBigInt(ev.drawdown_version),
    },
  });
  const lifecycleAfter = await transitionToPendingAdminReview(
    transaction,
    row,
    snapshot,
    input.evaluatedAt,
  );
  return { type: "REQUESTED", lifecycle: lifecycleAfter, eligibilitySnapshot: snapshot };
}

// ---------------------------------------------------------------------------------------------
// Phase 8 (design 5.2): Admin resolution of a REVIEW_REQUIRED qualification
// ---------------------------------------------------------------------------------------------

export interface ResolveQualificationInput {
  readonly attemptId: string;
  readonly qualificationId: string;
  readonly expectedLifecycleVersion: string;
  readonly expectedReconciliationSequence: number;
}

export interface QualificationResolution {
  readonly qualificationId: string;
  readonly attemptId: string;
  /** False when the proof still cannot be reconstructed; the row is unchanged. */
  readonly appended: boolean;
  readonly status:
    "QUALIFIED_PENDING_LIQUIDATION" | "RECONCILED" | "REVIEW_REQUIRED" | "RISK_BLOCKED";
  readonly sequence: number;
  readonly reasonCode: string | null;
  readonly preLiquidationBalance: string | null;
  readonly postLiquidationBalance: string | null;
  readonly lifecycleVersion: string;
  readonly recordedAt: string;
  readonly investigationPath: string | null;
}

interface ResolveRow extends QualificationRow {
  readonly sequence: number;
}

/**
 * Re-runs the Phase 6 proof (`proveQualificationFinalization`, the same function the Worker uses)
 * for a REVIEW_REQUIRED qualification and appends exactly one new reconciliation row when the proof
 * now holds or an active breach is found. It never updates a prior row, never edits money, targets
 * or liquidation facts, never approves, advances or grants Funded, and has no manual bypass: when
 * the proof cannot be reconstructed it returns `appended: false` with an investigation link.
 * Caller owns the transaction, idempotency and audit; the lock order is the Worker's (lifecycle
 * authority, then challenge, phase and attempt).
 */
export async function resolveQualificationReview(
  transaction: DatabaseTransaction,
  input: ResolveQualificationInput,
): Promise<QualificationResolution> {
  const discovered = await transaction.query<
    { trading_account_id: string } & Record<string, unknown>
  >(
    `SELECT a.trading_account_id FROM challenge_phase_attempts a
       JOIN account_lifecycle_accounts m ON m.trading_account_id = a.trading_account_id
      WHERE a.id = $1`,
    [input.attemptId],
  );
  const accountId = discovered.rows[0]?.trading_account_id;
  if (accountId === undefined)
    throw challengeError("CHALLENGE_QUALIFICATION_NOT_FOUND", "Qualification was not found");
  const authority = await lockLifecycleAuthority(
    transaction,
    { by: "account", tradingAccountId: accountId },
    { subscription: true },
  );
  if (authority === null)
    throw challengeError("STATE_CONFLICT", "Account lifecycle authority is unavailable");
  const lifecycle = authority.lifecycle;
  if (lifecycle.version.toString() !== input.expectedLifecycleVersion)
    throw challengeError("STATE_CONFLICT", "Lifecycle version changed; refresh and review again");
  const row = await loadLifecycle(transaction, input.attemptId, true);
  const qualification = (
    await transaction.query<ResolveRow>(
      `SELECT q.id, q.provenance_sha256, q.realized_balance::text,
              to_char(q.execution_watermark_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS execution_watermark_at,
              q.execution_watermark_execution_id AS execution_watermark_id,
              r.status, r.reason_code, r.sequence, r.liquidation_intent_id AS intent_id,
              i.state AS intent_state
         FROM evaluation_qualifications q
         JOIN LATERAL (SELECT status, reason_code, sequence, liquidation_intent_id
                         FROM evaluation_qualification_reconciliations
                        WHERE qualification_id = q.id ORDER BY sequence DESC LIMIT 1) r ON true
         JOIN account_liquidation_intents i ON i.id = r.liquidation_intent_id
        WHERE q.challenge_phase_attempt_id = $1 AND q.id = $2`,
      [input.attemptId, input.qualificationId],
    )
  ).rows[0];
  if (qualification === undefined)
    throw challengeError("CHALLENGE_QUALIFICATION_NOT_FOUND", "Qualification was not found");
  if (qualification.sequence !== input.expectedReconciliationSequence)
    throw challengeError(
      "STATE_CONFLICT",
      "Reconciliation sequence changed; refresh and review again",
    );
  if (qualification.status !== "REVIEW_REQUIRED")
    throw challengeError(
      "CHALLENGE_QUALIFICATION_NOT_REVIEW_REQUIRED",
      `Only a REVIEW_REQUIRED qualification can be resolved; received ${qualification.status}`,
    );

  const owner = (
    await transaction.query<{ user_id: string } & Record<string, unknown>>(
      "SELECT user_id FROM challenges WHERE id = $1",
      [row.challenge_id],
    )
  ).rows[0];
  const investigationPath = `/traders/${owner?.user_id ?? ""}/evaluations/${row.challenge_id}/phases/${row.phase_number}/attempts/${row.attempt_id}`;
  const snapshot = async (
    appended: boolean,
    reasonOverride?: string | null,
  ): Promise<QualificationResolution> => {
    const latest = (
      await transaction.query<
        {
          status: QualificationResolution["status"];
          sequence: number;
          reason_code: string | null;
          pre: string | null;
          post: string | null;
          recorded_at: Date;
          version: string;
        } & Record<string, unknown>
      >(
        `SELECT r.status, r.sequence, r.reason_code, r.pre_liquidation_balance::text AS pre,
                r.post_liquidation_balance::text AS post, r.recorded_at, l.version::text AS version
           FROM evaluation_qualification_reconciliations r
           JOIN evaluation_qualifications q ON q.id = r.qualification_id
           JOIN account_lifecycles l ON l.id = q.lifecycle_id
          WHERE r.qualification_id = $1 ORDER BY r.sequence DESC LIMIT 1`,
        [input.qualificationId],
      )
    ).rows[0]!;
    return {
      qualificationId: input.qualificationId,
      attemptId: input.attemptId,
      appended,
      status: latest.status,
      sequence: latest.sequence,
      reasonCode: reasonOverride === undefined ? latest.reason_code : reasonOverride,
      preLiquidationBalance: latest.pre,
      postLiquidationBalance: latest.post,
      lifecycleVersion: latest.version,
      recordedAt: latest.recorded_at.toISOString(),
      investigationPath: appended && latest.status === "RECONCILED" ? null : investigationPath,
    };
  };

  // Liquidation still running: nothing to prove yet, nothing appended.
  if (qualification.intent_state !== "RECONCILED") return snapshot(false);
  const now = await readDatabaseRiskNow(transaction);
  const deadline = await enforceLifecycleDeadlines(transaction, lifecycle, {
    coverage: authority.coverage,
  });
  if (deadline.kind === "TERMINAL_COMMITTED" || deadline.kind === "ALREADY_TERMINAL") {
    await appendQualificationReconciliation(transaction, lifecycle, {
      qualificationId: qualification.id,
      status: "RISK_BLOCKED",
      reasonCode: "LIFECYCLE_TERMINAL",
    });
    return snapshot(true);
  }
  await assertAccountRiskSettled(transaction, row.trading_account_id);
  const ev = await loadEvidence(transaction, input.attemptId);
  const decision = await proveQualificationFinalization(transaction, row, qualification, ev, now);
  if (decision.type === "LIQUIDATION_PENDING") return snapshot(false);
  if (decision.type === "REVIEW_REQUIRED") return snapshot(false, decision.reason);
  if (decision.type === "RISK_BLOCKED") {
    await appendQualificationReconciliation(transaction, lifecycle, {
      qualificationId: qualification.id,
      status: "RISK_BLOCKED",
      reasonCode: decision.reasons[0] ?? "RISK_BLOCKED",
    });
    return snapshot(true);
  }
  await appendQualificationReconciliation(transaction, lifecycle, {
    qualificationId: qualification.id,
    status: "RECONCILED",
    preLiquidationBalance: qualification.realized_balance,
    postLiquidationBalance: ev.settled_balance,
    attributionEvidence: decision.attribution as unknown as Record<string, unknown>,
  });
  return snapshot(true);
}

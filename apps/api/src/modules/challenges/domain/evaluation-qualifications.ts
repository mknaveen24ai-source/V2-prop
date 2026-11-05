import { challengeFloorBreach } from "@propfirm/shared/challenge-outcome";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import {
  qualificationReasons,
  type ChallengeQualificationInput,
} from "./challenge-qualification.js";
import type { ChallengeRiskFloors } from "./completion-policy.js";

/**
 * PV-ROLLING-MODEL-002 Phase 6 (T08/T09). Pure policy: no I/O, no clock, no floating point.
 * Spec 4.4/12.1: a lifecycle-mapped evaluation qualifies the instant realized balance AND
 * provenance-backed equity are both at or above the target; flatness is enforced only at
 * finalization (after the Phase 4 liquidation duty reconciles).
 */

export const EVALUATION_EQUITY_MODE = "EOD_EQUITY" as const;
const ROUND_HALF_UP = 4;

export type EquityEvidence = "FLAT" | "WITNESS" | "UNAVAILABLE";

export interface EvaluationQualificationInput {
  readonly challengeStatus: string;
  readonly phaseStatus: string;
  readonly attemptStatus: string;
  readonly tradingAccountStatus: string;
  readonly lifecycleState: string;
  /** Canonical paid coverage is active now (`paid_through > database now`). */
  readonly coverageActive: boolean;
  /** `rule_snapshot->>'dailyReferenceMode'` of the account. */
  readonly ruleMode: string | null;
  readonly startingBalance: string;
  readonly profitTargetPct: string;
  readonly realizedBalance: string;
  /** Equity per the evidence kind: flat uses balance; exposed needs a fresh witness. */
  readonly equity: string | null;
  readonly equityEvidence: EquityEvidence;
  readonly totalNetProfit: string;
  readonly consistencyPct: string | null;
  readonly qualification: Omit<
    ChallengeQualificationInput,
    "reachedProfitTarget" | "consistencyPct"
  >;
  readonly terminalBreachExists: boolean;
  /** Durable stored floors of the current UTC day; `null` defers (never a stale reference). */
  readonly riskFloors: ChallengeRiskFloors | null;
}

export type EvaluationQualificationDecision =
  | { readonly type: "QUALIFIED"; readonly targetBalance: string; readonly requiredProfit: string }
  | { readonly type: "NOT_QUALIFIED"; readonly reasons: readonly string[] }
  | {
      readonly type: "DEFERRED";
      readonly reason: "RISK_STATE_UNAVAILABLE" | "EQUITY_WITNESS_UNAVAILABLE";
    };

/** `round_half_up_8dp(S * (100 + t) * 0.01)`, the exact formula the database CHECK pins. */
export function evaluationTargetBalance(startingBalance: string, profitTargetPct: string): string {
  return decimalToString(
    decimalFromString(startingBalance)
      .times(decimalFromString("100").plus(decimalFromString(profitTargetPct)))
      .times("0.01")
      .toDecimalPlaces(8, ROUND_HALF_UP),
  );
}

export function evaluationRequiredProfit(startingBalance: string, profitTargetPct: string): string {
  return decimalToString(
    decimalFromString(startingBalance).times(decimalFromString(profitTargetPct)).dividedBy(100),
  );
}

export function evaluateEvaluationQualification(
  input: EvaluationQualificationInput,
): EvaluationQualificationDecision {
  const reasons: string[] = [];
  if (input.challengeStatus !== "ACTIVE") reasons.push("CHALLENGE_NOT_ACTIVE");
  if (input.phaseStatus !== "ACTIVE") reasons.push("PHASE_NOT_ACTIVE");
  if (input.attemptStatus !== "ACTIVE") reasons.push("ATTEMPT_NOT_ACTIVE");
  if (input.tradingAccountStatus !== "ACTIVE") reasons.push("ACCOUNT_NOT_ACTIVE");
  if (input.lifecycleState !== "OPEN") reasons.push("LIFECYCLE_NOT_OPEN");
  if (!input.coverageActive) reasons.push("COVERAGE_NOT_ACTIVE");
  // OI-15: the stored formulas are EOD-equity only; adoption switches the snapshot first.
  if (input.ruleMode !== EVALUATION_EQUITY_MODE) reasons.push("RULE_MODE_UNSUPPORTED");

  const target = evaluationTargetBalance(input.startingBalance, input.profitTargetPct);
  const realizedReached = decimalFromString(input.realizedBalance).greaterThanOrEqualTo(target);
  if (!realizedReached) reasons.push("REALIZED_TARGET_NOT_REACHED");
  const equityKnown = input.equity !== null && input.equityEvidence !== "UNAVAILABLE";
  const equityReached = equityKnown && decimalFromString(input.equity).greaterThanOrEqualTo(target);
  if (equityKnown && !equityReached) reasons.push("EQUITY_TARGET_NOT_REACHED");

  const netProfitPositive = decimalFromString(input.totalNetProfit).greaterThan(0);
  if (!netProfitPositive) reasons.push("NET_PROFIT_NOT_POSITIVE");
  reasons.push(
    ...qualificationReasons({
      ...input.qualification,
      reachedProfitTarget: realizedReached && equityReached,
      consistencyPct: input.consistencyPct,
    }),
  );
  if (input.terminalBreachExists) reasons.push("TERMINAL_BREACH_EXISTS");

  // D-04 / D-61: breach wins, decided by the one shared function against stored floors.
  if (input.riskFloors !== null && equityKnown) {
    const breach = challengeFloorBreach({
      equity: input.equity,
      dailyFloor: input.riskFloors.dailyFloor,
      trailingFloor: input.riskFloors.trailingFloor,
    });
    if (breach.breached) reasons.push("BREACH_WINS");
  }
  if (reasons.length > 0) return { type: "NOT_QUALIFIED", reasons: [...new Set(reasons)] };
  if (input.riskFloors === null) return { type: "DEFERRED", reason: "RISK_STATE_UNAVAILABLE" };
  if (!equityKnown) return { type: "DEFERRED", reason: "EQUITY_WITNESS_UNAVAILABLE" };
  return {
    type: "QUALIFIED",
    targetBalance: target,
    requiredProfit: evaluationRequiredProfit(input.startingBalance, input.profitTargetPct),
  };
}

export interface QualificationExecution {
  readonly id: string;
  readonly netRealizedPnl: string | null;
  readonly closeReason: string | null;
}

export interface QualificationLiquidationProof {
  readonly intentId: string;
  /** The reconciliation proof has the expected kind and an attempts array. */
  readonly proofValid: boolean;
  readonly attempts: readonly {
    readonly outcome: string;
    readonly tradeExecutionId: string | null;
  }[];
}

export interface QualificationFinalizationInput {
  /** State of the qualification's own liquidation intent. */
  readonly intentState: string;
  readonly openPositionCount: string;
  readonly workingOrderCount: string;
  readonly preLiquidationBalance: string;
  readonly postLiquidationBalance: string;
  readonly postEquity: string;
  readonly floors: ChallengeRiskFloors;
  /** A `risk_breaches` row in CLAIMED, PROCESSING or FINALIZED exists. */
  readonly recordedBreach: boolean;
  /** The account's reconciled duties since qualification; the first entry is the lead (OI-4). */
  readonly proofs: readonly QualificationLiquidationProof[];
  /** Every execution of the account after the qualification watermark, in order. */
  readonly executionsSinceQualification: readonly QualificationExecution[];
  readonly accountSnapshotsAgree: boolean;
}

export interface QualificationAttribution {
  readonly kind: "EVALUATION_QUALIFICATION_ATTRIBUTION";
  readonly schemaVersion: 1;
  readonly leadIntentId: string;
  readonly intentIds: readonly string[];
  readonly preLiquidationBalance: string;
  readonly postLiquidationBalance: string;
  /** `post - pre`: negative is a genuine loss attributable to the close (D15). */
  readonly balanceChange: string;
  readonly liquidationRealizedNet: string;
  readonly otherRealizedNet: string;
  readonly lossAttributedToQualificationClose: string;
  readonly targetRecomputed: false;
  readonly executionIds: readonly string[];
}

export type QualificationFinalizationDecision =
  | { readonly type: "LIQUIDATION_PENDING" }
  | { readonly type: "FINAL_READY"; readonly attribution: QualificationAttribution }
  | { readonly type: "RISK_BLOCKED"; readonly reasons: readonly string[] }
  | { readonly type: "REVIEW_REQUIRED"; readonly reason: string };

const ZERO = decimalFromString("0");

export function evaluateQualificationFinalization(
  input: QualificationFinalizationInput,
): QualificationFinalizationDecision {
  if (input.intentState !== "RECONCILED") return { type: "LIQUIDATION_PENDING" };

  // Independent breach wins over the preserved qualification (D15).
  const reasons: string[] = [];
  if (input.recordedBreach) reasons.push("TERMINAL_BREACH_EXISTS");
  if (
    challengeFloorBreach({
      equity: input.postEquity,
      dailyFloor: input.floors.dailyFloor,
      trailingFloor: input.floors.trailingFloor,
    }).breached
  )
    reasons.push("BREACH_WINS");
  if (reasons.length > 0) return { type: "RISK_BLOCKED", reasons };

  // Fail closed to an Admin (OI-7): never pass on missing or incoherent proof.
  if (BigInt(input.openPositionCount) !== 0n || BigInt(input.workingOrderCount) !== 0n)
    return { type: "REVIEW_REQUIRED", reason: "EXPOSURE_REMAINS_AFTER_RECONCILIATION" };
  const lead = input.proofs[0];
  if (lead === undefined || input.proofs.some((proof) => !proof.proofValid))
    return { type: "REVIEW_REQUIRED", reason: "LIQUIDATION_PROOF_MISSING" };
  if (!input.accountSnapshotsAgree)
    return { type: "REVIEW_REQUIRED", reason: "ACCOUNT_SNAPSHOTS_DISAGREE" };
  const attempts = input.proofs.flatMap((proof) => proof.attempts);
  if (
    attempts.some(
      (attempt) => attempt.outcome !== "SETTLED" && attempt.outcome !== "PARTIALLY_SETTLED",
    )
  )
    return { type: "REVIEW_REQUIRED", reason: "LIQUIDATION_ATTEMPT_UNSETTLED" };

  const executions = new Map(input.executionsSinceQualification.map((e) => [e.id, e]));
  let liquidation = ZERO;
  let other = ZERO;
  for (const execution of input.executionsSinceQualification) {
    if (execution.netRealizedPnl === null) continue;
    const pnl = decimalFromString(execution.netRealizedPnl);
    if (execution.closeReason === "EVALUATION_QUALIFICATION") liquidation = liquidation.plus(pnl);
    else other = other.plus(pnl);
  }
  for (const attempt of attempts) {
    if (attempt.tradeExecutionId !== null && !executions.has(attempt.tradeExecutionId))
      return { type: "REVIEW_REQUIRED", reason: "LIQUIDATION_EXECUTION_MISSING" };
  }
  const provenExecutionIds = new Set(attempts.map((attempt) => attempt.tradeExecutionId));
  if (
    input.executionsSinceQualification.some(
      (execution) => execution.netRealizedPnl !== null && !provenExecutionIds.has(execution.id),
    )
  )
    return { type: "REVIEW_REQUIRED", reason: "EXECUTION_ATTRIBUTION_MISSING" };
  const change = decimalFromString(input.postLiquidationBalance).minus(
    decimalFromString(input.preLiquidationBalance),
  );
  if (!change.equals(liquidation.plus(other)))
    return { type: "REVIEW_REQUIRED", reason: "ATTRIBUTION_INCOHERENT" };

  return {
    type: "FINAL_READY",
    attribution: Object.freeze({
      kind: "EVALUATION_QUALIFICATION_ATTRIBUTION",
      schemaVersion: 1,
      leadIntentId: lead.intentId,
      intentIds: input.proofs.map((proof) => proof.intentId),
      preLiquidationBalance: input.preLiquidationBalance,
      postLiquidationBalance: input.postLiquidationBalance,
      balanceChange: decimalToString(change),
      liquidationRealizedNet: decimalToString(liquidation),
      otherRealizedNet: decimalToString(other),
      lossAttributedToQualificationClose: decimalToString(
        liquidation.lessThan(0) ? liquidation.negated() : ZERO,
      ),
      targetRecomputed: false,
      executionIds: input.executionsSinceQualification.map((e) => e.id),
    }),
  };
}

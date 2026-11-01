import { resolveChallengeOutcome } from "@propfirm/shared/challenge-outcome";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";

import {
  qualificationReasons,
  type ChallengeQualificationInput,
} from "./challenge-qualification.js";

/** Durable drawdown floors for the current UTC day (stored 8-dp values, D-65). */
export interface ChallengeRiskFloors {
  readonly dailyFloor: string;
  readonly trailingFloor: string;
}

export interface ChallengeCompletionPolicyInput {
  readonly challengeStatus: string;
  readonly phaseStatus: string;
  readonly attemptStatus: string;
  readonly tradingAccountStatus: string;
  readonly startingBalance: string;
  readonly equity: string;
  readonly settledBalance?: string;
  readonly profitTargetPct: string;
  readonly totalNetProfit: string;
  readonly consistencyPct: string | null;
  readonly openPositionCount: string;
  readonly pendingOrderCount: string;
  /** Required: omitting it must never drop the consistency / minimum-day checks (fail closed). */
  readonly qualification: Omit<
    ChallengeQualificationInput,
    "reachedProfitTarget" | "consistencyPct"
  >;
  readonly terminalBreachExists: boolean;
  /**
   * The current UTC day's daily floor and the trailing floor read from durable state, or `null`
   * when either is unavailable (no row for the current day). `null` fails closed: the account is
   * never qualified without the floors (D-04 breach wins, D-61).
   */
  readonly riskFloors: ChallengeRiskFloors | null;
  readonly deadlineAt: Date | null;
  readonly qualifyingExecutionAt: Date | null;
}

export interface ChallengeProfitRealization {
  readonly netRealizedPnl: string;
  readonly executedAt: Date;
}

export type ChallengeCompletionPolicyResult =
  | { readonly type: "ELIGIBLE"; readonly requiredProfit: string }
  | {
      readonly type: "NOT_ELIGIBLE";
      readonly requiredProfit: string;
      readonly reasons: readonly string[];
    }
  /**
   * Historical finite deadlines only (qualifying execution exactly at `deadline_at`); unreachable
   * for the unlimited current model. Breach-vs-qualification ties do not exist: breach wins.
   */
  | { readonly type: "UNRESOLVED_DEADLINE_TIE"; readonly requiredProfit: string };

export function completionRequiredProfit(startingBalance: string, profitTargetPct: string): string {
  return decimalToString(
    decimalFromString(startingBalance).times(decimalFromString(profitTargetPct)).dividedBy(100),
  );
}

export function completionTargetEquity(startingBalance: string, requiredProfit: string): string {
  return decimalToString(
    decimalFromString(startingBalance).plus(decimalFromString(requiredProfit)),
  );
}

/** The one profit-target comparison: equity at or above the target equity (inclusive). */
export function completionTargetReached(equity: string, targetEquity: string): boolean {
  return decimalFromString(equity).greaterThanOrEqualTo(decimalFromString(targetEquity));
}

/** The settled formula is unchanged; rule comparisons must not use rounded telemetry. */
export function completionConsistencyPct(
  highestProfitableDay: string,
  totalNetProfit: string,
): string | null {
  const total = decimalFromString(totalNetProfit);
  return total.greaterThan(0)
    ? decimalToString(decimalFromString(highestProfitableDay).dividedBy(total).times(100))
    : null;
}

export function qualifyingExecutionAt(
  realizations: readonly ChallengeProfitRealization[],
  requiredProfit: string,
): Date | null {
  const required = decimalFromString(requiredProfit);
  let running = decimalFromString("0");
  let qualifyingAt: Date | null = null;
  for (const realization of realizations) {
    const before = running;
    running = running.plus(decimalFromString(realization.netRealizedPnl));
    if (before.lessThan(required) && running.greaterThanOrEqualTo(required)) {
      qualifyingAt = realization.executedAt;
    } else if (running.lessThan(required)) {
      qualifyingAt = null;
    }
  }
  return qualifyingAt;
}

/** Keep the target-crossing lineage where available, with settlement provenance for equity targets. */
export function completionSettlementAt(
  realizations: readonly ChallengeProfitRealization[],
  requiredProfit: string,
): Date | null {
  return (
    qualifyingExecutionAt(realizations, requiredProfit) ?? realizations.at(-1)?.executedAt ?? null
  );
}

export function evaluateChallengeCompletion(
  input: ChallengeCompletionPolicyInput,
): ChallengeCompletionPolicyResult {
  const requiredProfit = completionRequiredProfit(input.startingBalance, input.profitTargetPct);
  const reached = completionTargetReached(
    input.equity,
    completionTargetEquity(input.startingBalance, requiredProfit),
  );

  const reasons: string[] = [];
  if (input.challengeStatus !== "ACTIVE") reasons.push("CHALLENGE_NOT_ACTIVE");
  if (input.phaseStatus !== "ACTIVE") reasons.push("PHASE_NOT_ACTIVE");
  if (input.attemptStatus !== "ACTIVE") reasons.push("ATTEMPT_NOT_ACTIVE");
  if (input.tradingAccountStatus !== "ACTIVE") reasons.push("ACCOUNT_NOT_ACTIVE");
  if (BigInt(input.openPositionCount) !== 0n) reasons.push("OPEN_POSITIONS_REMAIN");
  if (BigInt(input.pendingOrderCount) !== 0n) reasons.push("PENDING_ORDERS_REMAIN");
  if (
    input.settledBalance !== undefined &&
    BigInt(input.openPositionCount) === 0n &&
    !decimalFromString(input.equity).equals(input.settledBalance)
  )
    reasons.push("SETTLED_EQUITY_UNAVAILABLE");
  if (!reached) reasons.push("PROFIT_TARGET_NOT_REACHED");
  if (!decimalFromString(input.totalNetProfit).greaterThan(0) || input.consistencyPct === null) {
    reasons.push("CONSISTENCY_NOT_COMPLIANT");
  }
  if (reached && input.qualifyingExecutionAt === null) {
    reasons.push("QUALIFYING_EXECUTION_MISSING");
  }
  reasons.push(
    ...qualificationReasons({
      ...input.qualification,
      reachedProfitTarget: reached,
      consistencyPct: input.consistencyPct,
    }),
  );
  if (
    reached &&
    input.qualifyingExecutionAt !== null &&
    input.deadlineAt !== null &&
    input.qualifyingExecutionAt.getTime() > input.deadlineAt.getTime()
  ) {
    reasons.push("QUALIFIED_AFTER_DEADLINE");
  }

  // D-04 / D-61: breach wins. A recorded breach, or equity at or below the current daily or
  // trailing floor, refuses qualification whether or not the Engine has recorded the breach yet.
  // The same shared rule function is used by the Engine settlement transaction.
  const gatesPass = reasons.length === 0;
  if (input.riskFloors === null) {
    if (input.terminalBreachExists) reasons.push("TERMINAL_BREACH_EXISTS");
    reasons.push("RISK_STATE_UNAVAILABLE");
  } else {
    const outcome = resolveChallengeOutcome({
      equity: input.equity,
      dailyFloor: input.riskFloors.dailyFloor,
      trailingFloor: input.riskFloors.trailingFloor,
      recordedBreach: input.terminalBreachExists,
      qualificationGatesPass: gatesPass,
    });
    if (outcome.kind === "BREACH") {
      reasons.push(outcome.source === "RECORDED" ? "TERMINAL_BREACH_EXISTS" : "BREACH_WINS");
    }
  }

  if (reasons.length === 0 && reached && input.qualifyingExecutionAt !== null) {
    const qualifyingTime = input.qualifyingExecutionAt.getTime();
    const deadlineTime = input.deadlineAt?.getTime();
    if (deadlineTime !== undefined && qualifyingTime === deadlineTime) {
      return { type: "UNRESOLVED_DEADLINE_TIE", requiredProfit };
    }
  }

  return reasons.length === 0
    ? { type: "ELIGIBLE", requiredProfit }
    : { type: "NOT_ELIGIBLE", requiredProfit, reasons: [...new Set(reasons)] };
}

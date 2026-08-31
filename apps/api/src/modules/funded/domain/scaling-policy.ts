import { decimalFromString } from "@propfirm/shared/decimal";
import { fundedError } from "./funded-domain.js";
import { normalizeFundedDecimal } from "./funded-static-risk-policy.js";

export const MAX_SCALING_LEVEL = 5;
export const MAX_APPROVED_DOUBLINGS = 5;
export const SCALING_TARGET_PROFIT_PCT = "2.00000000";
const SCALE_MULTIPLIERS = ["1", "2", "4", "8", "16", "32"] as const;

export type ScalingMultiplier = (typeof SCALE_MULTIPLIERS)[number];

export interface ScalingSplit {
  readonly traderPct: string;
  readonly firmPct: string;
}

export interface ScalingTarget {
  readonly baseline: string;
  readonly targetProfitPct: string;
  readonly targetProfitAmount: string;
  readonly targetEquity: string;
}

export interface ScalingTargetEvaluation extends ScalingTarget {
  readonly liveEquity: string;
  readonly reached: boolean;
  readonly qualifyingGross: string;
  readonly overshootAmount: string;
}

export function assertScalingLevel(level: number): void {
  if (!Number.isInteger(level) || level < 0 || level > MAX_SCALING_LEVEL) {
    throw fundedError("SCALING_LEVEL_INVALID", "Scaling level must be an integer from 0 through 5");
  }
}

export function scalingMultiplier(level: number): ScalingMultiplier {
  assertScalingLevel(level);
  const multiplier = SCALE_MULTIPLIERS[level];
  if (multiplier === undefined) {
    throw fundedError("SCALING_LEVEL_INVALID", "Scaling level must be an integer from 0 through 5");
  }
  return multiplier;
}

export function scalingSize(originalFundedSize: string, level: number): string {
  return normalizeFundedDecimal(
    decimalFromString(originalFundedSize).times(scalingMultiplier(level)).toFixed(),
  );
}

export function scalingSplit(level: number): ScalingSplit {
  assertScalingLevel(level);
  return level === MAX_SCALING_LEVEL
    ? Object.freeze({ traderPct: "90.00000000", firmPct: "10.00000000" })
    : Object.freeze({ traderPct: "50.00000000", firmPct: "50.00000000" });
}

export function scalingTarget(baseline: string): ScalingTarget {
  const normalizedBaseline = normalizeFundedDecimal(baseline);
  const baselineDecimal = decimalFromString(normalizedBaseline);
  if (!baselineDecimal.isPositive()) {
    throw fundedError("FUNDED_AMOUNT_INVALID", "Scaling baseline must be positive");
  }
  const targetProfitAmount = normalizeFundedDecimal(baselineDecimal.times("0.02").toFixed());
  return Object.freeze({
    baseline: normalizedBaseline,
    targetProfitPct: SCALING_TARGET_PROFIT_PCT,
    targetProfitAmount,
    targetEquity: normalizeFundedDecimal(baselineDecimal.plus(targetProfitAmount).toFixed()),
  });
}

export function evaluateScalingTarget(
  baseline: string,
  liveEquity: string,
): ScalingTargetEvaluation {
  const target = scalingTarget(baseline);
  const equity = normalizeFundedDecimal(liveEquity);
  const reached = decimalFromString(equity).greaterThanOrEqualTo(
    decimalFromString(target.targetEquity),
  );
  const overshoot = decimalFromString(equity).minus(decimalFromString(target.targetEquity));
  return Object.freeze({
    ...target,
    liveEquity: equity,
    reached,
    qualifyingGross: target.targetProfitAmount,
    overshootAmount: normalizeFundedDecimal(overshoot.isPositive() ? overshoot.toFixed() : "0"),
  });
}

export interface PaidPayoutCounterTransition {
  readonly previousCount: number;
  readonly nextCount: number;
  readonly reviewRequired: boolean;
}

export function recordQualifyingPaidPayout(
  level: number,
  paidQualifyingPayoutCount: number,
): PaidPayoutCounterTransition {
  assertScalingLevel(level);
  if (
    !Number.isInteger(paidQualifyingPayoutCount) ||
    paidQualifyingPayoutCount < 0 ||
    paidQualifyingPayoutCount > 2
  ) {
    throw fundedError("SCALING_PAYOUT_COUNT_INVALID", "Paid qualifying payout count is invalid");
  }
  if (level === MAX_SCALING_LEVEL) {
    return Object.freeze({
      previousCount: paidQualifyingPayoutCount,
      nextCount: paidQualifyingPayoutCount,
      reviewRequired: false,
    });
  }
  if (paidQualifyingPayoutCount === 2) {
    throw fundedError("SCALING_PAYOUT_COUNT_COMPLETE", "Paid qualifying payout count is already 2");
  }
  const nextCount = paidQualifyingPayoutCount + 1;
  return Object.freeze({
    previousCount: paidQualifyingPayoutCount,
    nextCount,
    reviewRequired: nextCount === 2,
  });
}

export function nextFinalLevelCycleNumber(currentCycleNumber: number): number {
  if (!Number.isInteger(currentCycleNumber) || currentCycleNumber < 1) {
    throw fundedError("SCALING_CYCLE_INVALID", "Scaling cycle number must be positive");
  }
  return currentCycleNumber + 1;
}

export function scalingTargetOperationKey(
  fundedAccountId: string,
  generationId: string,
  cycleId: string,
): string {
  for (const [field, value] of [
    ["fundedAccountId", fundedAccountId],
    ["generationId", generationId],
    ["cycleId", cycleId],
  ] as const) {
    if (value.trim().length === 0) {
      throw fundedError("SCALING_TARGET_OPERATION_INVALID", `${field} is required`);
    }
  }
  return `FUNDED:${fundedAccountId}:GENERATION:${generationId}:CYCLE:${cycleId}`;
}

import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";

export const SCALPING_HOLDING_PERIOD_MS = 5 * 60 * 1_000;
export const CHALLENGE_PERCENTAGE_LIMIT = "20";
export const CHALLENGE_PERCENTAGE_SCALE = 8;

// Decimal.js ROUND_HALF_UP matches PostgreSQL NUMERIC rounding, including half away from zero.
const POSTGRES_NUMERIC_ROUNDING = 4;

export type HoldingClassification = "SCALPING" | "NON_SCALPING";

export function normalizeChallengePercentage(value: string): string {
  return decimalFromString(value).toFixed(CHALLENGE_PERCENTAGE_SCALE, POSTGRES_NUMERIC_ROUNDING);
}

export function classifyHoldingDuration(openedAt: Date, executedAt: Date): HoldingClassification {
  const duration = executedAt.getTime() - openedAt.getTime();
  if (duration < 0) throw new RangeError("Execution cannot precede the position opening");
  return duration < SCALPING_HOLDING_PERIOD_MS ? "SCALPING" : "NON_SCALPING";
}

export function percentage(numerator: string, totalNetProfit: string): string | null {
  const total = decimalFromString(totalNetProfit);
  if (!total.greaterThan(0)) return null;
  return normalizeChallengePercentage(
    decimalToString(decimalFromString(numerator).dividedBy(total).times(100)),
  );
}

export function consistencyPercentage(
  highestProfitableDay: string,
  totalNetProfit: string,
): string | null {
  return percentage(highestProfitableDay, totalNetProfit);
}

export function scalpingPercentage(
  scalpingRealizedNetProfit: string,
  totalNetProfit: string,
): string | null {
  return percentage(scalpingRealizedNetProfit, totalNetProfit);
}

export function percentageIsCompliant(value: string | null): boolean {
  return (
    value !== null &&
    decimalFromString(normalizeChallengePercentage(value)).lessThanOrEqualTo(
      decimalFromString(CHALLENGE_PERCENTAGE_LIMIT),
    )
  );
}

export function requiredProfit(startingBalance: string, profitTargetPct: string): string {
  return decimalToString(
    decimalFromString(startingBalance).times(decimalFromString(profitTargetPct)).dividedBy(100),
  );
}

export function targetReached(totalNetProfit: string, required: string): boolean {
  return decimalFromString(totalNetProfit).greaterThanOrEqualTo(decimalFromString(required));
}

export function scalpingCompletionHold(reached: boolean, scalpingPct: string | null): boolean {
  return (
    reached &&
    scalpingPct !== null &&
    decimalFromString(normalizeChallengePercentage(scalpingPct)).greaterThan(
      decimalFromString(CHALLENGE_PERCENTAGE_LIMIT),
    )
  );
}

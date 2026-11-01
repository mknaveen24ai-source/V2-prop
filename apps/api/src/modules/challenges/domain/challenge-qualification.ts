import { decimalFromString } from "@propfirm/shared/decimal";

export interface ChallengeQualificationInput {
  readonly reachedProfitTarget: boolean;
  readonly consistencyPct: string | null;
  readonly consistencyLimitPercent: string | null;
  readonly tradingDays: number;
  readonly profitableDays: number;
  readonly greenDays: number;
  readonly qualifyingDays: number;
  readonly profitableWeeks: number;
  readonly journeyTradingDays: number;
  readonly minimumTradingDays: number;
  readonly requiredProfitableDays: number;
  readonly requiredGreenDays: number;
  readonly qualifyingDayPercent: string | null;
  readonly requiredProfitableWeeks: number;
  readonly journeyMinimumTradingDays: number;
  readonly specialRuleType: "NONE" | "PRECISION_SCORE" | "AXIS_IDEA_RISK";
  readonly averagePlannedRiskPercent: string | null;
  readonly allIdeasHaveValidStopLoss: boolean;
  readonly worstDayPercent: string | null;
  readonly precisionAveragePlannedRiskPercentLimit?: string | null;
  readonly precisionMaxBestDayPercent?: string | null;
  readonly precisionMaxSingleDayLossPercent?: string | null;
}

export interface PrecisionScore {
  readonly profitTarget: 0 | 40;
  readonly bestDay: 0 | 20;
  readonly plannedRisk: 0 | 15;
  readonly tradingDays: 0 | 10;
  readonly profitableDays: 0 | 10;
  readonly worstDay: 0 | 5;
  readonly total: number;
}

function atMost(value: string | null, limit: string): boolean {
  return value !== null && decimalFromString(value).lessThanOrEqualTo(limit);
}

/** The one consistency comparison: best-day share is compliant at or below the limit (inclusive). */
export function consistencyWithinLimit(
  consistencyPct: string | null,
  limitPercent: string,
): boolean {
  return atMost(consistencyPct, limitPercent);
}

export function precisionScore(input: ChallengeQualificationInput): PrecisionScore {
  const profitTarget = input.reachedProfitTarget ? 40 : 0;
  const bestDay =
    input.precisionMaxBestDayPercent !== null &&
    input.precisionMaxBestDayPercent !== undefined &&
    atMost(input.consistencyPct, input.precisionMaxBestDayPercent)
      ? 20
      : 0;
  const plannedRisk =
    input.allIdeasHaveValidStopLoss &&
    input.precisionAveragePlannedRiskPercentLimit !== null &&
    input.precisionAveragePlannedRiskPercentLimit !== undefined &&
    atMost(input.averagePlannedRiskPercent, input.precisionAveragePlannedRiskPercentLimit)
      ? 15
      : 0;
  const tradingDays = input.tradingDays >= input.minimumTradingDays ? 10 : 0;
  const profitableDays = input.profitableDays >= input.requiredProfitableDays ? 10 : 0;
  const worstDay =
    input.worstDayPercent !== null &&
    input.precisionMaxSingleDayLossPercent !== null &&
    input.precisionMaxSingleDayLossPercent !== undefined &&
    decimalFromString(input.worstDayPercent).greaterThanOrEqualTo(
      decimalFromString(input.precisionMaxSingleDayLossPercent).negated(),
    )
      ? 5
      : 0;
  return {
    profitTarget,
    bestDay,
    plannedRisk,
    tradingDays,
    profitableDays,
    worstDay,
    total: profitTarget + bestDay + plannedRisk + tradingDays + profitableDays + worstDay,
  };
}

export function qualificationReasons(input: ChallengeQualificationInput): readonly string[] {
  const reasons: string[] = [];
  if (input.tradingDays < input.minimumTradingDays) reasons.push("MINIMUM_TRADING_DAYS_NOT_MET");
  if (input.profitableDays < input.requiredProfitableDays) reasons.push("PROFITABLE_DAYS_NOT_MET");
  if (input.greenDays < input.requiredGreenDays) reasons.push("GREEN_DAYS_NOT_MET");
  if (
    input.qualifyingDayPercent !== null &&
    input.requiredGreenDays === 0 &&
    input.qualifyingDays < input.requiredProfitableDays
  )
    reasons.push("QUALIFYING_DAYS_NOT_MET");
  if (input.profitableWeeks < input.requiredProfitableWeeks)
    reasons.push("PROFITABLE_WEEKS_NOT_MET");
  if (input.journeyTradingDays < input.journeyMinimumTradingDays)
    reasons.push("JOURNEY_DAYS_NOT_MET");
  if (input.specialRuleType === "PRECISION_SCORE") {
    if (precisionScore(input).total !== 100) reasons.push("PRECISION_SCORE_NOT_100");
  } else if (input.consistencyLimitPercent === null) {
    // Fail closed, no default %: a snapshot without a limit never qualifies and says why.
    reasons.push("CONSISTENCY_LIMIT_EVIDENCE_INCOMPLETE");
  } else if (!atMost(input.consistencyPct, input.consistencyLimitPercent)) {
    reasons.push("CONSISTENCY_NOT_COMPLIANT");
  }
  return reasons;
}

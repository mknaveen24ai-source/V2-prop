import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";

export const CHALLENGE_DAILY_LOSS_RULE_ID = "RISK-CH-DL-005";
export const CHALLENGE_MAX_DRAWDOWN_RULE_ID = "RISK-CH-MD-007";
export const CHALLENGE_NEWS_RULE_ID = "NEWS-010";
export const CHALLENGE_MULTIPLE_TERMINAL_RISK = "CHALLENGE_MULTIPLE_TERMINAL_RISK";

export type ChallengeRiskFloorRuleId =
  typeof CHALLENGE_DAILY_LOSS_RULE_ID | typeof CHALLENGE_MAX_DRAWDOWN_RULE_ID;

export type ChallengeTerminalRuleId = ChallengeRiskFloorRuleId | typeof CHALLENGE_NEWS_RULE_ID;

export type RiskEvaluationEligibility = "ELIGIBLE" | "STALE_PRICE" | "UNRECONCILED_PRICE";

export interface ChallengeRiskEvaluationInput {
  readonly accountStatus: string;
  readonly liveEquity: string;
  readonly dailyFloor: string;
  readonly trailingFloor: string;
  readonly eligibility: RiskEvaluationEligibility;
}

export type ChallengeRiskEvaluation =
  | { readonly type: "NO_BREACH"; readonly triggeredRuleIds: readonly [] }
  | {
      readonly type: "DAILY_LOSS";
      readonly triggeredRuleIds: readonly [typeof CHALLENGE_DAILY_LOSS_RULE_ID];
    }
  | {
      readonly type: "MAX_DRAWDOWN";
      readonly triggeredRuleIds: readonly [typeof CHALLENGE_MAX_DRAWDOWN_RULE_ID];
    }
  | {
      readonly type: "MULTIPLE";
      readonly triggeredRuleIds: readonly [
        typeof CHALLENGE_DAILY_LOSS_RULE_ID,
        typeof CHALLENGE_MAX_DRAWDOWN_RULE_ID,
      ];
    }
  | {
      readonly type: "EVALUATION_SUSPENDED";
      readonly triggeredRuleIds: readonly [];
      readonly reason: Exclude<RiskEvaluationEligibility, "ELIGIBLE">;
    };

export type ChallengeBreachEvaluation = Extract<
  ChallengeRiskEvaluation,
  { readonly type: "DAILY_LOSS" | "MAX_DRAWDOWN" | "MULTIPLE" }
>;

export function evaluateChallengeRisk(
  input: ChallengeRiskEvaluationInput,
): ChallengeRiskEvaluation {
  if (input.eligibility !== "ELIGIBLE") {
    return {
      type: "EVALUATION_SUSPENDED",
      triggeredRuleIds: [],
      reason: input.eligibility,
    };
  }
  if (input.accountStatus !== "ACTIVE") {
    return { type: "NO_BREACH", triggeredRuleIds: [] };
  }

  const equity = decimalFromString(input.liveEquity);
  const daily = equity.lessThanOrEqualTo(decimalFromString(input.dailyFloor));
  const drawdown = equity.lessThanOrEqualTo(decimalFromString(input.trailingFloor));

  if (daily && drawdown) {
    return {
      type: "MULTIPLE",
      triggeredRuleIds: [CHALLENGE_DAILY_LOSS_RULE_ID, CHALLENGE_MAX_DRAWDOWN_RULE_ID],
    };
  }
  if (daily) {
    return { type: "DAILY_LOSS", triggeredRuleIds: [CHALLENGE_DAILY_LOSS_RULE_ID] };
  }
  if (drawdown) {
    return { type: "MAX_DRAWDOWN", triggeredRuleIds: [CHALLENGE_MAX_DRAWDOWN_RULE_ID] };
  }
  return { type: "NO_BREACH", triggeredRuleIds: [] };
}

const ONE_HUNDRED = decimalFromString("100");

export function riskFloor(reference: string, rulePercent: string): string {
  const percent = decimalFromString(rulePercent);
  if (!percent.isPositive() || percent.greaterThan(ONE_HUNDRED)) {
    throw new RangeError("Risk percentage must be greater than zero and at most 100.");
  }
  return decimalToString(
    decimalFromString(reference).times(ONE_HUNDRED.minus(percent)).dividedBy(ONE_HUNDRED),
  );
}

export function dailyReference(eodBalance: string, eodEquity: string): string {
  const balance = decimalFromString(eodBalance);
  const equity = decimalFromString(eodEquity);
  return decimalToString(balance.greaterThanOrEqualTo(equity) ? balance : equity);
}

export function terminalRiskBreachKey(tradingAccountId: string, lifecycleVersion: bigint): string {
  if (lifecycleVersion < 1n) throw new RangeError("Lifecycle version must be positive.");
  return `${tradingAccountId}:${lifecycleVersion.toString()}:CHALLENGE_TERMINAL_RISK`;
}

export function failureClassification(evaluation: ChallengeBreachEvaluation): string {
  if (evaluation.type === "MULTIPLE") return CHALLENGE_MULTIPLE_TERMINAL_RISK;
  return evaluation.triggeredRuleIds[0];
}

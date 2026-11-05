import {
  DAILY_REFERENCE_MODES,
  type DailyReferenceMode,
} from "@propfirm/shared/challenge-products";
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

interface WideDecimalValue {
  times(value: WideDecimalValue | string | number): WideDecimalValue;
  minus(value: WideDecimalValue | string | number): WideDecimalValue;
  dividedBy(value: WideDecimalValue | string | number): WideDecimalValue;
  greaterThan(value: WideDecimalValue | string | number): boolean;
  toDecimalPlaces(places: number, rounding: number): WideDecimalValue;
  toFixed(): string;
}
interface WideDecimalConstructor {
  new (value: string | number): WideDecimalValue;
  clone(options: { precision: number }): WideDecimalConstructor;
  readonly ROUND_HALF_UP: number;
}
const BaseDecimal = decimalFromString("0").constructor as unknown as WideDecimalConstructor;
// numeric(24,8) operands times a percentage factor exceed the default 20 significant digits.
// A local clone keeps the product exact before the single documented rounding step below
// without mutating the process-wide Decimal configuration.
const WideDecimal = BaseDecimal.clone({ precision: 64 });
const ROUND_HALF_UP = WideDecimal.ROUND_HALF_UP;
/** Scale of every persisted money, reference and floor value (numeric(24,8)). */
export const RISK_VALUE_SCALE = 8;

/** D-65: round half-up to the numeric(24,8) scale, exactly like PostgreSQL's `round(x, 8)` for the
 * positive values used here. Reference, equity at midnight and floors all pass through this.
 */
export function roundHalfUpToRiskScale(value: string): string {
  decimalFromString(value);
  return new WideDecimal(value).toDecimalPlaces(RISK_VALUE_SCALE, ROUND_HALF_UP).toFixed();
}

/** D-65: the floor is `reference * (100 - percent) / 100` rounded half-up to 8 dp, the value the
 * database stores (`round(reference * (1 - percent / 100), 8)`). Live equity is compared against
 * this stored 8 dp floor, never against an unrounded recomputation.
 */
export function riskFloor(reference: string, rulePercent: string): string {
  const percent = decimalFromString(rulePercent);
  // decimal.js reports +0 as positive, so zero needs its own exclusion.
  if (!percent.greaterThan(0) || percent.greaterThan(ONE_HUNDRED)) {
    throw new RangeError("Risk percentage must be greater than zero and at most 100.");
  }
  decimalFromString(reference);
  return new WideDecimal(reference)
    .times(new WideDecimal(100).minus(rulePercent))
    .dividedBy(100)
    .toDecimalPlaces(RISK_VALUE_SCALE, ROUND_HALF_UP)
    .toFixed();
}

/**
 * Daily reference captured at 00:00 UTC (spec D1, D-65).
 * - `EOD_EQUITY`: round-half-up-8dp(verified equity at 00:00 UTC).
 * - `EOD_CLOSED_BALANCE`: the closed balance (rule versions 1-3; history keeps this basis).
 */
export function dailyReference(
  closedBalance: string,
  // Defaults keep the original single-argument closed-balance behaviour for the unused
  // constructed-boundary path and its test doubles; the UTC boundary always passes all three.
  equity: string = closedBalance,
  mode: DailyReferenceMode = DAILY_REFERENCE_MODES.CLOSED_BALANCE,
): string {
  const balance = decimalFromString(closedBalance);
  if (mode === DAILY_REFERENCE_MODES.CLOSED_BALANCE) return decimalToString(balance);
  if (mode !== DAILY_REFERENCE_MODES.EQUITY) {
    throw new RangeError("Unsupported daily reference mode.");
  }
  return roundHalfUpToRiskScale(decimalToString(decimalFromString(equity)));
}

/**
 * Spec D1 to D3: `round_half_up_8dp(reference - principal * percent / 100)`, where `principal` is
 * the original phase principal (S) and `reference` is the 00:00 UTC equity (daily) or the highest
 * committed closed balance (maximum). Never clamped: a floor above S is legitimate.
 */
export function evaluationFloor(reference: string, principal: string, percent: string): string {
  const rule = decimalFromString(percent);
  if (!rule.greaterThan(0) || rule.greaterThan(ONE_HUNDRED)) {
    throw new RangeError("Risk percentage must be greater than zero and at most 100.");
  }
  decimalFromString(reference);
  decimalFromString(principal);
  return new WideDecimal(reference)
    .minus(new WideDecimal(principal).times(percent).dividedBy(100))
    .toDecimalPlaces(RISK_VALUE_SCALE, ROUND_HALF_UP)
    .toFixed();
}

export interface ChallengeFloorInput {
  readonly mode: DailyReferenceMode;
  readonly dailyReference: string;
  readonly highestClosedBalance: string;
  readonly principal: string;
  readonly dailyLossPercent: string;
  readonly overallLossPercent: string;
}

/** Daily floor for one reference under the account's mode (see `challengeFloors`). */
export function dailyFloorForMode(
  mode: DailyReferenceMode,
  dailyReference: string,
  principal: string,
  dailyLossPercent: string,
): string {
  if (mode === DAILY_REFERENCE_MODES.EQUITY) {
    return evaluationFloor(dailyReference, principal, dailyLossPercent);
  }
  if (mode !== DAILY_REFERENCE_MODES.CLOSED_BALANCE) {
    throw new RangeError("Unsupported daily reference mode.");
  }
  return riskFloor(dailyReference, dailyLossPercent);
}

/**
 * The single mode switch for every challenge floor pair. CLOSED_BALANCE keeps the percent-of-
 * reference formula (the trailing reference is the highest closed balance); EQUITY uses
 * `evaluationFloor` against the original principal.
 */
export function challengeFloors(input: ChallengeFloorInput): {
  readonly dailyFloor: string;
  readonly trailingFloor: string;
} {
  return Object.freeze({
    dailyFloor: dailyFloorForMode(
      input.mode,
      input.dailyReference,
      input.principal,
      input.dailyLossPercent,
    ),
    trailingFloor: dailyFloorForMode(
      input.mode,
      input.highestClosedBalance,
      input.principal,
      input.overallLossPercent,
    ),
  });
}

/**
 * Live trailing reference: the higher of the hot highest closed balance and the hot closed balance,
 * so a stale hot drawdown state can never be more permissive than the durable state (D3).
 */
export function effectiveHighestClosedBalance(
  hotHighest: string,
  hotClosedBalance: string,
): string {
  const highest = decimalFromString(hotHighest);
  const closed = decimalFromString(hotClosedBalance);
  return decimalToString(closed.greaterThan(highest) ? closed : highest);
}

export interface TrailingHighWater {
  readonly highWater: string;
  readonly raised: boolean;
}

/** D-03: the trailing high-water is the highest closed balance. It rises only on a strictly higher
 * closed balance (equal or lower leaves it unchanged, so no version bump), never from equity, and
 * has no lock at the starting balance.
 */
export function trailingHighWater(
  storedHighWater: string,
  closedBalance: string,
): TrailingHighWater {
  const raised = decimalFromString(closedBalance).greaterThan(decimalFromString(storedHighWater));
  return Object.freeze({ highWater: raised ? closedBalance : storedHighWater, raised });
}

export function terminalRiskBreachKey(tradingAccountId: string, lifecycleVersion: bigint): string {
  if (lifecycleVersion < 1n) throw new RangeError("Lifecycle version must be positive.");
  return `${tradingAccountId}:${lifecycleVersion.toString()}:CHALLENGE_TERMINAL_RISK`;
}

export function failureClassification(evaluation: ChallengeBreachEvaluation): string {
  if (evaluation.type === "MULTIPLE") return CHALLENGE_MULTIPLE_TERMINAL_RISK;
  return evaluation.triggeredRuleIds[0];
}

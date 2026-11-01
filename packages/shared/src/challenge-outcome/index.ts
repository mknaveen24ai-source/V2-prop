import { decimalFromString } from "../decimal/index.js";

/**
 * FI-02 / D-04 / D-61: the ONE rule that decides a challenge account's terminal outcome when a
 * drawdown floor and qualification meet.
 *
 * Breach wins. An account whose equity is at or below the daily floor or the trailing floor is
 * in breach, whether or not the Engine has recorded the breach yet and whether or not the profit
 * target is also reached. Qualification can only be reached when no breach is recorded and no
 * floor is reached.
 *
 * The function is pure and exact (decimal.js, no rounding). Callers pass the floors they compare
 * against; for durable decisions that is the stored 8-dp floor (D-65). Equality breaches.
 *
 * Callers: API completion policy and read-progress (floors read from durable state), Engine
 * settlement transaction (floors read inside the transaction). The Engine live tick path
 * (`evaluateChallengeRisk`) applies the same `equity <= floor` comparison.
 */

export const CHALLENGE_DAILY_LOSS_RULE_ID = "RISK-CH-DL-005" as const;
export const CHALLENGE_MAX_DRAWDOWN_RULE_ID = "RISK-CH-MD-007" as const;

export interface ChallengeFloorInput {
  readonly equity: string;
  readonly dailyFloor: string;
  readonly trailingFloor: string;
}

export interface ChallengeFloorBreach {
  readonly breached: boolean;
  readonly dailyBreached: boolean;
  readonly trailingBreached: boolean;
  /** Triggered rule identifiers in a stable order: daily loss first, then maximum drawdown. */
  readonly ruleIds: readonly (
    typeof CHALLENGE_DAILY_LOSS_RULE_ID | typeof CHALLENGE_MAX_DRAWDOWN_RULE_ID
  )[];
}

/** Equality breaches: `equity <= floor`. Throws on a non-canonical decimal string. */
export function challengeFloorBreach(input: ChallengeFloorInput): ChallengeFloorBreach {
  const equity = decimalFromString(input.equity);
  const dailyBreached = equity.lessThanOrEqualTo(decimalFromString(input.dailyFloor));
  const trailingBreached = equity.lessThanOrEqualTo(decimalFromString(input.trailingFloor));
  return Object.freeze({
    breached: dailyBreached || trailingBreached,
    dailyBreached,
    trailingBreached,
    ruleIds: Object.freeze([
      ...(dailyBreached ? [CHALLENGE_DAILY_LOSS_RULE_ID] : []),
      ...(trailingBreached ? [CHALLENGE_MAX_DRAWDOWN_RULE_ID] : []),
    ]),
  });
}

export interface ChallengeOutcomeInput extends ChallengeFloorInput {
  /** A `risk_breaches` row in CLAIMED, PROCESSING or FINALIZED exists for the account. */
  readonly recordedBreach: boolean;
  /** The profit target is reached and every other (non-risk) qualification gate holds. */
  readonly qualificationGatesPass: boolean;
}

export type ChallengeOutcome =
  | {
      readonly kind: "BREACH";
      /** RECORDED: a durable breach exists. FLOOR_CONDITION: not recorded yet, floor reached. */
      readonly source: "RECORDED" | "FLOOR_CONDITION";
      readonly ruleIds: readonly string[];
    }
  | { readonly kind: "QUALIFY" }
  | { readonly kind: "CONTINUE" };

/** Breach is decided first; qualification is only considered when there is no breach. */
export function resolveChallengeOutcome(input: ChallengeOutcomeInput): ChallengeOutcome {
  const floors = challengeFloorBreach(input);
  if (input.recordedBreach) {
    return Object.freeze({
      kind: "BREACH",
      source: "RECORDED",
      ruleIds: floors.ruleIds,
    });
  }
  if (floors.breached) {
    return Object.freeze({
      kind: "BREACH",
      source: "FLOOR_CONDITION",
      ruleIds: floors.ruleIds,
    });
  }
  return input.qualificationGatesPass
    ? Object.freeze({ kind: "QUALIFY" })
    : Object.freeze({ kind: "CONTINUE" });
}

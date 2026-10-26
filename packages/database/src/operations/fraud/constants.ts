import {
  IDENTITY_SIGNAL_TYPE_VALUES,
  type IdentitySignalTypeValue,
} from "../../schema/risk/identity-signals.js";

/**
 * F-01 / F-02: founder-decided detection rules. These are code constants, deliberately not
 * environment overrides: changing a threshold is a decision (DECISIONS.md), reviewed in code.
 */

/** D-18: maximum funded capital per person across linked identities, in USD (NUMERIC string). */
export const LINKED_FUNDED_CAPITAL_CAP_USD = "2000000";

/** Funded account statuses that no longer hold capital. Every other status counts toward D-18. */
export const FUNDED_TERMINAL_STATUSES = ["FAILED", "CLOSED"] as const;

/** D-37: the identity signals that may link two users. ASN is not collected (D-43: no
 * IP-geolocation/ASN source yet), so the network signal is the IP prefix alone. */
export const IDENTITY_SIGNAL_TYPES = IDENTITY_SIGNAL_TYPE_VALUES;
export type IdentitySignalType = IdentitySignalTypeValue;

/** Edge weight per distinct shared signal type. An edge scores the sum, capped at 100. */
export const IDENTITY_SIGNAL_WEIGHTS: Readonly<Record<IdentitySignalType, number>> = Object.freeze({
  KYC_IDENTITY: 100,
  PAYOUT_WALLET: 90,
  PHONE: 70,
  EMAIL: 70,
  DEVICE: 40,
  IP: 20,
});

/** An edge at or above this score links two users into one identity cluster. DEVICE (40) plus IP
 * (20) links; DEVICE alone, IP alone or any single weak signal does not. */
export const IDENTITY_STRONG_EDGE_SCORE = 60;

/**
 * Signals that identify one person: any group of users sharing one of these hashes is linked
 * however large it is (a ring of hundreds of accounts on one wallet is exactly the finding), so
 * these are never skipped. Each group is joined in a star, member by member to the group's first
 * member: linear work, no pairwise expansion.
 */
export const IDENTITY_PERSON_SPECIFIC_SIGNALS: readonly IdentitySignalType[] = Object.freeze([
  "KYC_IDENTITY",
  "PAYOUT_WALLET",
  "PHONE",
  "EMAIL",
]);

/**
 * DEVICE and IP are shared innocently (an internet cafe, a corporate or carrier NAT, a household).
 * A weak-signal group larger than this carries no information about one person and is skipped
 * instead of pairing everyone behind it; skipped groups are counted in the scan statistics.
 */
export const IDENTITY_WEAK_SIGNAL_MAX_USERS = 20;

/** One matching rule: opening executions on the same symbol up to `windowSeconds` apart (inclusive)
 * whose sizes differ by at most `volumeTolerance` of the larger (inclusive, NUMERIC), counted as
 * distinct trade pairs between one account pair inside the lookback window. */
export interface CorrelationRule {
  readonly windowSeconds: number;
  /** |a - b| <= tolerance * max(a, b), compared as NUMERIC. */
  readonly volumeTolerance: string;
  /** Matched pairs of distinct trades needed in the lookback window for one account pair. */
  readonly minMatchedPairs: number;
}

/**
 * D-50 (revises D-39 "Strict" after the 1M-trade measurement: Strict raised 13,018 chance flags on
 * unrelated random trading) "Standard": hedging (opposite sides) is 60 seconds, size +/-20%, 3+
 * matched pairs in 30 days; copy trading (same side, different people) is 10 seconds, size +/-20%,
 * 5+ matches. Own-account hedging uses the hedging rule; same-direction trades on one person's
 * own accounts are never flagged (D-07).
 */
export const TRADE_CORRELATION_RULES = Object.freeze({
  hedging: Object.freeze<CorrelationRule>({
    windowSeconds: 60,
    volumeTolerance: "0.20",
    minMatchedPairs: 3,
  }),
  copy: Object.freeze<CorrelationRule>({
    windowSeconds: 10,
    volumeTolerance: "0.20",
    minMatchedPairs: 5,
  }),
  lookbackDays: 30,
});

/** Late-committing rows keep their original timestamps; each incremental scan re-reads this
 * much of the previous scan's range. Every write is idempotent, so the overlap is harmless. */
export const FRAUD_SCAN_OVERLAP_SECONDS = 600;

/** Evidence stays small: at most this many matched trade pairs are listed in a flag. */
export const CORRELATION_EVIDENCE_MAX_MATCHES = 50;

export const CORRELATION_FLAG_TYPES = [
  "OWN_ACCOUNT_HEDGING",
  "CROSS_ACCOUNT_HEDGING",
  "CROSS_ACCOUNT_COPY",
] as const;
export type CorrelationFlagType = (typeof CORRELATION_FLAG_TYPES)[number];

/** The rule that decides a flag of this type. */
export function correlationRuleFor(type: CorrelationFlagType): CorrelationRule {
  return type === "CROSS_ACCOUNT_COPY"
    ? TRADE_CORRELATION_RULES.copy
    : TRADE_CORRELATION_RULES.hedging;
}

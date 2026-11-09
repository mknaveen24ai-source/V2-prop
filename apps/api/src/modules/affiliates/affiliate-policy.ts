/**
 * Affiliate commission policy (PV-ROLLING-MODEL-002 spec 18.2, D6, D7, D8, D13; design 2 and 4.1).
 *
 * Pure functions only: no database, no clock, no floating point. Money is 8-decimal-place strings,
 * rounded half-up exactly as the SQL `round(basis * rate / 100, 8)` (the events CHECK enforces it).
 */
import {
  moneyFromString,
  moneyToString,
  roundMoney,
  type MoneyDecimal,
} from "@propfirm/shared/pricing";

export const AFFILIATE_POLICY_VERSION = 1 as const;

export interface AffiliateTier {
  readonly tier: number;
  /** Inclusive lower bound of lifetime settled attributed renewals. */
  readonly minRenewals: bigint;
  /** Inclusive upper bound, `null` for the open top tier. */
  readonly maxRenewals: bigint | null;
  /** Default renewal commission rate in percent, 8 dp. */
  readonly rate: string;
}

/** 0-49 5%, 50-99 10%, 100-199 15%, 200-499 20%, 500-999 25%, 1000-1999 30%, 2000-4999 35%, 5000+ 40%. */
export const TIERS: readonly AffiliateTier[] = Object.freeze(
  [
    { tier: 0, minRenewals: 0n, maxRenewals: 49n, rate: "5.00000000" },
    { tier: 1, minRenewals: 50n, maxRenewals: 99n, rate: "10.00000000" },
    { tier: 2, minRenewals: 100n, maxRenewals: 199n, rate: "15.00000000" },
    { tier: 3, minRenewals: 200n, maxRenewals: 499n, rate: "20.00000000" },
    { tier: 4, minRenewals: 500n, maxRenewals: 999n, rate: "25.00000000" },
    { tier: 5, minRenewals: 1000n, maxRenewals: 1999n, rate: "30.00000000" },
    { tier: 6, minRenewals: 2000n, maxRenewals: 4999n, rate: "35.00000000" },
    { tier: 7, minRenewals: 5000n, maxRenewals: null, rate: "40.00000000" },
  ].map((row) => Object.freeze(row)),
);

/** Protected rates: not tiered, not overridable (D8). */
export const PROTECTED = Object.freeze({
  FIRST_PURCHASE: "40.00000000",
  REACTIVATION: "10.00000000",
} as const);

export type CommissionCategory =
  "FIRST_PURCHASE" | "FIRST_PURCHASE_MULTIWEEK" | "ORDINARY_RENEWAL" | "REACTIVATION";

/** Categories that can appear on a commission event (multiweek is split by the D18 allocation). */
export type EventCategory = "FIRST_PURCHASE" | "ORDINARY_RENEWAL" | "REACTIVATION";

export type AffiliatePolicyErrorCode =
  | "AFFILIATE_POLICY_INPUT_INVALID"
  | "CATEGORY_POLICY_REQUIRED"
  | "PROTECTED_RATE_NOT_OVERRIDABLE"
  | "OVERRIDE_RATE_INVALID";

export class AffiliatePolicyError extends Error {
  readonly code: AffiliatePolicyErrorCode;
  constructor(code: AffiliatePolicyErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "AffiliatePolicyError";
    this.code = code;
  }
}

function invalid(detail: string): AffiliatePolicyError {
  return new AffiliatePolicyError("AFFILIATE_POLICY_INPUT_INVALID", detail);
}

function validWeeks(weeks: number): number {
  if (!Number.isSafeInteger(weeks) || weeks < 1) throw invalid("weeks must be a positive integer");
  return weeks;
}

/** Tier (0..7) for lifetime settled attributed renewals. Parity with SQL `affiliate_lifetime_tier`. */
export function tierForCount(count: bigint): number {
  if (typeof count !== "bigint" || count < 0n) throw invalid("renewal count must be a bigint >= 0");
  for (let index = TIERS.length - 1; index >= 0; index -= 1) {
    const row = TIERS[index];
    if (row !== undefined && count >= row.minRenewals) return row.tier;
  }
  throw invalid("no tier");
}

/** Default renewal rate (percent, 8 dp) of a tier. Parity with SQL `affiliate_default_rate`. */
export function defaultRate(tier: number): string {
  const row = Number.isInteger(tier) ? TIERS[tier] : undefined;
  if (row === undefined) throw invalid("tier must be 0..7");
  return row.rate;
}

/** `round_half_up_8dp(basis * rate / 100)`: equals SQL `round(basis * rate / 100, 8)` for basis >= 0. */
export function commissionAmount(basis: string, rate: string): string {
  const base = roundMoney(moneyFromString(basis));
  const percent = moneyFromString(rate);
  if (base.isNegative()) throw invalid("basis cannot be negative");
  if (percent.isNegative() || percent.gt(100)) throw invalid("rate must be 0..100");
  return moneyToString(base.times(percent).dividedBy(100));
}

export interface CommissionCategoryInput {
  readonly kind: "PURCHASE" | "RENEWAL";
  readonly scope: "EVALUATION" | "FUNDED";
  /** True when the subscription's coverage had already expired at the instant of issuance. */
  readonly coverageExpired: boolean;
  readonly weeks: number;
  /** Optional proof when classifying a returning attributed purchase. */
  readonly firstPurchaseEligibility?: "ELIGIBLE" | "CONSUMED" | "UNPROVEN";
  /**
   * G4 (D18): the ACTIVE category policy's `first_funded_activation_category`, read by the caller.
   * Only a Funded-scope PURCHASE consults it; `null` or absent refuses (no default is invented).
   */
  readonly firstFundedActivationCategory?: FirstFundedActivationCategory | null;
}

/** The categories the policy column accepts for the first Funded activation (0063 CHECK). */
export type FirstFundedActivationCategory = "FIRST_PURCHASE" | "ORDINARY_RENEWAL" | "REACTIVATION";

/**
 * The single place the commission category of a new obligation is decided.
 *
 * FD-1: PURCHASE requires the caller's buyer/profile eligibility proof before classification.
 * A returning attributed purchase has no approved category and must be refused, never reclassified.
 * FD-2: expired Funded renewals stay blocked pending the founder's replacement definition.
 *
 * A Funded-scope PURCHASE (first Funded activation) is gate G4 (Phase 6): it takes the category the
 * ACTIVE policy names (`firstFundedActivationCategory`); unset refuses with `CATEGORY_POLICY_REQUIRED`
 * and nothing defaults. FIRST_PURCHASE with weeks above 1 follows the G2 multiweek rule.
 */
export function classifyCommissionCategory(input: CommissionCategoryInput): CommissionCategory {
  const weeks = validWeeks(input.weeks);
  if (input.kind === "PURCHASE") {
    if (
      input.firstPurchaseEligibility !== undefined &&
      input.firstPurchaseEligibility !== "ELIGIBLE"
    )
      throw new AffiliatePolicyError(
        "CATEGORY_POLICY_REQUIRED",
        "returning attributed purchase (FD-1)",
      );
    if (input.scope !== "EVALUATION") {
      const configured = input.firstFundedActivationCategory;
      if (configured === undefined || configured === null)
        throw new AffiliatePolicyError("CATEGORY_POLICY_REQUIRED", "first Funded activation (G4)");
      if (configured === "FIRST_PURCHASE")
        return weeks === 1 ? "FIRST_PURCHASE" : "FIRST_PURCHASE_MULTIWEEK";
      if (configured === "ORDINARY_RENEWAL" || configured === "REACTIVATION") return configured;
      throw invalid("firstFundedActivationCategory is not a known category");
    }
    return weeks === 1 ? "FIRST_PURCHASE" : "FIRST_PURCHASE_MULTIWEEK";
  }
  if (input.kind === "RENEWAL") {
    if (input.scope === "FUNDED" && input.coverageExpired)
      throw new AffiliatePolicyError(
        "CATEGORY_POLICY_REQUIRED",
        "Funded reactivation definition (FD-2)",
      );
    return "ORDINARY_RENEWAL";
  }
  throw invalid("kind must be PURCHASE or RENEWAL");
}

export interface StartingTierSettlementInput {
  /** Lifetime settled attributed renewals before this payment (read under the progress row lock). */
  readonly countBefore: bigint;
  /** Weeks allocated to this part of the payment. */
  readonly weeks: number;
  readonly category: EventCategory;
  /** Captured ordinary-renewal override, percent 0..100 inclusive; `null` when none. */
  readonly overrideRate: string | null;
  /** Net collected revenue allocated to this part (after discount), 8 dp, never negative. */
  readonly basis: string;
  /**
   * Required when `category` is REACTIVATION (gate G3): whether a reactivation adds its weeks to the
   * lifetime count. `null`/absent refuses with `CATEGORY_POLICY_REQUIRED`; ignored otherwise.
   */
  readonly reactivationCountsTowardRenewals?: boolean | null;
}

export interface StartingTierSettlement {
  readonly tierBefore: number;
  readonly tierAfter: number;
  /** Default rate of `tierBefore` (stored on every event, also for protected categories). */
  readonly defaultRate: string;
  readonly effectiveRate: string;
  readonly countedWeeks: number;
  readonly countAfter: bigint;
  readonly commission: string;
}

/**
 * One starting tier for the whole payment (D6): the rate is the tier at `countBefore`, even when the
 * N weeks cross a threshold. Example: 49 + 4 weeks = 53 renewals at 5% on the whole basis, tier
 * after = 1 (the next renewal earns 10%). FIRST_PURCHASE: 40%, counts 0. REACTIVATION: 10%, counts 0
 * or all weeks per gate G3. ORDINARY_RENEWAL: `override ?? tier default`, counts all weeks.
 */
export function startingTierSettlement(input: StartingTierSettlementInput): StartingTierSettlement {
  const weeks = validWeeks(input.weeks);
  const tierBefore = tierForCount(input.countBefore);
  const tierDefault = defaultRate(tierBefore);
  let effectiveRate: string;
  let countedWeeks: number;
  switch (input.category) {
    case "FIRST_PURCHASE":
      if (input.overrideRate !== null)
        throw new AffiliatePolicyError("PROTECTED_RATE_NOT_OVERRIDABLE", "FIRST_PURCHASE");
      effectiveRate = PROTECTED.FIRST_PURCHASE;
      countedWeeks = 0;
      break;
    case "REACTIVATION":
      if (input.overrideRate !== null)
        throw new AffiliatePolicyError("PROTECTED_RATE_NOT_OVERRIDABLE", "REACTIVATION");
      if (typeof input.reactivationCountsTowardRenewals !== "boolean")
        throw new AffiliatePolicyError("CATEGORY_POLICY_REQUIRED", "reactivation count rule (G3)");
      effectiveRate = PROTECTED.REACTIVATION;
      countedWeeks = input.reactivationCountsTowardRenewals ? weeks : 0;
      break;
    case "ORDINARY_RENEWAL":
      effectiveRate =
        input.overrideRate === null ? tierDefault : validOverrideRate(input.overrideRate);
      countedWeeks = weeks;
      break;
    default:
      throw invalid("unknown category");
  }
  const countAfter = input.countBefore + BigInt(countedWeeks);
  return Object.freeze({
    tierBefore,
    tierAfter: tierForCount(countAfter),
    defaultRate: tierDefault,
    effectiveRate,
    countedWeeks,
    countAfter,
    commission: commissionAmount(input.basis, effectiveRate),
  });
}

function validOverrideRate(rate: string): string {
  const parsed: MoneyDecimal = moneyFromString(rate);
  if (parsed.isNegative() || parsed.gt(100))
    throw new AffiliatePolicyError("OVERRIDE_RATE_INVALID", "override must be 0..100 inclusive");
  if (!parsed.equals(roundMoney(parsed)))
    throw new AffiliatePolicyError("OVERRIDE_RATE_INVALID", "override has more than 8 decimals");
  return moneyToString(parsed);
}

/**
 * Splits `basis` over weighted parts: each part gets `round_half_up_8dp(basis * weeks_i / sum weeks)`
 * (never more than what remains) and the last part takes the residual, so the parts sum to `basis`
 * exactly and no part is negative.
 */
export function allocateCommission<P extends { readonly weeks: number }>(
  basis: string,
  parts: readonly P[],
): readonly (P & { readonly basis: string })[] {
  if (parts.length === 0) throw invalid("at least one part is required");
  const total = roundMoney(moneyFromString(basis));
  if (total.isNegative()) throw invalid("basis cannot be negative");
  let weekSum = 0;
  for (const part of parts) weekSum += validWeeks(part.weeks);
  if (!Number.isSafeInteger(weekSum)) throw invalid("weeks out of range");
  let remaining = total;
  return parts.map((part, index) => {
    let share: MoneyDecimal;
    if (index === parts.length - 1) {
      share = remaining;
    } else {
      share = roundMoney(total.times(part.weeks).dividedBy(weekSum));
      if (share.gt(remaining)) share = remaining;
    }
    remaining = remaining.minus(share);
    return Object.freeze({ ...part, basis: moneyToString(share) });
  });
}

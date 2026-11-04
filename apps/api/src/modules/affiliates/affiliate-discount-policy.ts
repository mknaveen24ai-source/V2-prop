/**
 * Affiliate discount resolution (PV-ROLLING-MODEL-002 spec 18.5, D9, D10; design 2.1 gate G1, OI-6).
 *
 * Pure: the caller loads the ACTIVE global and code versions (under `FOR SHARE`) and passes them in.
 * The higher actual USD discount wins; discounts never stack; percentages and fixed amounts are
 * compared only as USD on the same gross. An equal amount chooses the code version (OI-6). No ACTIVE
 * complete eligible version means no discount; an ACTIVE version that is not valid refuses with
 * `DISCOUNT_CONFIG_INVALID` and never falls back to another promotion.
 */
import {
  RollingQuoteError,
  fixedDiscount,
  moneyFromString,
  moneyToString,
  netAmount,
  percentDiscount,
  roundMoney,
} from "@propfirm/shared/pricing";

export type AffiliateDiscountPurpose = "PURCHASE" | "RENEWAL" | "REACTIVATION";
export type AffiliateDiscountSource = "NONE" | "AFFILIATE_GLOBAL" | "AFFILIATE_CODE";

const PLANS = ["ONE_STEP", "TWO_STEP"] as const;
const SIZES = ["10000", "25000", "50000", "100000", "200000"] as const;
const PURPOSES = ["PURCHASE", "RENEWAL", "REACTIVATION"] as const;

/** A row of `affiliate_discount_versions` (D10 configuration), camelCase, `NUMERIC` as text. */
export interface AffiliateDiscountVersion {
  readonly id: string;
  readonly scope: "GLOBAL" | "CODE";
  readonly status: "DRAFT" | "ACTIVE" | "SUPERSEDED" | "DISABLED";
  readonly discountType: "PERCENTAGE" | "FIXED" | null;
  readonly value: string | null;
  readonly capKind: "NONE" | "USD_MAX" | null;
  readonly capUsd: string | null;
  readonly validFrom: Date | null;
  readonly validUntil: Date | null;
  readonly eligiblePlans: readonly string[] | null;
  /** `NUMERIC(24,8)` text per size, e.g. `"10000.00000000"`. */
  readonly eligibleSizes: readonly string[] | null;
  readonly eligiblePurposes: readonly string[] | null;
}

export interface ResolveAffiliateDiscountInput {
  readonly gross: string;
  readonly plan: string;
  readonly size: string;
  readonly purpose: AffiliateDiscountPurpose;
  readonly now: Date;
  readonly global: AffiliateDiscountVersion | null;
  readonly code: AffiliateDiscountVersion | null;
}

export interface AffiliateDiscountResolution {
  readonly source: AffiliateDiscountSource;
  readonly versionId: string | null;
  /** USD, 8 dp (`"0.00000000"` for NONE). */
  readonly discount: string;
  /** gross - discount, 8 dp, strictly positive. */
  readonly net: string;
}

export class AffiliateDiscountConfigError extends Error {
  readonly code = "DISCOUNT_CONFIG_INVALID" as const;
  constructor(detail: string) {
    super(`DISCOUNT_CONFIG_INVALID: ${detail}`);
    this.name = "AffiliateDiscountConfigError";
  }
}

function sizeKey(value: string): string {
  try {
    const parsed = moneyFromString(value);
    return parsed.isInteger() ? parsed.toFixed(0) : `non-integer:${value}`;
  } catch {
    return `invalid:${value}`;
  }
}

function includesOnly(values: readonly string[], allowed: readonly string[]): boolean {
  return values.length > 0 && values.every((value) => allowed.includes(value));
}

/** Completeness and shape check of an ACTIVE version, independent of the invoice. */
function validateShape(
  version: AffiliateDiscountVersion,
  expectedScope: "GLOBAL" | "CODE",
): asserts version is AffiliateDiscountVersion & {
  discountType: "PERCENTAGE" | "FIXED";
  value: string;
  capKind: "NONE" | "USD_MAX";
  validFrom: Date;
  eligiblePlans: readonly string[];
  eligibleSizes: readonly string[];
  eligiblePurposes: readonly string[];
} {
  const fail = (detail: string): never => {
    throw new AffiliateDiscountConfigError(`${version.id}: ${detail}`);
  };
  if (version.scope !== expectedScope) fail("scope does not match its slot");
  if (version.discountType !== "PERCENTAGE" && version.discountType !== "FIXED")
    fail("discount type missing");
  if (version.value === null) fail("value missing");
  let value;
  try {
    value = moneyFromString(version.value as string);
  } catch {
    return fail("value is not a finite decimal");
  }
  if (value.lte(0)) fail("value must be positive");
  if (version.discountType === "PERCENTAGE" && value.gt(100)) fail("percentage above 100");
  if (version.capKind !== "NONE" && version.capKind !== "USD_MAX") fail("cap kind missing");
  if (version.capKind === "USD_MAX") {
    if (version.discountType !== "PERCENTAGE") fail("a fixed discount cannot carry a cap");
    if (version.capUsd === null) fail("cap missing");
    try {
      if (moneyFromString(version.capUsd as string).lte(0)) fail("cap must be positive");
    } catch (error) {
      if (error instanceof AffiliateDiscountConfigError) throw error;
      fail("cap is not a finite decimal");
    }
  } else if (version.capUsd !== null) {
    fail("cap set while cap kind is NONE");
  }
  if (!(version.validFrom instanceof Date) || !Number.isFinite(version.validFrom.getTime()))
    fail("valid_from missing");
  if (
    version.validUntil !== null &&
    (!(version.validUntil instanceof Date) ||
      !Number.isFinite(version.validUntil.getTime()) ||
      version.validUntil.getTime() <= (version.validFrom as Date).getTime())
  )
    fail("valid_until must be after valid_from");
  if (version.eligiblePlans === null || !includesOnly(version.eligiblePlans, PLANS))
    fail("eligible plans missing or unknown");
  if (version.eligibleSizes === null) return fail("eligible sizes missing");
  if (!includesOnly(version.eligibleSizes.map(sizeKey), SIZES))
    fail("eligible sizes missing or unknown");
  if (version.eligiblePurposes === null || !includesOnly(version.eligiblePurposes, PURPOSES))
    fail("eligible purposes missing or unknown");
}

function eligible(
  version: AffiliateDiscountVersion,
  input: ResolveAffiliateDiscountInput,
): boolean {
  const at = input.now.getTime();
  const from = (version.validFrom as Date).getTime();
  if (at < from) return false;
  if (version.validUntil !== null && at >= version.validUntil.getTime()) return false;
  if (!(version.eligiblePlans as readonly string[]).includes(input.plan)) return false;
  if (!(version.eligiblePurposes as readonly string[]).includes(input.purpose)) return false;
  const size = sizeKey(input.size);
  return (version.eligibleSizes as readonly string[]).some((entry) => sizeKey(entry) === size);
}

interface Candidate {
  readonly source: "AFFILIATE_GLOBAL" | "AFFILIATE_CODE";
  readonly versionId: string;
  readonly discount: string;
}

function candidateFor(
  version: AffiliateDiscountVersion | null,
  slot: "GLOBAL" | "CODE",
  input: ResolveAffiliateDiscountInput,
): Candidate | null {
  // A DRAFT, SUPERSEDED or DISABLED version is never a candidate (D10: nothing incomplete applies).
  if (version === null || version.status !== "ACTIVE") return null;
  validateShape(version, slot);
  if (!eligible(version, input)) return null;
  let discount: string;
  try {
    discount =
      version.discountType === "PERCENTAGE"
        ? percentDiscount(
            input.gross,
            version.value,
            version.capKind === "USD_MAX" ? version.capUsd : null,
          )
        : fixedDiscount(input.gross, version.value);
  } catch (error) {
    if (error instanceof RollingQuoteError)
      throw new AffiliateDiscountConfigError(`${version.id}: ${error.code}`);
    throw error;
  }
  const amount = roundMoney(moneyFromString(discount));
  if (amount.lte(0)) throw new AffiliateDiscountConfigError(`${version.id}: discount is zero`);
  if (amount.gte(roundMoney(moneyFromString(input.gross))))
    throw new AffiliateDiscountConfigError(`${version.id}: discount is not below the gross`);
  return {
    source: slot === "GLOBAL" ? "AFFILIATE_GLOBAL" : "AFFILIATE_CODE",
    versionId: version.id,
    discount: moneyToString(amount),
  };
}

export function resolveAffiliateDiscount(
  input: ResolveAffiliateDiscountInput,
): AffiliateDiscountResolution {
  if (!(input.now instanceof Date) || !Number.isFinite(input.now.getTime()))
    throw new AffiliateDiscountConfigError("now is not a valid instant");
  const gross = moneyToString(roundMoney(moneyFromString(input.gross)));
  const global = candidateFor(input.global, "GLOBAL", input);
  const code = candidateFor(input.code, "CODE", input);
  let winner: Candidate | null = global;
  if (code !== null) {
    // Higher actual USD discount wins; a tie goes to the code version (OI-6).
    winner =
      global === null || moneyFromString(code.discount).gte(moneyFromString(global.discount))
        ? code
        : global;
  }
  if (winner === null)
    return Object.freeze({
      source: "NONE" as const,
      versionId: null,
      discount: "0.00000000",
      net: gross,
    });
  return Object.freeze({
    source: winner.source,
    versionId: winner.versionId,
    discount: winner.discount,
    net: netAmount(gross, winner.discount),
  });
}

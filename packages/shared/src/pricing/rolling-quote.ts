/**
 * Rolling subscription quote arithmetic (PV-ROLLING-MODEL-002 spec 4.1, 9.1, 18.5, D9, D11).
 *
 * Money is carried as canonical decimal strings with exactly 8 decimal places (`NUMERIC(24,8)`).
 * Every rounding is `ROUND_HALF_UP` to 8 decimal places and every operation runs on a private
 * Decimal constructor with a fixed precision, so global `Decimal.set` calls elsewhere cannot change
 * a result. No JavaScript number ever carries money; `weeks` is the only number accepted.
 */
import { createHash } from "node:crypto";
import { Decimal } from "decimal.js";
import { decimalFromString } from "../decimal/index.js";

export const MONEY_SCALE = 8 as const;

/** Private constructor: 64 significant digits (NUMERIC(24,8) products never lose digits), half-up. */
const Money = Decimal.clone({ precision: 64, rounding: Decimal.ROUND_HALF_UP });
export type MoneyDecimal = InstanceType<typeof Money>;

const MONEY_LIMIT = new Money("10000000000000000"); // 10^16: NUMERIC(24,8) has 16 integer digits

export type QuoteErrorCode =
  "QUOTE_INPUT_INVALID" | "QUOTE_NET_NOT_POSITIVE" | "QUOTE_DISCOUNT_INVALID";

export class RollingQuoteError extends Error {
  readonly code: QuoteErrorCode;
  constructor(code: QuoteErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "RollingQuoteError";
    this.code = code;
  }
}

/** Parses a canonical, finite, plain decimal string into the money Decimal. Never accepts a number. */
export function moneyFromString(value: string): MoneyDecimal {
  if (typeof value !== "string") throw new RollingQuoteError("QUOTE_INPUT_INVALID", "not a string");
  let parsed;
  try {
    parsed = decimalFromString(value);
  } catch {
    throw new RollingQuoteError("QUOTE_INPUT_INVALID", "not a canonical decimal string");
  }
  const money = new Money(parsed);
  if (money.abs().gte(MONEY_LIMIT)) throw new RollingQuoteError("QUOTE_INPUT_INVALID", "range");
  return money;
}

/** Rounds half-up to 8 decimal places. */
export function roundMoney(value: MoneyDecimal): MoneyDecimal {
  if (!value.isFinite()) throw new RollingQuoteError("QUOTE_INPUT_INVALID", "not finite");
  const rounded = value.toDecimalPlaces(MONEY_SCALE, Decimal.ROUND_HALF_UP);
  if (rounded.abs().gte(MONEY_LIMIT)) throw new RollingQuoteError("QUOTE_INPUT_INVALID", "range");
  return rounded;
}

/** Serializes as an 8-decimal-place string (after half-up rounding). */
export function moneyToString(value: MoneyDecimal): string {
  return roundMoney(value).toFixed(MONEY_SCALE);
}

/** Normalizes an input money string to 8 dp half-up (`"14.99"` -> `"14.99000000"`). */
export function normalizeMoney(value: string): string {
  return moneyToString(moneyFromString(value));
}

function positiveMoney(value: string, field: string): MoneyDecimal {
  const parsed = roundMoney(moneyFromString(value));
  if (!parsed.isPositive() || parsed.isZero())
    throw new RollingQuoteError("QUOTE_INPUT_INVALID", `${field} must be positive`);
  return parsed;
}

function validWeeks(weeks: number): number {
  if (!Number.isSafeInteger(weeks) || weeks < 1)
    throw new RollingQuoteError("QUOTE_INPUT_INVALID", "weeks must be a positive integer");
  return weeks;
}

/** gross = unit price x weeks, 8 dp half-up. No upper cap on weeks is approved (spec 4.1). */
export function grossAmount(unit: string, weeks: number): string {
  return moneyToString(positiveMoney(unit, "unit").times(validWeeks(weeks)));
}

/**
 * Percentage discount in USD: `round_half_up_8dp(gross * pct / 100)`, then capped by `capUsd` when
 * one is set (the cap applies before any comparison with another discount). `pct` must be in (0, 100].
 */
export function percentDiscount(gross: string, pct: string, capUsd: string | null): string {
  const base = positiveMoney(gross, "gross");
  const percent = moneyFromString(pct);
  if (percent.lte(0) || percent.gt(100))
    throw new RollingQuoteError("QUOTE_DISCOUNT_INVALID", "percentage must be in (0, 100]");
  let discount = roundMoney(base.times(percent).dividedBy(100));
  if (capUsd !== null) {
    const cap = positiveMoney(capUsd, "cap");
    if (discount.gt(cap)) discount = cap;
  }
  return moneyToString(discount);
}

/** Fixed USD discount for the whole invoice (once, not per week). Must be positive. */
export function fixedDiscount(gross: string, value: string): string {
  positiveMoney(gross, "gross");
  const discount = roundMoney(moneyFromString(value));
  if (discount.lte(0))
    throw new RollingQuoteError("QUOTE_DISCOUNT_INVALID", "fixed discount must be positive");
  return moneyToString(discount);
}

/** net = gross - discount. A net that is not strictly positive is refused (no free Funded, D9/18.5). */
export function netAmount(gross: string, discount: string): string {
  const base = positiveMoney(gross, "gross");
  const reduction = roundMoney(moneyFromString(discount));
  if (reduction.isNegative())
    throw new RollingQuoteError("QUOTE_DISCOUNT_INVALID", "discount cannot be negative");
  const net = base.minus(reduction);
  if (net.lte(0)) throw new RollingQuoteError("QUOTE_NET_NOT_POSITIVE");
  return moneyToString(net);
}

export interface QuoteFingerprintFields {
  readonly userId: string;
  readonly kind: string;
  readonly targetId: string | null;
  readonly plan: string;
  readonly size: string;
  readonly weeks: number;
  readonly couponCode: string | null;
  readonly affiliateCode: string | null;
}

/**
 * sha256 hex of the canonical JSON (keys sorted, no whitespace) of the quote request fields.
 * `size` is normalized to 8 dp so `"10000"` and `"10000.00000000"` fingerprint identically.
 */
export function quoteFingerprint(fields: QuoteFingerprintFields): string {
  const canonical = {
    affiliateCode: fields.affiliateCode,
    couponCode: fields.couponCode,
    kind: fields.kind,
    plan: fields.plan,
    size: normalizeMoney(fields.size),
    targetId: fields.targetId,
    userId: fields.userId,
    weeks: validWeeks(fields.weeks),
  };
  // Keys above are already in sorted order; JSON.stringify keeps insertion order.
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

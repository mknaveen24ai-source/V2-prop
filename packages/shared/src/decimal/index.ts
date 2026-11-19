import { Decimal } from "decimal.js";

const DECIMAL_STRING_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

/**
 * Significant digits kept by every arithmetic result (`plus`, `minus`, `times`, `dividedBy`, ...)
 * on a value from {@link decimalFromString}. NUMERIC(24,8) has at most 24 significant digits, so
 * the product of two such values (at most 48 digits) is exact; only a non-terminating quotient,
 * or a chain of three or more such factors, is rounded at the 64th significant digit.
 */
export const DECIMAL_PRECISION = 64;

/**
 * Rounding mode used at {@link DECIMAL_PRECISION} and by `toDecimalPlaces(dp)` when the caller
 * passes no mode: half up, away from zero, the same as PostgreSQL `round(numeric, scale)`.
 * Founder rounding rules (for example D-53 round-up for USDT, D-65 half-up floors) pass an
 * explicit mode and are unaffected by this default.
 */
export const DECIMAL_ROUNDING = Decimal.ROUND_HALF_UP;

/**
 * Private constructor. `defaults: true` starts from decimal.js defaults instead of copying the
 * process-wide constructor, so a `Decimal.set` anywhere (before or after this module loads)
 * cannot change a money result. Clones share decimal.js's prototype, so `instanceof Decimal` and
 * mixing with other decimal.js constructors keep working; an operation uses the configuration of
 * its left operand. `toFixed()` without arguments never uses exponent notation, so no exponent
 * limit is needed for serialization.
 */
const PolicyDecimal = Decimal.clone({
  defaults: true,
  precision: DECIMAL_PRECISION,
  rounding: DECIMAL_ROUNDING,
});

export type DecimalValue = Decimal;

/** Creates an exact Decimal from a canonical, plain decimal string. */
export function decimalFromString(value: string): DecimalValue {
  if (!DECIMAL_STRING_PATTERN.test(value)) {
    throw new TypeError("Value must be a canonical decimal string.");
  }

  const decimal = new PolicyDecimal(value);

  if (!decimal.isFinite()) {
    throw new RangeError("Decimal value must be finite.");
  }

  return decimal;
}

/** Serializes without choosing a scale or applying rounding. */
export function decimalToString(value: DecimalValue): string {
  if (!value.isFinite()) {
    throw new RangeError("Decimal value must be finite.");
  }

  return value.toFixed();
}

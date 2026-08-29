import { Decimal } from "decimal.js";

const DECIMAL_STRING_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

export type DecimalValue = Decimal;

/** Creates an exact Decimal from a canonical, plain decimal string. */
export function decimalFromString(value: string): DecimalValue {
  if (!DECIMAL_STRING_PATTERN.test(value)) {
    throw new TypeError("Value must be a canonical decimal string.");
  }

  const decimal = new Decimal(value);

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

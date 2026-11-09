import type { JsonValue } from "@propfirm/contracts/api";
import { decimalFromString } from "@propfirm/shared/decimal";

/** The scalar shapes of the Admin evidence contracts (`ruleValueSchema`): never nested. */
export type AdminEvidenceScalar = string | number | boolean | null;

const MAX_VALUE_LENGTH = 200;

/**
 * Projects a stored JSON evidence object into the flat, scalar-only record the Admin contracts
 * accept. Nested objects become dotted keys (`sourceVersions.challenge`); arrays become indexed
 * keys; over-long strings are replaced by their length-bounded prefix so a contract parse cannot
 * fail on evidence size. Values are never reinterpreted: decimals stay strings, null stays null.
 */
export function flattenAdminEvidence(
  value: JsonValue | undefined,
  prefix = "",
  into: Record<string, AdminEvidenceScalar> = {},
): Record<string, AdminEvidenceScalar> {
  if (value === undefined) return into;
  if (value !== null && typeof value === "object") {
    const entries: [string, JsonValue][] = Array.isArray(value)
      ? (value as JsonValue[]).map((item, index): [string, JsonValue] => [String(index), item])
      : Object.entries(value);
    for (const [key, child] of entries)
      flattenAdminEvidence(child, prefix === "" ? key : `${prefix}.${key}`, into);
    return into;
  }
  if (prefix === "") return into;
  into[prefix] =
    typeof value === "string" && value.length > MAX_VALUE_LENGTH
      ? value.slice(0, MAX_VALUE_LENGTH)
      : value;
  return into;
}

const TRADE_DECIMAL = /^-?(?:0|[1-9]\d{0,23})(?:\.\d{1,12})?$/;

/**
 * Bounds a computed ratio (consistency, scalping percent) to the contract's twelve decimals with
 * exact decimal rounding (half-up); anything already within the contract is returned untouched.
 * Never reads a JavaScript number.
 */
export function boundedContractDecimal(value: string | null): string | null {
  if (value === null || TRADE_DECIMAL.test(value)) return value;
  if (!/^-?\d+\.\d+$/.test(value)) return value;
  return decimalFromString(value).toDecimalPlaces(12, 4).toFixed();
}

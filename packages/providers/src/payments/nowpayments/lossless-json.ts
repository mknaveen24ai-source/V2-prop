import { z } from "zod";
import { PaymentProviderError } from "../payment-provider.js";

/** A JSON number kept as the exact source token (never converted to a JS number). */
export class LosslessNumber {
  constructor(readonly raw: string) {}
  toJSON(): string {
    return this.raw;
  }
}

export type LosslessValue =
  | null
  | boolean
  | string
  | LosslessNumber
  | readonly LosslessValue[]
  | { readonly [key: string]: LosslessValue };

export interface LosslessParseOptions {
  /** Maximum container nesting depth. Default 16. */
  readonly maxDepth?: number;
  /** Maximum source length in UTF-16 code units. Default 1,048,576. */
  readonly maxLength?: number;
}

const NUMBER_TOKEN = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const WHITESPACE = new Set([" ", "\t", "\n", "\r"]);

export class LosslessJsonError extends Error {
  override readonly name = "LosslessJsonError";
}

/**
 * Strict RFC 8259 parser. Numbers become {@link LosslessNumber}; duplicate object keys, trailing
 * content, NaN/Infinity, leading zeros and nesting beyond the depth limit are rejected. Objects
 * have a null prototype so a `__proto__` key is plain data.
 */
export function parseLosslessJson(
  source: string,
  options: LosslessParseOptions = {},
): LosslessValue {
  const maxDepth = options.maxDepth ?? 16;
  const maxLength = options.maxLength ?? 1_048_576;
  if (source.length > maxLength) throw new LosslessJsonError("JSON document is too large");
  let position = 0;

  const skip = (): void => {
    while (position < source.length && WHITESPACE.has(source.charAt(position))) position += 1;
  };

  const value = (depth: number): LosslessValue => {
    skip();
    const char = source.charAt(position);
    if (char === "{") return object(depth + 1);
    if (char === "[") return array(depth + 1);
    if (char === '"') return string();
    if (char === "-" || (char >= "0" && char <= "9")) return number();
    for (const [literal, result] of [
      ["true", true],
      ["false", false],
      ["null", null],
    ] as const) {
      if (source.startsWith(literal, position)) {
        position += literal.length;
        return result;
      }
    }
    throw new LosslessJsonError("Unexpected token in JSON document");
  };

  const string = (): string => {
    const start = position;
    position += 1;
    while (position < source.length) {
      const char = source.charAt(position);
      if (char === "\\") {
        position += 2;
        continue;
      }
      if (char === '"') {
        position += 1;
        try {
          // JSON.parse on a single string literal is a strict decoder for escapes and controls.
          return JSON.parse(source.slice(start, position)) as string;
        } catch {
          throw new LosslessJsonError("Invalid string in JSON document");
        }
      }
      position += 1;
    }
    throw new LosslessJsonError("Unterminated string in JSON document");
  };

  const number = (): LosslessNumber => {
    NUMBER_TOKEN.lastIndex = position;
    const match = NUMBER_TOKEN.exec(source);
    if (match === null) throw new LosslessJsonError("Invalid number in JSON document");
    position += match[0].length;
    const next = source.charAt(position);
    if (next !== "" && !WHITESPACE.has(next) && next !== "," && next !== "]" && next !== "}") {
      throw new LosslessJsonError("Invalid number in JSON document");
    }
    return new LosslessNumber(match[0]);
  };

  const array = (depth: number): LosslessValue[] => {
    if (depth > maxDepth) throw new LosslessJsonError("JSON document is nested too deeply");
    position += 1;
    const result: LosslessValue[] = [];
    skip();
    if (source.charAt(position) === "]") {
      position += 1;
      return result;
    }
    for (;;) {
      result.push(value(depth));
      skip();
      const char = source.charAt(position);
      position += 1;
      if (char === "]") return result;
      if (char !== ",") throw new LosslessJsonError("Expected , or ] in JSON array");
    }
  };

  const object = (depth: number): { [key: string]: LosslessValue } => {
    if (depth > maxDepth) throw new LosslessJsonError("JSON document is nested too deeply");
    position += 1;
    const result: { [key: string]: LosslessValue } = Object.create(null) as {
      [key: string]: LosslessValue;
    };
    skip();
    if (source.charAt(position) === "}") {
      position += 1;
      return result;
    }
    for (;;) {
      skip();
      if (source.charAt(position) !== '"') throw new LosslessJsonError("Expected object key");
      const key = string();
      if (Object.hasOwn(result, key)) throw new LosslessJsonError("Duplicate key in JSON object");
      skip();
      if (source.charAt(position) !== ":") throw new LosslessJsonError("Expected : after key");
      position += 1;
      result[key] = value(depth);
      skip();
      const char = source.charAt(position);
      position += 1;
      if (char === "}") return result;
      if (char !== ",") throw new LosslessJsonError("Expected , or } in JSON object");
    }
  };

  const result = value(0);
  skip();
  if (position !== source.length) throw new LosslessJsonError("Trailing content in JSON document");
  return result;
}

/** Fractional digits allowed for USD amounts (NUMERIC(24,8)). */
export const USD_SCALE = 8;
/** Integer digits allowed for USD amounts (NUMERIC(24,8)). */
export const USD_INTEGER_DIGITS = 16;
/** Fractional digits allowed for crypto amounts (NUMERIC(38,18)). */
export const CRYPTO_SCALE = 18;
/** Integer digits allowed for crypto amounts (NUMERIC(38,18)). */
export const CRYPTO_INTEGER_DIGITS = 20;

const MAX_EXPONENT = 1_000;
const NUMERIC_STRING = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

function precisionUnsupported(message: string): PaymentProviderError {
  return new PaymentProviderError("PAYMENT_PROVIDER_PRECISION_UNSUPPORTED", message, false);
}

/**
 * Converts one numeric token (JSON number token or numeric string, exponent allowed) to its exact
 * minimal plain decimal string with no float arithmetic. Fractional digits are measured after
 * trailing zeros are removed, so `0.10000000000` is exactly `0.1`. Throws
 * `PAYMENT_PROVIDER_PRECISION_UNSUPPORTED` when the value does not fit the scale or integer width.
 */
export function exactNumeric(token: string, scale: number, integerDigits: number): string {
  if (!NUMERIC_STRING.test(token)) {
    throw new PaymentProviderError(
      "PAYMENT_PROVIDER_BAD_RESPONSE",
      "Provider numeric value is malformed",
      false,
    );
  }
  const negative = token.startsWith("-");
  const unsigned = negative ? token.slice(1) : token;
  const exponentIndex = unsigned.search(/[eE]/);
  const mantissa = exponentIndex === -1 ? unsigned : unsigned.slice(0, exponentIndex);
  const exponent = exponentIndex === -1 ? 0 : Number(unsigned.slice(exponentIndex + 1));
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_EXPONENT) {
    throw precisionUnsupported("Provider numeric exponent is not supported");
  }
  const dot = mantissa.indexOf(".");
  const integerPart = dot === -1 ? mantissa : mantissa.slice(0, dot);
  const fractionPart = dot === -1 ? "" : mantissa.slice(dot + 1);
  let digits = integerPart + fractionPart;
  let pointIndex = integerPart.length + exponent;
  if (pointIndex < 0) {
    digits = "0".repeat(-pointIndex) + digits;
    pointIndex = 0;
  } else if (pointIndex > digits.length) {
    digits += "0".repeat(pointIndex - digits.length);
  }
  const integerText = digits.slice(0, pointIndex).replace(/^0+(?=\d)/, "");
  const fractionText = digits.slice(pointIndex).replace(/0+$/, "");
  const integer = integerText === "" ? "0" : integerText;
  if (fractionText.length > scale) {
    throw precisionUnsupported("Provider numeric value has unsupported precision");
  }
  if (integer !== "0" && integer.length > integerDigits) {
    throw precisionUnsupported("Provider numeric value exceeds the supported range");
  }
  const isZero = integer === "0" && fractionText === "";
  if (negative && !isZero) {
    throw new PaymentProviderError(
      "PAYMENT_PROVIDER_BAD_RESPONSE",
      "Provider numeric value must not be negative",
      false,
    );
  }
  return fractionText === "" ? integer : `${integer}.${fractionText}`;
}

/** Zod schema: a JSON number token or numeric string, kept as its exact raw token text. */
export const numericToken = z
  .union([z.instanceof(LosslessNumber), z.string()])
  .transform((value, context) => {
    const token = typeof value === "string" ? value.trim() : value.raw;
    if (!NUMERIC_STRING.test(token)) {
      context.addIssue({ code: "custom", message: "Expected a numeric token" });
      return z.NEVER;
    }
    return token;
  });

/** Zod schema: provider identifier as an exact string (string, or integer token kept verbatim). */
export const idToken = z
  .union([z.instanceof(LosslessNumber), z.string()])
  .transform((value, context) => {
    const text = typeof value === "string" ? value : value.raw;
    if (typeof value !== "string" && !/^(?:0|[1-9]\d*)$/.test(text)) {
      context.addIssue({ code: "custom", message: "Expected an integer identifier" });
      return z.NEVER;
    }
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(text)) {
      context.addIssue({ code: "custom", message: "Expected a safe identifier" });
      return z.NEVER;
    }
    return text;
  });

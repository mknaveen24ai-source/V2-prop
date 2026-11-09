import { describe, expect, it } from "vitest";
import { PaymentProviderError } from "../payment-provider.js";
import {
  CRYPTO_INTEGER_DIGITS,
  CRYPTO_SCALE,
  LosslessNumber,
  USD_INTEGER_DIGITS,
  USD_SCALE,
  exactNumeric,
  idToken,
  numericToken,
  parseLosslessJson,
} from "./lossless-json.js";

const usd = (token: string): string => exactNumeric(token, USD_SCALE, USD_INTEGER_DIGITS);
const crypto = (token: string): string => exactNumeric(token, CRYPTO_SCALE, CRYPTO_INTEGER_DIGITS);

function codeOf(action: () => unknown): string {
  try {
    action();
  } catch (error: unknown) {
    if (error instanceof PaymentProviderError) return error.code;
    throw error;
  }
  return "NO_ERROR";
}

describe("NP-B1 lossless JSON parser", () => {
  it("keeps number tokens raw and strings exact", () => {
    const value = parseLosslessJson(
      '{"id":9007199254740993,"price":9.00,"tiny":1e-7,"neg":-0.0,"s":"a/b","list":[1,2.50],"t":true,"n":null}',
    ) as Record<string, unknown>;
    expect(value["id"]).toBeInstanceOf(LosslessNumber);
    expect((value["id"] as LosslessNumber).raw).toBe("9007199254740993");
    expect((value["price"] as LosslessNumber).raw).toBe("9.00");
    expect((value["tiny"] as LosslessNumber).raw).toBe("1e-7");
    expect((value["neg"] as LosslessNumber).raw).toBe("-0.0");
    expect(value["s"]).toBe("a/b");
    expect((value["list"] as LosslessNumber[]).map((item) => item.raw)).toEqual(["1", "2.50"]);
    expect(value["t"]).toBe(true);
    expect(value["n"]).toBeNull();
  });

  it("rejects duplicate keys, including at depth", () => {
    expect(() => parseLosslessJson('{"a":1,"a":2}')).toThrow("Duplicate");
    expect(() => parseLosslessJson('{"x":{"a":1,"b":2,"a":3}}')).toThrow("Duplicate");
  });

  it("treats __proto__ as ordinary data", () => {
    const value = parseLosslessJson('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    expect(Object.hasOwn(value, "__proto__")).toBe(true);
    expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
  });

  it("enforces depth, size and strict grammar", () => {
    const nested = (depth: number): string => "[".repeat(depth) + "]".repeat(depth);
    expect(() => parseLosslessJson(nested(16))).not.toThrow();
    expect(() => parseLosslessJson(nested(17))).toThrow("nested too deeply");
    expect(() => parseLosslessJson('{"a":1}', { maxLength: 3 })).toThrow("too large");
    for (const bad of [
      "",
      "{",
      '{"a":1,}',
      "[1,]",
      "NaN",
      "Infinity",
      "-Infinity",
      "01",
      "+1",
      ".5",
      "1.",
      "1e",
      '{"a":1} x',
      "{'a':1}",
      '"unterminated',
      '"tab\there"',
      '{"a" 1}',
      "tru",
    ]) {
      expect(() => parseLosslessJson(bad), bad).toThrow();
    }
  });
});

describe("NP-B1 exact numerics", () => {
  it("expands exponents and trims insignificant zeros without float math", () => {
    expect(usd("1e-7")).toBe("0.0000001");
    expect(usd("1.5e3")).toBe("1500");
    expect(usd("1E2")).toBe("100");
    expect(usd("0.10000000000")).toBe("0.1");
    expect(usd("9.00")).toBe("9");
    expect(usd("0")).toBe("0");
    expect(usd("-0")).toBe("0");
    expect(usd("0.00000001")).toBe("0.00000001");
    expect(usd("1234567890123456")).toBe("1234567890123456");
    expect(crypto("1e-18")).toBe("0.000000000000000001");
    expect(crypto("0.17070286")).toBe("0.17070286");
    expect(crypto("12345678901234567890.5")).toBe("12345678901234567890.5");
  });

  it("refuses unsupported precision explicitly", () => {
    expect(codeOf(() => usd("0.000000001"))).toBe("PAYMENT_PROVIDER_PRECISION_UNSUPPORTED");
    expect(codeOf(() => usd("12345678901234567"))).toBe("PAYMENT_PROVIDER_PRECISION_UNSUPPORTED");
    expect(codeOf(() => usd("1e17"))).toBe("PAYMENT_PROVIDER_PRECISION_UNSUPPORTED");
    expect(codeOf(() => usd("1e-9"))).toBe("PAYMENT_PROVIDER_PRECISION_UNSUPPORTED");
    expect(codeOf(() => usd("1e1001"))).toBe("PAYMENT_PROVIDER_PRECISION_UNSUPPORTED");
    expect(codeOf(() => crypto("0.0000000000000000001"))).toBe(
      "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED",
    );
    expect(codeOf(() => crypto("123456789012345678901"))).toBe(
      "PAYMENT_PROVIDER_PRECISION_UNSUPPORTED",
    );
  });

  it("rejects malformed and negative values as bad responses", () => {
    expect(codeOf(() => usd("abc"))).toBe("PAYMENT_PROVIDER_BAD_RESPONSE");
    expect(codeOf(() => usd("1.5.2"))).toBe("PAYMENT_PROVIDER_BAD_RESPONSE");
    expect(codeOf(() => usd(""))).toBe("PAYMENT_PROVIDER_BAD_RESPONSE");
    expect(codeOf(() => usd("-1"))).toBe("PAYMENT_PROVIDER_BAD_RESPONSE");
  });

  it("accepts number tokens and numeric strings through the schema, keeping the token", () => {
    expect(numericToken.parse(new LosslessNumber("0.10"))).toBe("0.10");
    expect(numericToken.parse("12.5")).toBe("12.5");
    expect(numericToken.safeParse("abc").success).toBe(false);
    expect(numericToken.safeParse("").success).toBe(false);
    expect(numericToken.safeParse(12).success).toBe(false);
  });

  it("keeps identifiers as exact strings and rejects unsafe forms", () => {
    expect(idToken.parse(new LosslessNumber("9007199254740993"))).toBe("9007199254740993");
    expect(idToken.parse("6249365965")).toBe("6249365965");
    expect(idToken.safeParse(new LosslessNumber("1.5")).success).toBe(false);
    expect(idToken.safeParse(new LosslessNumber("1e3")).success).toBe(false);
    expect(idToken.safeParse("a b").success).toBe(false);
    expect(idToken.safeParse("../etc").success).toBe(false);
    expect(idToken.safeParse("").success).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  decimalStringSchema,
  isIsoInstant,
  isoInstantSchema,
  signedUsdAmountSchema,
  usdAmountSchema,
  versionStringSchema,
} from "./index.js";

describe("isoInstantSchema", () => {
  it.each([
    "2026-11-08T12:00:00Z",
    "2026-11-08T12:00:00.123Z",
    "2026-11-08T12:00:00.123456Z",
    "2026-11-08T12:00:00.123456+00:00",
    "2026-11-08T17:30:00.5+05:30",
    "2026-11-08 12:00:00.123456+00",
    "2026-11-08 12:00:00+0000",
    "2024-02-29T00:00:00.000000Z",
  ])("accepts the form the stack emits: %s", (value) => {
    expect(isoInstantSchema.safeParse(value).success).toBe(true);
  });

  it.each([
    "2026-11-08T12:00:00",
    "2026-11-08",
    "12:00:00Z",
    "2026-13-08T12:00:00Z",
    "2026-02-30T12:00:00Z",
    "2025-02-29T12:00:00Z",
    "2026-11-08T24:00:00Z",
    "2026-11-08T12:60:00Z",
    "2026-11-08T12:00:00+24:00",
    "2026-11-08T12:00:00+05:60",
    "yesterday",
    "",
    "2026-11-08T12:00:00.1234567890Z",
  ])("rejects a non-instant: %s", (value) => {
    expect(isoInstantSchema.safeParse(value).success).toBe(false);
    expect(isIsoInstant(value)).toBe(false);
  });

  it("never reformats the accepted string", () => {
    const value = "2026-11-08 12:00:00.123456+00";
    expect(isoInstantSchema.parse(value)).toBe(value);
  });

  it("rejects non-strings", () => {
    expect(isoInstantSchema.safeParse(1_762_603_200_000).success).toBe(false);
    expect(isoInstantSchema.safeParse(null).success).toBe(false);
  });
});

describe("exact decimal strings", () => {
  it("enforces eight decimals on USD amounts and refuses numbers and exponents", () => {
    expect(usdAmountSchema.safeParse("14.99000000").success).toBe(true);
    expect(usdAmountSchema.safeParse("0.00000000").success).toBe(true);
    for (const bad of ["14.99", "14", "-1.00000000", "1e3", "01.00000000", "1.000000001", 14.99])
      expect(usdAmountSchema.safeParse(bad).success).toBe(false);
  });
  it("allows a sign only on signed amounts", () => {
    expect(signedUsdAmountSchema.safeParse("-12.50000000").success).toBe(true);
    expect(signedUsdAmountSchema.safeParse("-12.5").success).toBe(false);
  });
  it("keeps versions as decimal strings, never unsafe integers", () => {
    expect(versionStringSchema.safeParse("123456789012345678").success).toBe(true);
    expect(versionStringSchema.safeParse("1234567890123456789").success).toBe(false);
    expect(versionStringSchema.safeParse(7).success).toBe(false);
    expect(versionStringSchema.safeParse("007").success).toBe(false);
  });
  it("accepts signed variable-scale trade decimals and refuses NaN and exponents", () => {
    for (const ok of ["1", "-0.5", "1.08123", "-123.456789"])
      expect(decimalStringSchema.safeParse(ok).success).toBe(true);
    for (const bad of ["NaN", "1e-5", "", "1.", ".5", 1.5])
      expect(decimalStringSchema.safeParse(bad).success).toBe(false);
  });
});

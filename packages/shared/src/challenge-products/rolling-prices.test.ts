import { describe, expect, it } from "vitest";
import {
  APPROVED_EVALUATION_PRICES,
  ROLLING_ACCOUNT_SIZES,
  RollingPriceError,
  approvedUnitPrice,
  assertPriceRowMatchesApproved,
  weeklyProduct,
} from "./index.js";

const ONE_STEP = ["14.99", "29.99", "49.99", "69.99", "119.99"];
const TWO_STEP = ["11.99", "23.99", "39.99", "55.99", "95.99"];

describe("rolling evaluation prices (spec 9.1, V37)", () => {
  it.each(ROLLING_ACCOUNT_SIZES.map((size, index) => [size, index] as const))(
    "One-Step %s is the approved value",
    (size, index) => {
      expect(approvedUnitPrice("ONE_STEP", size)).toBe(`${ONE_STEP[index]}000000`);
    },
  );

  it.each(ROLLING_ACCOUNT_SIZES.map((size, index) => [size, index] as const))(
    "Two-Step %s is the approved value",
    (size, index) => {
      expect(approvedUnitPrice("TWO_STEP", size)).toBe(`${TWO_STEP[index]}000000`);
    },
  );

  it("has exactly ten prices, each with 8 decimal places", () => {
    const all = Object.values(APPROVED_EVALUATION_PRICES).flatMap((row) => Object.values(row));
    expect(all).toHaveLength(10);
    for (const price of all) expect(price).toMatch(/^\d+\.\d{8}$/);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(APPROVED_EVALUATION_PRICES)).toBe(true);
    expect(Object.isFrozen(APPROVED_EVALUATION_PRICES.ONE_STEP)).toBe(true);
    expect(Object.isFrozen(APPROVED_EVALUATION_PRICES.TWO_STEP)).toBe(true);
  });

  it("accepts size text with fewer decimals only when the value is the approved size", () => {
    expect(approvedUnitPrice("ONE_STEP", "10000")).toBe("14.99000000");
    expect(approvedUnitPrice("TWO_STEP", "200000.0")).toBe("95.99000000");
  });

  it.each([
    ["ONE_STEP", "5000"],
    ["ONE_STEP", "10000.000000001"],
    ["ONE_STEP", "-10000"],
    ["ONE_STEP", "NaN"],
    ["ONE_STEP", ""],
    ["THREE_STEP", "10000"],
    ["one_step", "10000"],
  ])("refuses an unapproved plan or size %s %s", (plan, size) => {
    expect(() => approvedUnitPrice(plan, size)).toThrow(RollingPriceError);
  });

  it("does not derive Two-Step from One-Step", () => {
    for (const size of ROLLING_ACCOUNT_SIZES) {
      const one = Number(approvedUnitPrice("ONE_STEP", size));
      const two = Number(approvedUnitPrice("TWO_STEP", size));
      expect(two).not.toBeCloseTo(one * 0.8, 6);
    }
  });

  it("leaves the legacy weekly product reader untouched", () => {
    expect(weeklyProduct("10000.00000000")).toMatchObject({
      weeklyFee: "9.00000000",
      unlockFee: "27.00000000",
    });
    expect(weeklyProduct("200000.00000000").weeklyFee).toBe("99.00000000");
  });
});

describe("assertPriceRowMatchesApproved", () => {
  const row = {
    plan: "ONE_STEP",
    accountSize: "10000.00000000",
    version: 1,
    unitPrice: "14.99000000",
  };

  it("accepts every approved version 1 row (numeric text scale is irrelevant)", () => {
    for (const plan of ["ONE_STEP", "TWO_STEP"] as const) {
      for (const size of ROLLING_ACCOUNT_SIZES) {
        expect(() =>
          assertPriceRowMatchesApproved({
            plan,
            accountSize: size,
            version: 1,
            unitPrice: approvedUnitPrice(plan, size),
          }),
        ).not.toThrow();
      }
    }
    expect(() => assertPriceRowMatchesApproved({ ...row, unitPrice: "14.99" })).not.toThrow();
  });

  it("refuses a version 1 row that differs from the approved price", () => {
    expect(() => assertPriceRowMatchesApproved({ ...row, unitPrice: "14.98000000" })).toThrow(
      /PRICE_CATALOG_CONTRADICTION/,
    );
    expect(() => assertPriceRowMatchesApproved({ ...row, unitPrice: "9.00000000" })).toThrow(
      RollingPriceError,
    );
  });

  it("accepts a later version with a finite positive price (D14)", () => {
    expect(() =>
      assertPriceRowMatchesApproved({ ...row, version: 2, unitPrice: "16.49000000" }),
    ).not.toThrow();
  });

  it.each(["0.00000000", "-1.00000000", "NaN", "Infinity", "abc", ""])(
    "refuses a later version with price %s",
    (unitPrice) => {
      expect(() => assertPriceRowMatchesApproved({ ...row, version: 2, unitPrice })).toThrow(
        /PRICE_CATALOG_CONTRADICTION/,
      );
    },
  );

  it.each([
    { plan: "THREE_STEP" },
    { accountSize: "5000.00000000" },
    { version: 0 },
    { version: 1.5 },
  ])("refuses an unoffered plan, size or version %j", (patch) => {
    expect(() => assertPriceRowMatchesApproved({ ...row, version: 2, ...patch })).toThrow(
      /PRICE_CATALOG_CONTRADICTION/,
    );
  });
});

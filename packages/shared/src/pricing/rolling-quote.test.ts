import { describe, expect, it } from "vitest";
import { Decimal } from "decimal.js";
import {
  RollingQuoteError,
  fixedDiscount,
  grossAmount,
  moneyToString,
  moneyFromString,
  netAmount,
  normalizeMoney,
  percentDiscount,
  quoteFingerprint,
  roundMoney,
} from "./index.js";
import { APPROVED_EVALUATION_PRICES, ROLLING_ACCOUNT_SIZES } from "../challenge-products/index.js";

describe("grossAmount (V37 N-week totals)", () => {
  it.each([
    ["14.99000000", 1, "14.99000000"],
    ["14.99000000", 2, "29.98000000"],
    ["14.99000000", 3, "44.97000000"],
    ["14.99000000", 4, "59.96000000"],
    ["119.99000000", 4, "479.96000000"],
    ["11.99", 3, "35.97000000"],
    ["95.99000000", 1, "95.99000000"],
  ])("unit %s x %i weeks = %s", (unit, weeks, gross) => {
    expect(grossAmount(unit, weeks)).toBe(gross);
  });

  it("every approved price times 1..4 weeks is the exact decimal product", () => {
    for (const plan of Object.keys(APPROVED_EVALUATION_PRICES) as ("ONE_STEP" | "TWO_STEP")[]) {
      for (const size of ROLLING_ACCOUNT_SIZES) {
        const unit = APPROVED_EVALUATION_PRICES[plan][size];
        for (let weeks = 1; weeks <= 4; weeks += 1) {
          expect(grossAmount(unit, weeks)).toBe(new Decimal(unit).times(weeks).toFixed(8));
        }
      }
    }
  });

  it("has no upper cap on weeks (spec 4.1) but needs a positive safe integer", () => {
    expect(grossAmount("14.99000000", 52)).toBe("779.48000000");
    for (const weeks of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      expect(() => grossAmount("14.99", weeks)).toThrow(RollingQuoteError);
    }
  });

  it.each(["0", "0.00000000", "-1", "NaN", "Infinity", "1e3", "", " 1"])(
    "refuses unit %j",
    (unit) => {
      expect(() => grossAmount(unit, 1)).toThrow(RollingQuoteError);
    },
  );

  it("rejects a number passed where a money string is required", () => {
    expect(() => grossAmount(14.99 as unknown as string, 1)).toThrow(RollingQuoteError);
  });
});

describe("rounding (8 dp, half-up)", () => {
  it("rounds .5 at the ninth decimal up", () => {
    expect(moneyToString(moneyFromString("1.000000005"))).toBe("1.00000001");
    expect(moneyToString(moneyFromString("1.000000004"))).toBe("1.00000000");
    expect(moneyToString(moneyFromString("0.999999995"))).toBe("1.00000000");
  });

  it("asserts the half-up mode explicitly, whatever the global Decimal configuration", () => {
    const previous = Decimal.rounding;
    Decimal.set({ rounding: Decimal.ROUND_HALF_EVEN, precision: 5 });
    try {
      expect(percentDiscount("100.00000000", "0.00000001", null)).toBe("0.00000001");
      expect(percentDiscount("0.00000050", "10", null)).toBe("0.00000005");
      expect(roundMoney(moneyFromString("2.000000025")).toFixed(8)).toBe("2.00000003");
      expect(grossAmount("123456789.12345678", 3)).toBe("370370367.37037034");
    } finally {
      Decimal.set({ rounding: previous, precision: 20 });
    }
  });

  it("normalizes scale", () => {
    expect(normalizeMoney("14.99")).toBe("14.99000000");
    expect(normalizeMoney("10000")).toBe("10000.00000000");
  });

  it("refuses values outside NUMERIC(24,8)", () => {
    expect(() => moneyFromString("10000000000000000")).toThrow(RollingQuoteError);
    expect(moneyFromString("9999999999999999.99999999").isFinite()).toBe(true);
  });
});

describe("percentDiscount", () => {
  it.each([
    ["49.99000000", "10", null, "4.99900000"],
    ["49.99000000", "15", null, "7.49850000"],
    ["14.99000000", "33.33333333", null, "4.99666667"],
    ["59.96000000", "12.5", null, "7.49500000"],
    ["49.99000000", "100", null, "49.99000000"],
  ])("%s at %s%% cap %s = %s", (gross, pct, cap, discount) => {
    expect(percentDiscount(gross, pct, cap)).toBe(discount);
  });

  it("rounds a half cent boundary up", () => {
    // 0.00000025 * 2 / 100 = 5e-9 -> 1e-8 (half-up)
    expect(percentDiscount("0.00000025", "2", null)).toBe("0.00000001");
  });

  it("applies the USD cap before returning (cap applied before comparison)", () => {
    expect(percentDiscount("119.99000000", "50", "10.00000000")).toBe("10.00000000");
    expect(percentDiscount("119.99000000", "5", "10.00000000")).toBe("5.99950000");
  });

  it.each(["0", "-1", "100.00000001", "NaN", "Infinity", ""])("refuses percentage %j", (pct) => {
    expect(() => percentDiscount("49.99", pct, null)).toThrow(RollingQuoteError);
  });

  it("refuses a non-positive cap and a non-positive gross", () => {
    expect(() => percentDiscount("49.99", "10", "0")).toThrow(RollingQuoteError);
    expect(() => percentDiscount("0", "10", null)).toThrow(RollingQuoteError);
  });
});

describe("fixedDiscount and netAmount", () => {
  it("returns the value at 8 dp for the whole invoice", () => {
    expect(fixedDiscount("59.96000000", "5")).toBe("5.00000000");
    expect(fixedDiscount("59.96000000", "0.00000001")).toBe("0.00000001");
  });

  it.each(["0", "-5", "NaN", "Infinity"])("refuses fixed value %j", (value) => {
    expect(() => fixedDiscount("49.99", value)).toThrow(RollingQuoteError);
  });

  it("net = gross - discount, discount deducted once", () => {
    expect(netAmount("49.99000000", "5.00000000")).toBe("44.99000000");
    expect(netAmount("49.99000000", "0.00000000")).toBe("49.99000000");
    expect(netAmount("49.99000000", "49.98999999")).toBe("0.00000001");
  });

  it("refuses net <= 0 with QUOTE_NET_NOT_POSITIVE", () => {
    for (const discount of ["49.99000000", "50.00000000", "1000"]) {
      expect(() => netAmount("49.99000000", discount)).toThrow("QUOTE_NET_NOT_POSITIVE");
    }
    try {
      netAmount("49.99", "49.99");
      throw new Error("expected refusal");
    } catch (error) {
      expect((error as RollingQuoteError).code).toBe("QUOTE_NET_NOT_POSITIVE");
    }
  });

  it("refuses a negative discount", () => {
    expect(() => netAmount("49.99", "-1")).toThrow(RollingQuoteError);
  });
});

describe("quoteFingerprint", () => {
  const fields = {
    userId: "11111111-1111-4111-8111-111111111111",
    kind: "RENEWAL",
    targetId: "22222222-2222-4222-8222-222222222222",
    plan: "ONE_STEP",
    size: "10000.00000000",
    weeks: 2,
    couponCode: null,
    affiliateCode: "PARTNER",
  };

  it("is a 64-character lowercase sha256 hex", () => {
    expect(quoteFingerprint(fields)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic and independent of key order", () => {
    const reordered = Object.fromEntries(Object.entries(fields).reverse()) as typeof fields;
    expect(quoteFingerprint(reordered)).toBe(quoteFingerprint(fields));
  });

  it("normalizes size scale", () => {
    expect(quoteFingerprint({ ...fields, size: "10000" })).toBe(quoteFingerprint(fields));
  });

  it("matches the documented canonical JSON", async () => {
    const { createHash } = await import("node:crypto");
    const canonical =
      '{"affiliateCode":"PARTNER","couponCode":null,"kind":"RENEWAL",' +
      '"plan":"ONE_STEP","size":"10000.00000000","targetId":"22222222-2222-4222-8222-222222222222",' +
      '"userId":"11111111-1111-4111-8111-111111111111","weeks":2}';
    expect(quoteFingerprint(fields)).toBe(createHash("sha256").update(canonical).digest("hex"));
  });

  it.each([
    { userId: "33333333-3333-4333-8333-333333333333" },
    { kind: "PURCHASE" },
    { targetId: null },
    { plan: "TWO_STEP" },
    { size: "25000.00000000" },
    { weeks: 3 },
    { couponCode: "SAVE" },
    { affiliateCode: null },
  ])("changes when a field changes %j", (patch) => {
    expect(quoteFingerprint({ ...fields, ...patch })).not.toBe(quoteFingerprint(fields));
  });

  it("refuses invalid weeks", () => {
    expect(() => quoteFingerprint({ ...fields, weeks: 0 })).toThrow(RollingQuoteError);
  });
});

import { Decimal } from "decimal.js";
import { describe, expect, it, vi } from "vitest";
import {
  DECIMAL_PRECISION,
  DECIMAL_ROUNDING,
  decimalFromString,
  decimalToString,
} from "./index.js";

/** Runs `body` while the process-wide decimal.js constructor has a hostile configuration. */
async function withHostileGlobalDecimal(body: () => void | Promise<void>): Promise<void> {
  const previous = {
    precision: Decimal.precision,
    rounding: Decimal.rounding,
    toExpNeg: Decimal.toExpNeg,
    toExpPos: Decimal.toExpPos,
  };
  Decimal.set({ precision: 5, rounding: Decimal.ROUND_DOWN, toExpNeg: -1, toExpPos: 1 });
  try {
    await body();
  } finally {
    Decimal.set(previous);
  }
}

describe("decimal foundation", () => {
  it("adds decimal strings exactly", () => {
    const result = decimalFromString("0.1").plus(decimalFromString("0.2"));

    expect(decimalToString(result)).toBe("0.3");
  });

  it.each(["", "not-a-number", " 1.0", "+1", "01", "1."])(
    "rejects invalid decimal input %j",
    (value) => {
      expect(() => decimalFromString(value)).toThrow(TypeError);
    },
  );

  it.each(["NaN", "Infinity", "-Infinity"])("rejects non-finite input %j", (value) => {
    expect(() => decimalFromString(value)).toThrow(TypeError);
  });

  it("serializes deterministically without a fixed scale", () => {
    expect(decimalToString(decimalFromString("1000.2500"))).toBe("1000.25");
    expect(decimalToString(decimalFromString("0.00000000000000000001"))).toBe(
      "0.00000000000000000001",
    );
  });
});

describe("decimal precision and rounding policy (FI-04)", () => {
  it("publishes the policy: 64 significant digits, ROUND_HALF_UP, on a private constructor", () => {
    expect(DECIMAL_PRECISION).toBe(64);
    expect(DECIMAL_ROUNDING).toBe(Decimal.ROUND_HALF_UP);

    const constructor = decimalFromString("0").constructor as typeof Decimal;
    expect(constructor).not.toBe(Decimal);
    expect(constructor.precision).toBe(DECIMAL_PRECISION);
    expect(constructor.rounding).toBe(DECIMAL_ROUNDING);
  });

  it("keeps the product of two NUMERIC(24,8) maxima exact (48 significant digits)", () => {
    const maximum = decimalFromString("9999999999999999.99999999");

    // Exact value checked independently with Python decimal at 200 digits.
    expect(decimalToString(maximum.times(maximum))).toBe(
      "99999999999999999999999800000000.0000000000000001",
    );
  });

  it("carries a non-terminating quotient to 64 significant digits", () => {
    const third = decimalFromString("1").dividedBy(decimalFromString("3"));

    expect(decimalToString(third)).toBe(`0.${"3".repeat(64)}`);
  });

  it("rounds half up (away from zero) when a scale is applied without a rounding mode", () => {
    expect(decimalToString(decimalFromString("0.000000005").toDecimalPlaces(8))).toBe("0.00000001");
    expect(decimalToString(decimalFromString("0.000000015").toDecimalPlaces(8))).toBe("0.00000002");
    expect(decimalToString(decimalFromString("-0.000000005").toDecimalPlaces(8))).toBe(
      "-0.00000001",
    );
  });

  it("ignores a global Decimal.set made after the module loaded", async () => {
    await withHostileGlobalDecimal(() => {
      const product = decimalFromString("1234567.89").times(decimalFromString("3"));
      const quotient = decimalFromString("2").dividedBy(decimalFromString("3"));

      expect(decimalToString(product)).toBe("3703703.67");
      expect(decimalToString(quotient.toDecimalPlaces(8))).toBe("0.66666667");
      expect(decimalToString(decimalFromString("0.00000001"))).toBe("0.00000001");
    });
  });

  it("ignores a global Decimal.set made before the module loaded", async () => {
    await withHostileGlobalDecimal(async () => {
      vi.resetModules();
      const fresh = await import("./index.js");
      const maximum = fresh.decimalFromString("9999999999999999.99999999");

      expect(fresh.decimalToString(maximum.times(maximum))).toBe(
        "99999999999999999999999800000000.0000000000000001",
      );
      expect(fresh.decimalToString(fresh.decimalFromString("0.000000005").toDecimalPlaces(8))).toBe(
        "0.00000001",
      );
    });
  });

  it("stays interoperable with other decimal.js constructors (shared prototype)", () => {
    const Wide = Decimal.clone({ precision: 128 });
    const shared = decimalFromString("1.5");
    const wide = new Wide("2");

    expect(shared).toBeInstanceOf(Decimal);
    expect(shared).toBeInstanceOf(Wide);
    expect(wide).toBeInstanceOf(shared.constructor as typeof Decimal);
    expect(Decimal.isDecimal(shared)).toBe(true);
    expect(decimalToString(shared.times(wide))).toBe("3");
    expect(wide.times(shared).toFixed()).toBe("3");
    expect(shared.equals(new Decimal("1.5"))).toBe(true);
  });

  it("lets engine-style clones of the shared constructor inherit half-up and set their own precision", () => {
    const Shared = decimalFromString("0").constructor as typeof Decimal;
    const Child = Shared.clone({ precision: 128 });

    expect(Child.precision).toBe(128);
    expect(Child.rounding).toBe(Decimal.ROUND_HALF_UP);
    expect(new Child("1").dividedBy(new Child("3")).toFixed()).toBe(`0.${"3".repeat(128)}`);
  });
});

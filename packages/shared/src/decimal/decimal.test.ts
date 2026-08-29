import { describe, expect, it } from "vitest";
import { decimalFromString, decimalToString } from "./index.js";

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

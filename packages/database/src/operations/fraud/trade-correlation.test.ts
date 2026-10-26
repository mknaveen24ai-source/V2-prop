import { describe, expect, it } from "vitest";
import { TRADE_CORRELATION_RULES, correlationRuleFor } from "./constants.js";
import {
  classifyCorrelation,
  ruleForSides,
  withinTimeWindow,
  withinVolumeTolerance,
} from "./trade-correlation.js";

const { hedging, copy } = TRADE_CORRELATION_RULES;
const at = new Date("2026-10-01T12:00:00.000Z");
const later = (milliseconds: number) => new Date(at.getTime() + milliseconds);

describe("F-02 D-50 Standard thresholds", () => {
  it("pins the founder-decided values", () => {
    expect(TRADE_CORRELATION_RULES).toEqual({
      hedging: { windowSeconds: 60, volumeTolerance: "0.20", minMatchedPairs: 3 },
      copy: { windowSeconds: 10, volumeTolerance: "0.20", minMatchedPairs: 5 },
      lookbackDays: 30,
    });
  });

  it("applies the hedging rule to opposite sides and the copy rule to the same side", () => {
    expect(ruleForSides("BUY", "SELL")).toBe(hedging);
    expect(ruleForSides("SELL", "BUY")).toBe(hedging);
    expect(ruleForSides("BUY", "BUY")).toBe(copy);
    expect(ruleForSides("SELL", "SELL")).toBe(copy);
    expect(correlationRuleFor("OWN_ACCOUNT_HEDGING")).toBe(hedging);
    expect(correlationRuleFor("CROSS_ACCOUNT_HEDGING")).toBe(hedging);
    expect(correlationRuleFor("CROSS_ACCOUNT_COPY")).toBe(copy);
  });

  it("hedging: includes exactly 60 seconds and excludes anything beyond", () => {
    expect(withinTimeWindow(at, later(60_000), hedging)).toBe(true);
    expect(withinTimeWindow(later(60_000), at, hedging)).toBe(true);
    expect(withinTimeWindow(at, later(60_001), hedging)).toBe(false);
    expect(withinTimeWindow(at, later(120_000), hedging)).toBe(false);
    expect(withinTimeWindow(at, at, hedging)).toBe(true);
  });

  it("copy: includes exactly 10 seconds and excludes anything beyond", () => {
    expect(withinTimeWindow(at, later(10_000), copy)).toBe(true);
    expect(withinTimeWindow(later(10_000), at, copy)).toBe(true);
    expect(withinTimeWindow(at, later(10_001), copy)).toBe(false);
    expect(withinTimeWindow(at, later(60_000), copy)).toBe(false);
  });

  it("includes exactly 20% of the larger size and excludes anything beyond (both rules)", () => {
    for (const rule of [hedging, copy]) {
      expect(withinVolumeTolerance("1.00", "0.80", rule)).toBe(true);
      expect(withinVolumeTolerance("0.80", "1.00", rule)).toBe(true);
      expect(withinVolumeTolerance("1.00", "0.79999999", rule)).toBe(false);
      expect(withinVolumeTolerance("1.00", "0.50", rule)).toBe(false);
      expect(withinVolumeTolerance("2.00", "1.60", rule)).toBe(true);
      expect(withinVolumeTolerance("2.00", "1.59999999", rule)).toBe(false);
      expect(withinVolumeTolerance("1", "1", rule)).toBe(true);
      expect(withinVolumeTolerance("10", "8", rule)).toBe(true);
      expect(withinVolumeTolerance("0.10000000", "0.08000000", rule)).toBe(true);
      // The old Strict tolerance (35%) no longer matches.
      expect(withinVolumeTolerance("1.00", "0.65", rule)).toBe(false);
    }
  });

  it("classifies hedging, copy and the one allowed same-person pattern", () => {
    expect(classifyCorrelation("u1", "u1", "BUY", "SELL")).toBe("OWN_ACCOUNT_HEDGING");
    expect(classifyCorrelation("u1", "u1", "BUY", "BUY")).toBeNull();
    expect(classifyCorrelation("u1", "u2", "BUY", "SELL")).toBe("CROSS_ACCOUNT_HEDGING");
    expect(classifyCorrelation("u1", "u2", "SELL", "SELL")).toBe("CROSS_ACCOUNT_COPY");
  });
});

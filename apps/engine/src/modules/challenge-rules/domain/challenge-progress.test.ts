import { describe, expect, it } from "vitest";
import {
  classifyHoldingDuration,
  consistencyPercentage,
  normalizeChallengePercentage,
  percentageIsCompliant,
  requiredProfit,
  scalpingCompletionHold,
  scalpingPercentage,
  targetReached,
} from "./challenge-progress.js";

describe("Challenge settled progress rules", () => {
  const openedAt = new Date("2026-08-30T10:00:00.000Z");

  it.each([
    [299_999, "SCALPING"],
    [300_000, "NON_SCALPING"],
    [300_001, "NON_SCALPING"],
  ] as const)("classifies holding duration %i ms", (elapsed, expected) => {
    expect(classifyHoldingDuration(openedAt, new Date(openedAt.getTime() + elapsed))).toBe(
      expected,
    );
  });

  it("keeps the signed scalping numerator and returns null for non-positive totals", () => {
    expect(scalpingPercentage("200", "1000")).toBe("20.00000000");
    expect(scalpingPercentage("-200", "1000")).toBe("-20.00000000");
    expect(scalpingPercentage("10", "0")).toBeNull();
    expect(scalpingPercentage("10", "-1")).toBeNull();
  });

  it("treats exactly 20 percent as compliant and permits dilution", () => {
    expect(percentageIsCompliant("20")).toBe(true);
    expect(percentageIsCompliant("20.00000001")).toBe(false);
    expect(percentageIsCompliant(null)).toBe(false);
    expect(scalpingPercentage("200", "1000")).toBe("20.00000000");
    expect(scalpingPercentage("200", "1100")).toBe("18.18181818");
  });

  it("normalizes percentages to PostgreSQL scale before compliance and hold decisions", () => {
    expect(normalizeChallengePercentage("20.000000004")).toBe("20.00000000");
    expect(percentageIsCompliant("20.000000004")).toBe(true);
    expect(scalpingCompletionHold(true, "20.000000004")).toBe(false);

    expect(normalizeChallengePercentage("20.000000005")).toBe("20.00000001");
    expect(percentageIsCompliant("20.000000005")).toBe(false);
    expect(scalpingCompletionHold(true, "20.000000005")).toBe(true);
    expect(normalizeChallengePercentage("-20.000000005")).toBe("-20.00000001");
  });

  it("calculates consistency only for a positive total", () => {
    expect(consistencyPercentage("500", "2500")).toBe("20.00000000");
    expect(consistencyPercentage("500", "2000")).toBe("25.00000000");
    expect(consistencyPercentage("0", "0")).toBeNull();
    expect(consistencyPercentage("0", "-1")).toBeNull();
  });

  it.each([
    ["100000", "15", "15000"],
    ["100000", "7.5", "7500"],
    ["100000", "6", "6000"],
  ])("uses the persisted target %s x %s", (balance, target, required) => {
    expect(requiredProfit(balance, target)).toBe(required);
    expect(targetReached(required, required)).toBe(true);
  });

  it("holds completion only while a reached target exceeds the scalping limit", () => {
    expect(scalpingCompletionHold(true, "20")).toBe(false);
    expect(scalpingCompletionHold(true, "20.1")).toBe(true);
    expect(scalpingCompletionHold(false, "25")).toBe(false);
    expect(scalpingCompletionHold(true, null)).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { competitionRuleSnapshotSchema } from "./competition.schemas.js";

function snapshot(risk: { maxDailyLossPercent: string | null; maxDrawdownPercent: string | null }) {
  return {
    schema: "PROP_VENTURAS_COMPETITION_RULES",
    version: 1,
    startingBalance: "100000",
    currency: "USD",
    leverageByAssetClass: { FOREX: "100", METAL: "50", INDEX: "20" },
    allowedSymbols: ["EURUSD"],
    maxOpenPositions: 5,
    maxLotSize: "10",
    hedgingAllowed: false,
    ranking: {
      method: "PROFIT_PERCENT",
      version: 1,
      liveBasis: "EQUITY",
      finalBasis: "SETTLED_BALANCE",
      tieBreakers: ["ENTRY_PUBLIC_ID"],
    },
    risk: {
      ...risk,
      dailyReference: "BROKER_DAY_START_BALANCE",
      maximumDrawdownReference: "STARTING_BALANCE",
      consequence: "DISQUALIFY",
    },
    endPolicy: { positionHandling: "FORCE_CLOSE", stalePricePolicy: "HOLD_FINALIZATION" },
  };
}

describe("competition risk percent precision (D-84)", () => {
  it.each(["3", "3.2", "3.25"])("accepts %s for both percent fields", (value) => {
    const result = competitionRuleSnapshotSchema.safeParse(
      snapshot({ maxDailyLossPercent: value, maxDrawdownPercent: value }),
    );
    expect(result.success).toBe(true);
  });

  it.each(["3.255", "3.250", "0", "-1", "abc"])("refuses %s in each field on its own", (value) => {
    expect(
      competitionRuleSnapshotSchema.safeParse(
        snapshot({ maxDailyLossPercent: value, maxDrawdownPercent: "5" }),
      ).success,
    ).toBe(false);
    expect(
      competitionRuleSnapshotSchema.safeParse(
        snapshot({ maxDailyLossPercent: "5", maxDrawdownPercent: value }),
      ).success,
    ).toBe(false);
  });

  it("accepts null for each field independently", () => {
    expect(
      competitionRuleSnapshotSchema.safeParse(
        snapshot({ maxDailyLossPercent: null, maxDrawdownPercent: "5" }),
      ).success,
    ).toBe(true);
    expect(
      competitionRuleSnapshotSchema.safeParse(
        snapshot({ maxDailyLossPercent: "5", maxDrawdownPercent: null }),
      ).success,
    ).toBe(true);
  });

  it("keeps other decimal fields at their existing precision", () => {
    const value = snapshot({ maxDailyLossPercent: "5", maxDrawdownPercent: "10" });
    expect(
      competitionRuleSnapshotSchema.safeParse({ ...value, maxLotSize: "0.12345" }).success,
    ).toBe(true);
  });
});

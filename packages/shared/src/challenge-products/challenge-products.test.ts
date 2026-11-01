import { describe, expect, it } from "vitest";
import {
  DAILY_REFERENCE_MODES,
  MAX_BALANCE_EQUITY_FIRST_RULE_VERSION,
  PROP_VENTURAS_ACCOUNT_SIZES,
  PROP_VENTURAS_MODELS,
  dailyReferenceModeForRuleVersion,
  isEndOfDayDailyReferenceMode,
  propVenturasPrice,
  weeklyProduct,
  validatePropVenturasCatalogue,
} from "./index.js";
describe("one-step catalog", () => {
  it("offers one model and exactly one 12% evaluation", () => {
    expect(() => validatePropVenturasCatalogue()).not.toThrow();
    expect(PROP_VENTURAS_MODELS).toHaveLength(1);
    expect(PROP_VENTURAS_MODELS[0]).toMatchObject({
      modelId: "PROP_VENTURAS_ONE_STEP",
      challengeType: "ONE_STEP",
      ruleVersion: 4,
      dailyReferenceMode: "EOD_MAX_BALANCE_EQUITY",
      durationDays: null,
      dailyLossPercent: "2.00000000",
      overallLossPercent: "4.00000000",
      consistencyPercent: "35.00000000",
    });
    expect(PROP_VENTURAS_MODELS[0]?.phases).toHaveLength(1);
    expect(PROP_VENTURAS_MODELS[0]?.phases[0]?.profitTargetPercent).toBe("12.00000000");
  });
  it("current model has no minimum-day, green-day, profitable-day or weekly-profit requirement", () => {
    const model = PROP_VENTURAS_MODELS[0]!;
    expect(model.journeyMinimumTradingDays).toBe(0);
    expect(model.specialRule).toBe("NONE");
    expect(model.phases).toEqual([
      {
        phaseNumber: 1,
        profitTargetPercent: "12.00000000",
        minimumTradingDays: 0,
        requiredProfitableDays: 0,
        requiredGreenDays: 0,
        qualifyingDayPercent: null,
        requiredProfitableWeeks: 0,
        qualifyingWeekPercent: null,
      },
    ]);
  });
  it("publishes rule version 4 as the first max(closed balance, equity) daily reference", () => {
    expect(MAX_BALANCE_EQUITY_FIRST_RULE_VERSION).toBe(4);
    expect(PROP_VENTURAS_MODELS[0]!.ruleVersion).toBe(MAX_BALANCE_EQUITY_FIRST_RULE_VERSION);
    expect(PROP_VENTURAS_MODELS[0]!.dailyReferenceMode).toBe(
      DAILY_REFERENCE_MODES.MAX_BALANCE_EQUITY,
    );
  });
  it.each([
    [1, "EOD_CLOSED_BALANCE"],
    [2, "EOD_CLOSED_BALANCE"],
    [3, "EOD_CLOSED_BALANCE"],
    [4, "EOD_MAX_BALANCE_EQUITY"],
    [5, "EOD_MAX_BALANCE_EQUITY"],
  ] as const)(
    "rule version %i uses daily reference mode %s (history keeps its basis)",
    (version, mode) => {
      expect(dailyReferenceModeForRuleVersion(version)).toBe(mode);
    },
  );
  it.each([0, -1, 1.5, Number.NaN])("rejects rule version %s", (version) => {
    expect(() => dailyReferenceModeForRuleVersion(version)).toThrow(RangeError);
  });
  it.each([
    ["EOD_CLOSED_BALANCE", true],
    ["EOD_MAX_BALANCE_EQUITY", true],
    ["EOD_MAX", false],
    ["", false],
    [null, false],
    [undefined, false],
  ] as const)(
    "only the two end-of-day modes are not the legacy ratchet: %s -> %s",
    (mode, expected) => {
      expect(isEndOfDayDailyReferenceMode(mode)).toBe(expected);
    },
  );
  it("offers exactly five weekly prices", () => {
    expect(PROP_VENTURAS_ACCOUNT_SIZES).toEqual([
      "10000.00000000",
      "25000.00000000",
      "50000.00000000",
      "100000.00000000",
      "200000.00000000",
    ]);
    expect(PROP_VENTURAS_ACCOUNT_SIZES.map(propVenturasPrice)).toEqual([
      "9.00000000",
      "19.00000000",
      "29.00000000",
      "49.00000000",
      "99.00000000",
    ]);
  });
  it("rejects 5K and obsolete models and fixes every unlock at 3x", () => {
    expect(() => weeklyProduct("5000")).toThrow("WEEKLY_PRODUCT_NOT_SALEABLE");
    expect(() => weeklyProduct("10000", "PROP_VENTURAS_UNSUPPORTED")).toThrow();
    expect(PROP_VENTURAS_ACCOUNT_SIZES.map((size) => weeklyProduct(size).unlockFee)).toEqual([
      "27.00000000",
      "57.00000000",
      "87.00000000",
      "147.00000000",
      "297.00000000",
    ]);
  });
});

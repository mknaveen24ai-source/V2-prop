import { describe, expect, it } from "vitest";
import {
  CompetitionDomainError,
  assertCompetitionRuleSnapshot,
  assertCompetitionTransition,
  evaluateCompetitionRisk,
  isRealPrizeEligible,
  rankCompetitionEntries,
  type CompetitionRuleSnapshot,
} from "./index.js";

const ranking = Object.freeze({
  method: "PROFIT_PERCENT" as const,
  version: 1 as const,
  liveBasis: "EQUITY" as const,
  finalBasis: "SETTLED_BALANCE" as const,
  tieBreakers: Object.freeze([
    "LOWER_MAX_DRAWDOWN" as const,
    "EARLIER_SCORE_REACHED" as const,
    "EARLIER_REGISTRATION" as const,
    "ENTRY_PUBLIC_ID" as const,
  ]),
});

const snapshot: CompetitionRuleSnapshot = Object.freeze({
  schema: "PROP_VENTURAS_COMPETITION_RULES",
  version: 1,
  startingBalance: "100000",
  currency: "USD",
  leverageByAssetClass: Object.freeze({ FOREX: "30", METAL: "20", INDEX: "10" }),
  allowedSymbols: Object.freeze(["EURUSD", "XAUUSD"]),
  maxOpenPositions: 5,
  maxLotSize: "10",
  hedgingAllowed: false,
  ranking,
  risk: Object.freeze({
    maxDailyLossPercent: "5",
    maxDrawdownPercent: "10",
    dailyReference: "BROKER_DAY_START_BALANCE",
    maximumDrawdownReference: "STARTING_BALANCE",
    consequence: "DISQUALIFY",
  }),
  endPolicy: Object.freeze({
    positionHandling: "FORCE_CLOSE",
    stalePricePolicy: "HOLD_FINALIZATION",
  }),
});

describe("competition domain", () => {
  it("validates an independent versioned competition snapshot and rejects unsupported ranking", () => {
    expect(assertCompetitionRuleSnapshot(snapshot)).toBe(snapshot);
    expect(() =>
      assertCompetitionRuleSnapshot({
        ...snapshot,
        ranking: { ...ranking, method: "RISK_ADJUSTED" as "PROFIT_PERCENT" },
      }),
    ).toThrowError(CompetitionDomainError);
  });

  it("permits only the explicit lifecycle graph", () => {
    expect(() => assertCompetitionTransition("REGISTRATION_OPEN", "ACTIVE")).not.toThrow();
    expect(() => assertCompetitionTransition("ACTIVE", "COMPLETED")).toThrowError(
      "Competition cannot transition from ACTIVE to COMPLETED",
    );
  });

  it("ranks with exact decimals and deterministic tie-breakers", () => {
    const registeredAt = new Date("2030-01-01T00:00:00.000Z");
    const results = rankCompetitionEntries(
      [
        {
          entryId: "later",
          publicEntryId: "COMP-E-2",
          participantType: "REAL",
          status: "ACTIVE",
          startingBalance: "100000",
          balance: "101000",
          equity: "101500",
          maximumDrawdownPercent: "3",
          scoreReachedAt: new Date("2030-01-02T01:00:00.000Z"),
          registeredAt,
        },
        {
          entryId: "lower-drawdown",
          publicEntryId: "COMP-E-1",
          participantType: "REAL",
          status: "ACTIVE",
          startingBalance: "100000",
          balance: "101000",
          equity: "101500",
          maximumDrawdownPercent: "2.5",
          scoreReachedAt: new Date("2030-01-02T02:00:00.000Z"),
          registeredAt,
        },
      ],
      ranking,
      { final: false, includeNonReal: false },
    );
    expect(results.map((result) => [result.entryId, result.profitPercent, result.rank])).toEqual([
      ["lower-drawdown", "1.5", 1],
      ["later", "1.5", 2],
    ]);
  });

  it("never lets non-real or disqualified entries consume a prize rank", () => {
    const baseline = {
      status: "ACTIVE" as const,
      startingBalance: "100",
      balance: "100",
      maximumDrawdownPercent: "0",
      scoreReachedAt: null,
      registeredAt: new Date("2030-01-01T00:00:00.000Z"),
    };
    const results = rankCompetitionEntries(
      [
        {
          ...baseline,
          entryId: "test",
          publicEntryId: "A",
          participantType: "TEST",
          equity: "120",
        },
        {
          ...baseline,
          entryId: "dq",
          publicEntryId: "B",
          participantType: "REAL",
          status: "DISQUALIFIED",
          equity: "115",
        },
        {
          ...baseline,
          entryId: "winner",
          publicEntryId: "C",
          participantType: "REAL",
          equity: "110",
        },
      ],
      ranking,
      { final: false, includeNonReal: true },
    );
    expect(results.map(({ entryId, prizeRank }) => [entryId, prizeRank])).toEqual([
      ["test", null],
      ["dq", null],
      ["winner", 1],
    ]);
  });

  it("uses inclusive configured risk thresholds", () => {
    expect(
      evaluateCompetitionRisk({
        startingBalance: "100000",
        brokerDayStartBalance: "98000",
        equity: "93100",
        rule: snapshot.risk,
      }),
    ).toEqual({
      breached: true,
      breachCode: "DAILY_LOSS",
      dailyLossPercent: "5",
      maximumDrawdownPercent: "6.9",
    });
  });

  it("requires completed validated real results and approved KYC for cash", () => {
    const input = {
      competitionStatus: "COMPLETED" as const,
      participantType: "REAL" as const,
      entryStatus: "ENDED" as const,
      finalRankValidated: true,
      kycStatus: "APPROVED",
      rewardType: "CASH" as const,
    };
    expect(isRealPrizeEligible(input)).toBe(true);
    expect(isRealPrizeEligible({ ...input, participantType: "TEST" })).toBe(false);
    expect(isRealPrizeEligible({ ...input, kycStatus: "SUBMITTED" })).toBe(false);
    expect(isRealPrizeEligible({ ...input, rewardType: "CERTIFICATE", kycStatus: null })).toBe(
      true,
    );
  });
});

import { describe, expect, it } from "vitest";
import {
  evaluateEvaluationQualification,
  evaluateQualificationFinalization,
  evaluationTargetBalance,
  type EvaluationQualificationInput,
  type QualificationFinalizationInput,
} from "./evaluation-qualifications.js";

function input(
  overrides: Partial<EvaluationQualificationInput> = {},
): EvaluationQualificationInput {
  return {
    challengeStatus: "ACTIVE",
    phaseStatus: "ACTIVE",
    attemptStatus: "ACTIVE",
    tradingAccountStatus: "ACTIVE",
    lifecycleState: "OPEN",
    coverageActive: true,
    ruleMode: "EOD_EQUITY",
    startingBalance: "100000",
    profitTargetPct: "12",
    realizedBalance: "112000",
    equity: "112000",
    equityEvidence: "FLAT",
    totalNetProfit: "12000",
    consistencyPct: "35",
    qualification: {
      consistencyLimitPercent: "35",
      tradingDays: 1,
      profitableDays: 1,
      greenDays: 0,
      qualifyingDays: 0,
      profitableWeeks: 0,
      journeyTradingDays: 1,
      minimumTradingDays: 0,
      requiredProfitableDays: 0,
      requiredGreenDays: 0,
      qualifyingDayPercent: null,
      requiredProfitableWeeks: 0,
      journeyMinimumTradingDays: 0,
      specialRuleType: "NONE",
      averagePlannedRiskPercent: null,
      allIdeasHaveValidStopLoss: false,
      worstDayPercent: "1",
    },
    terminalBreachExists: false,
    riskFloors: { dailyFloor: "98000.00000000", trailingFloor: "96000.00000000" },
    ...overrides,
  };
}

function reasonsOf(overrides: Partial<EvaluationQualificationInput>): readonly string[] {
  const decision = evaluateEvaluationQualification(input(overrides));
  if (decision.type !== "NOT_QUALIFIED")
    throw new Error(`expected NOT_QUALIFIED: ${decision.type}`);
  return decision.reasons;
}

describe("evaluateEvaluationQualification (T08)", () => {
  it("QP-1 qualifies when realized balance and equity both reach the target", () => {
    expect(evaluateEvaluationQualification(input())).toEqual({
      type: "QUALIFIED",
      targetBalance: "112000",
      requiredProfit: "12000",
    });
  });

  it("QP-2 treats equality with the target as reached on both measures", () => {
    expect(
      evaluateEvaluationQualification(input({ realizedBalance: "112000", equity: "112000" })).type,
    ).toBe("QUALIFIED");
  });

  it("QP-3 rejects when realized balance is below the target even if equity is above it", () => {
    expect(
      reasonsOf({
        realizedBalance: "111999.99999999",
        equity: "115000",
        equityEvidence: "WITNESS",
      }),
    ).toContain("REALIZED_TARGET_NOT_REACHED");
  });

  it("QP-4 rejects when equity is below the target even if realized balance is above it", () => {
    expect(
      reasonsOf({
        realizedBalance: "113000",
        equity: "111999.99999999",
        equityEvidence: "WITNESS",
      }),
    ).toContain("EQUITY_TARGET_NOT_REACHED");
  });

  it("QP-5 does not pass on floating profit alone", () => {
    const reasons = reasonsOf({
      realizedBalance: "100000",
      equity: "120000",
      equityEvidence: "WITNESS",
      totalNetProfit: "0",
      consistencyPct: null,
    });
    expect(reasons).toEqual(
      expect.arrayContaining(["REALIZED_TARGET_NOT_REACHED", "NET_PROFIT_NOT_POSITIVE"]),
    );
  });

  it("QP-6 accepts the 35 percent consistency limit exactly and rejects above it", () => {
    expect(evaluateEvaluationQualification(input({ consistencyPct: "35" })).type).toBe("QUALIFIED");
    expect(reasonsOf({ consistencyPct: "35.00000001" })).toContain("CONSISTENCY_NOT_COMPLIANT");
  });

  it("QP-7 requires positive net profit", () => {
    expect(reasonsOf({ totalNetProfit: "0", consistencyPct: null })).toContain(
      "NET_PROFIT_NOT_POSITIVE",
    );
  });

  it("QP-8 has no flatness prerequisite: an exposed account qualifies on a fresh witness", () => {
    expect(
      evaluateEvaluationQualification(input({ equity: "113000", equityEvidence: "WITNESS" })).type,
    ).toBe("QUALIFIED");
  });

  it("QP-9 defers an exposed account without an equity witness", () => {
    expect(
      evaluateEvaluationQualification(input({ equity: null, equityEvidence: "UNAVAILABLE" })),
    ).toEqual({
      type: "DEFERRED",
      reason: "EQUITY_WITNESS_UNAVAILABLE",
    });
  });

  it("QP-10 defers when the current-day risk floors are unavailable", () => {
    expect(evaluateEvaluationQualification(input({ riskFloors: null }))).toEqual({
      type: "DEFERRED",
      reason: "RISK_STATE_UNAVAILABLE",
    });
  });

  it("QP-11 lets a breach win: equity at or below a stored floor refuses qualification", () => {
    expect(reasonsOf({ riskFloors: { dailyFloor: "112000", trailingFloor: "96000" } })).toContain(
      "BREACH_WINS",
    );
    expect(
      reasonsOf({ riskFloors: { dailyFloor: "98000", trailingFloor: "112000.00000000" } }),
    ).toContain("BREACH_WINS");
  });

  it("QP-12 refuses a recorded terminal breach", () => {
    expect(reasonsOf({ terminalBreachExists: true })).toContain("TERMINAL_BREACH_EXISTS");
  });

  it("QP-13 refuses a non-OPEN lifecycle, lapsed coverage and a non-ACTIVE attempt", () => {
    expect(reasonsOf({ lifecycleState: "COMPLETED" })).toContain("LIFECYCLE_NOT_OPEN");
    expect(reasonsOf({ coverageActive: false })).toContain("COVERAGE_NOT_ACTIVE");
    expect(reasonsOf({ attemptStatus: "PENDING_ADMIN_REVIEW" })).toContain("ATTEMPT_NOT_ACTIVE");
  });

  it("QP-14 refuses a closed-balance rule mode and computes the 8 dp half-up target", () => {
    expect(reasonsOf({ ruleMode: "EOD_CLOSED_BALANCE" })).toContain("RULE_MODE_UNSUPPORTED");
    expect(reasonsOf({ ruleMode: null })).toContain("RULE_MODE_UNSUPPORTED");
    expect(evaluationTargetBalance("100000", "6")).toBe("106000");
    expect(evaluationTargetBalance("0.00000005", "0.5")).toBe("0.00000005");
    expect(evaluationTargetBalance("100000.00000001", "6")).toBe("106000.00000001");
    expect(evaluationTargetBalance("33333.33333333", "6.00000001")).toBe("35333.33333666");
  });
});

function finalization(
  overrides: Partial<QualificationFinalizationInput> = {},
): QualificationFinalizationInput {
  return {
    intentState: "RECONCILED",
    openPositionCount: "0",
    workingOrderCount: "0",
    preLiquidationBalance: "112000",
    postLiquidationBalance: "111500",
    postEquity: "111500",
    floors: { dailyFloor: "98000", trailingFloor: "96000" },
    recordedBreach: false,
    proofs: [
      {
        intentId: "intent-1",
        proofValid: true,
        attempts: [{ outcome: "SETTLED", tradeExecutionId: "x1" }],
      },
    ],
    executionsSinceQualification: [
      { id: "x1", netRealizedPnl: "-500", closeReason: "EVALUATION_QUALIFICATION" },
    ],
    accountSnapshotsAgree: true,
    ...overrides,
  };
}

describe("evaluateQualificationFinalization (T09)", () => {
  it("QPF-1 waits while the liquidation duty is not reconciled", () => {
    expect(evaluateQualificationFinalization(finalization({ intentState: "CLOSING" }))).toEqual({
      type: "LIQUIDATION_PENDING",
    });
  });

  it("QPF-2 records a genuine loss attributable to the close without recomputing the target", () => {
    const decision = evaluateQualificationFinalization(finalization());
    expect(decision.type).toBe("FINAL_READY");
    if (decision.type !== "FINAL_READY") return;
    expect(decision.attribution).toMatchObject({
      balanceChange: "-500",
      liquidationRealizedNet: "-500",
      lossAttributedToQualificationClose: "500",
      targetRecomputed: false,
      leadIntentId: "intent-1",
    });
  });

  it("QPF-3 an independent recorded breach or a floor breach blocks", () => {
    expect(evaluateQualificationFinalization(finalization({ recordedBreach: true }))).toEqual({
      type: "RISK_BLOCKED",
      reasons: ["TERMINAL_BREACH_EXISTS"],
    });
    expect(
      evaluateQualificationFinalization(
        finalization({
          postEquity: "98000",
          floors: { dailyFloor: "98000", trailingFloor: "96000" },
        }),
      ),
    ).toEqual({ type: "RISK_BLOCKED", reasons: ["BREACH_WINS"] });
  });

  it("QPF-4 missing or invalid proof requires review", () => {
    expect(evaluateQualificationFinalization(finalization({ proofs: [] }))).toEqual({
      type: "REVIEW_REQUIRED",
      reason: "LIQUIDATION_PROOF_MISSING",
    });
    expect(
      evaluateQualificationFinalization(
        finalization({ proofs: [{ intentId: "i", proofValid: false, attempts: [] }] }),
      ),
    ).toEqual({ type: "REVIEW_REQUIRED", reason: "LIQUIDATION_PROOF_MISSING" });
  });

  it("QPF-5 an incoherent attribution requires review", () => {
    expect(
      evaluateQualificationFinalization(finalization({ postLiquidationBalance: "111000" })),
    ).toEqual({
      type: "REVIEW_REQUIRED",
      reason: "ATTRIBUTION_INCOHERENT",
    });
  });

  it("QPF-6 remaining exposure or disagreeing snapshots require review", () => {
    expect(evaluateQualificationFinalization(finalization({ openPositionCount: "1" })).type).toBe(
      "REVIEW_REQUIRED",
    );
    expect(
      evaluateQualificationFinalization(finalization({ accountSnapshotsAgree: false })),
    ).toEqual({
      type: "REVIEW_REQUIRED",
      reason: "ACCOUNT_SNAPSHOTS_DISAGREE",
    });
  });

  it("QPF-7 overlapping duties attribute from the lead intent and every execution since qualification", () => {
    const decision = evaluateQualificationFinalization(
      finalization({
        postLiquidationBalance: "111700",
        proofs: [
          {
            intentId: "lead",
            proofValid: true,
            attempts: [{ outcome: "SETTLED", tradeExecutionId: "x1" }],
          },
          {
            intentId: "qual",
            proofValid: true,
            attempts: [{ outcome: "SETTLED", tradeExecutionId: "x2" }],
          },
        ],
        executionsSinceQualification: [
          { id: "x1", netRealizedPnl: "-500", closeReason: "SUBSCRIPTION_EXPIRY" },
          { id: "x2", netRealizedPnl: "200", closeReason: "EVALUATION_QUALIFICATION" },
        ],
      }),
    );
    expect(decision.type).toBe("FINAL_READY");
    if (decision.type !== "FINAL_READY") return;
    expect(decision.attribution.leadIntentId).toBe("lead");
    expect(decision.attribution.intentIds).toEqual(["lead", "qual"]);
    expect(decision.attribution.otherRealizedNet).toBe("-500");
  });

  it("QPF-8 coherent balance arithmetic cannot substitute for execution attribution in the duty proof", () => {
    expect(
      evaluateQualificationFinalization(
        finalization({
          postLiquidationBalance: "111500",
          proofs: [{ intentId: "qual", proofValid: true, attempts: [] }],
          executionsSinceQualification: [
            { id: "unproven", netRealizedPnl: "-500", closeReason: "EVALUATION_QUALIFICATION" },
          ],
        }),
      ),
    ).toEqual({ type: "REVIEW_REQUIRED", reason: "EXECUTION_ATTRIBUTION_MISSING" });
  });
});

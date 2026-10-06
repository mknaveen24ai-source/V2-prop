import type {
  ChallengeRuleSnapshotProvider,
  ChallengeRuleSnapshotResult,
} from "../application/index.js";

const CURRENT_CHALLENGE_RULE_SNAPSHOT = Object.freeze({
  schemaVersion: 1,
  businessModel: "ONE_STEP_2026_10",
  ruleVersion: 2,
  dailyReferenceMode: "EOD_CLOSED_BALANCE",
  brokerTimeZone: "UTC",
  maxDrawdownLock: false,
  phases: [{ phaseNumber: 1, profitTargetPercent: "12.00000000" }],
  dailyLossPercent: "2.00000000",
  maxDrawdownPercent: "4.00000000",
  maxDrawdownType: "TRAILING_BALANCE_REFERENCE",
  maxOpenPositions: 10,
  consistencyPercent: "40.00000000",
  scalpingProfitPercentLimit: "20.00000000",
  minimumNonScalpHoldSeconds: 300,
  newsRestrictionEnabled: true,
  highImpactNewsWindowMinutes: 5,
  eaBotsAllowed: false,
  copyTradingAllowed: false,
  hedgingAllowed: false,
  weekendHoldingAllowed: true,
  overnightHoldingAllowed: true,
});

export class CanonicalChallengeRuleSnapshotProvider implements ChallengeRuleSnapshotProvider {
  current(): Promise<ChallengeRuleSnapshotResult> {
    return Promise.resolve({
      ruleSnapshot: CURRENT_CHALLENGE_RULE_SNAPSHOT,
      ruleSnapshotVersion: 2,
    });
  }
}

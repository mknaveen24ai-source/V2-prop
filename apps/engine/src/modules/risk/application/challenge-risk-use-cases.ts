import { randomUUID } from "node:crypto";
import { decimalFromString } from "@propfirm/shared/decimal";
import { dailyReference, riskFloor } from "../domain/index.js";
import type {
  ApplyChallengeDailyRolloverInput,
  AppendDailyRiskStateResult,
  ChallengeDailyRiskStatePersistencePort,
  ChallengeTerminalBreachPersistencePort,
  ChallengeTrailingDrawdownPersistencePort,
  ClaimChallengeTerminalBreachInput,
  RecordSettledTradeBalanceInput,
  RecoverableChallengeBreach,
  TrailingDrawdownState,
  ChallengeLiquidationSettlementProof,
  ChallengeBreachFinalizationResult,
  ClaimChallengeTerminalBreachResult,
} from "./ports.js";

export type ChallengeRiskErrorCode =
  | "MISSING_AUTHORITATIVE_BOUNDARY_EVIDENCE"
  | "DAILY_RISK_STATE_CONFLICT"
  | "DRAWDOWN_STATE_NOT_FOUND"
  | "DRAWDOWN_VERSION_CONFLICT"
  | "CHALLENGE_RISK_NOT_ELIGIBLE"
  | "CHALLENGE_BREACH_EVIDENCE_INVALID"
  | "CHALLENGE_BREACH_NOT_FOUND"
  | "CHALLENGE_BREACH_FINALIZATION_CONFLICT";

export class ChallengeRiskError extends Error {
  constructor(
    readonly code: ChallengeRiskErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ChallengeRiskError";
  }
}

export class ApplyChallengeDailyRollover {
  constructor(private readonly persistence: ChallengeDailyRiskStatePersistencePort) {}

  async execute(input: ApplyChallengeDailyRolloverInput): Promise<AppendDailyRiskStateResult> {
    const boundary = input.boundarySnapshot;
    if (boundary === null) {
      throw new ChallengeRiskError(
        "MISSING_AUTHORITATIVE_BOUNDARY_EVIDENCE",
        "Authoritative EOD Balance, EOD Equity, and boundary timestamp are required",
      );
    }
    const reference = dailyReference(boundary.eodBalance, boundary.eodEquity);
    return this.persistence.appendCanonicalState({
      id: randomUUID(),
      tradingAccountId: input.tradingAccountId,
      brokerTradingDay: input.newBrokerTradingDay,
      referenceBalance: boundary.eodBalance,
      referenceEquity: boundary.eodEquity,
      dailyReference: reference,
      dailyFloor: riskFloor(reference, input.dailyLossPercent),
      referenceSource: "EOD_MAX",
      capturedAt: boundary.boundaryTimestamp,
      ruleSnapshotVersion: input.ruleSnapshotVersion,
    });
  }
}

export class RecordSettledTradeBalanceForRisk {
  constructor(private readonly persistence: ChallengeTrailingDrawdownPersistencePort) {}

  async execute(input: RecordSettledTradeBalanceInput): Promise<TrailingDrawdownState> {
    let state = await this.persistence.loadTrailingState(input.tradingAccountId);
    let expectedVersion = input.expectedDrawdownVersion;

    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (
        decimalFromString(input.newSettledBalance).lessThanOrEqualTo(
          decimalFromString(state.highestBalance),
        )
      ) {
        return state;
      }
      const raised = await this.persistence.raiseTrailingHigh({
        tradingAccountId: input.tradingAccountId,
        newHighestBalance: input.newSettledBalance,
        newFloor: riskFloor(input.newSettledBalance, state.rulePercent),
        settledAt: input.settledAt,
        expectedVersion,
      });
      if (raised !== null) return raised;
      state = await this.persistence.loadTrailingState(input.tradingAccountId);
      expectedVersion = state.version;
    }
    throw new ChallengeRiskError(
      "DRAWDOWN_VERSION_CONFLICT",
      "Trailing drawdown state changed too many times",
    );
  }
}

export class ClaimChallengeTerminalBreach {
  constructor(private readonly persistence: ChallengeTerminalBreachPersistencePort) {}

  execute(input: ClaimChallengeTerminalBreachInput): Promise<ClaimChallengeTerminalBreachResult> {
    return this.persistence.claim(input);
  }
}

export class FinalizeChallengeTerminalBreach {
  constructor(private readonly persistence: ChallengeTerminalBreachPersistencePort) {}

  execute(proof: ChallengeLiquidationSettlementProof): Promise<ChallengeBreachFinalizationResult> {
    return this.persistence.finalize(proof);
  }
}

export class FindRecoverableChallengeBreaches {
  constructor(private readonly persistence: ChallengeTerminalBreachPersistencePort) {}

  execute(): Promise<readonly RecoverableChallengeBreach[]> {
    return this.persistence.findRecoverable();
  }
}

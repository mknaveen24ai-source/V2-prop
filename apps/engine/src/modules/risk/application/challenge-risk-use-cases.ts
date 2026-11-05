import { randomUUID } from "node:crypto";
import { DAILY_REFERENCE_MODES } from "@propfirm/shared/challenge-products";
import { dailyFloorForMode, dailyReference } from "../domain/index.js";
import type {
  ApplyChallengeDailyRolloverInput,
  AppendDailyRiskStateResult,
  ChallengeDailyRiskStatePersistencePort,
  ChallengeTerminalBreachPersistencePort,
  ClaimChallengeTerminalBreachInput,
  RecoverableChallengeBreach,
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
    const expectedBoundary = `${input.newBrokerTradingDay}T00:00:00.000Z`;
    if (
      !/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(expectedBoundary) ||
      !Number.isFinite(boundary.boundaryTimestamp.getTime()) ||
      boundary.boundaryTimestamp.toISOString() !== expectedBoundary
    ) {
      throw new ChallengeRiskError(
        "MISSING_AUTHORITATIVE_BOUNDARY_EVIDENCE",
        "Daily rollover requires the exact 00:00 UTC boundary",
      );
    }
    // This constructed-boundary path is not used by the production UTC fence (PostgresUtcRiskBoundary
    // owns the daily reference, BR-D01). It keeps its original closed-balance basis explicitly until
    // it is removed; it must not be wired into the live path.
    const reference = dailyReference(
      boundary.eodBalance,
      boundary.eodEquity,
      DAILY_REFERENCE_MODES.CLOSED_BALANCE,
    );
    return this.persistence.appendCanonicalState({
      id: randomUUID(),
      tradingAccountId: input.tradingAccountId,
      brokerTradingDay: input.newBrokerTradingDay,
      referenceBalance: boundary.eodBalance,
      referenceEquity: boundary.eodEquity,
      dailyReference: reference,
      dailyFloor: dailyFloorForMode(
        DAILY_REFERENCE_MODES.CLOSED_BALANCE,
        reference,
        boundary.eodBalance,
        input.dailyLossPercent,
      ),
      referenceSource: "EOD_MAX",
      capturedAt: boundary.boundaryTimestamp,
      ruleSnapshotVersion: input.ruleSnapshotVersion,
    });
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

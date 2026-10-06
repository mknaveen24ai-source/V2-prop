import type { ChallengeBreachEvaluation, ChallengeRiskFloorRuleId } from "../domain/index.js";
import type { Clock } from "@propfirm/shared/time";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import type {
  EngineOwnedAccountStatus,
  HydratedDailyRiskState,
  HydratedDrawdownState,
  HydratedTradingAccount,
} from "../../runtime/domain/index.js";
import type { LiveAccountRiskSnapshot } from "../domain/index.js";

export interface ActiveChallengeRule {
  readonly ruleVersion: number;
  readonly dailyLossPercent: string;
  readonly overallLossPercent: string;
}

export interface AuthoritativeBrokerDayBoundarySnapshot {
  readonly eodBalance: string;
  readonly eodEquity: string;
  readonly boundaryTimestamp: Date;
}

export interface ApplyChallengeDailyRolloverInput {
  readonly tradingAccountId: string;
  readonly newBrokerTradingDay: string;
  readonly dailyLossPercent: string;
  readonly ruleSnapshotVersion: number;
  readonly boundarySnapshot: AuthoritativeBrokerDayBoundarySnapshot | null;
}

export interface DailyRiskStateRecord {
  readonly id: string;
  readonly tradingAccountId: string;
  readonly brokerTradingDay: string;
  readonly referenceBalance: string;
  readonly referenceEquity: string;
  readonly dailyReference: string;
  readonly dailyFloor: string;
  readonly referenceSource: "STARTING_BALANCE" | "EOD_MAX";
  readonly capturedAt: Date;
  readonly ruleSnapshotVersion: number;
}

export interface AppendDailyRiskStateResult {
  readonly state: DailyRiskStateRecord;
  readonly drawdown: TrailingDrawdownState;
  readonly replayed: boolean;
}

export interface ChallengeDailyRiskStatePersistencePort {
  appendCanonicalState(state: DailyRiskStateRecord): Promise<AppendDailyRiskStateResult>;
}

export interface TrailingDrawdownState {
  readonly tradingAccountId: string;
  readonly highestBalance: string;
  readonly currentFloor: string;
  readonly rulePercent: string;
  readonly updatedAt: Date;
  readonly version: bigint;
}

export interface ChallengeRiskBreachEvidence {
  readonly triggeredRuleIds: readonly ChallengeRiskFloorRuleId[];
  readonly ruleSnapshotVersion: number;
  readonly brokerTradingDay: string;
  readonly observedBalance: string;
  readonly observedEquity: string;
  readonly daily?: {
    readonly dailyReference: string;
    readonly dailyFloor: string;
  };
  readonly drawdown?: {
    readonly highestBalance: string;
    readonly trailingFloor: string;
  };
  readonly previousEquity?: string;
  readonly evaluationTimestamp?: string;
  readonly quoteTimestamp?: string;
  readonly correlationId?: string;
}

export interface ChallengeNewsBreachEvidence {
  readonly causeType: "NEWS_RULE";
  readonly triggeredRuleIds: readonly ["NEWS-010"];
  readonly economicEventId: string;
  readonly provider?: string;
  readonly providerEventId?: string;
  readonly title?: string;
  readonly currency?: string;
  readonly impact: "HIGH";
  readonly scheduledAt: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly actionType:
    | "OPEN_TRADE"
    | "MANUAL_CLOSE"
    | "MODIFY_SL_TP"
    | "PLACE_PENDING"
    | "CANCEL_PENDING"
    | "PENDING_EXECUTION"
    | "AUTOMATIC_SL_TP"
    | "NEWS_WINDOW_ONSET";
  readonly symbol?: string;
  readonly logicalActionId: string;
  readonly eventKey: string;
  readonly occurredAt: string;
  readonly violationNumber: number;
  readonly strikeLimit: number;
  readonly ruleSnapshotVersion: number;
  readonly relatedOrderId?: string;
  readonly relatedExecutionId?: string;
}

export interface ClaimChallengeTerminalBreachInput {
  readonly riskBreachId: string;
  readonly tradingAccountId: string;
  readonly lifecycleVersion: bigint;
  readonly evaluation: ChallengeBreachEvaluation;
  readonly evidence: ChallengeRiskBreachEvidence;
  readonly detectedAt: Date;
}

export interface ChallengeTerminalBreachRecord {
  readonly riskBreachId: string;
  readonly tradingAccountId: string;
  readonly lifecycleVersion: bigint;
  readonly breachKey: string;
  readonly ruleType: string;
  readonly status: "CLAIMED" | "PROCESSING" | "FINALIZED" | "CORRECTED";
  readonly evidence: ChallengeRiskBreachEvidence | ChallengeNewsBreachEvidence;
  readonly detectedAt: Date;
  readonly finalizedAt: Date | null;
}

export interface FundedStaticBreachRecord {
  readonly riskBreachId: string;
  readonly tradingAccountId: string;
  readonly lifecycleVersion: bigint;
  readonly breachKey: string;
  readonly ruleType: "FUNDED_STATIC_MAX_LOSS" | "FUNDED_DAILY_LOSS";
  readonly status: "PROCESSING" | "FINALIZED";
  readonly evidence: {
    readonly ruleSnapshotVersion: number;
    readonly observedEquity: string;
    readonly staticFloor: string;
    readonly dailyFloor?: string;
    readonly dailyReference?: string;
    readonly previousEquity: string;
    readonly evaluationTimestamp: string;
    readonly quoteTimestamp: string;
  };
  readonly detectedAt: Date;
  readonly finalizedAt: Date | null;
}

export interface FundedStaticBreachPort {
  rollover?(input: {
    readonly tradingAccountId: string;
    readonly brokerTradingDay: string;
    readonly referenceBalance: string;
    readonly referenceEquity: string;
    readonly ruleSnapshotVersion: number;
    readonly capturedAt: Date;
  }): Promise<HydratedDailyRiskState>;
  claim(input: {
    readonly riskBreachId: string;
    readonly tradingAccountId: string;
    readonly lifecycleVersion: bigint;
    readonly ruleSnapshotVersion: number;
    readonly observedEquity: string;
    readonly staticFloor: string;
    readonly ruleType?: "FUNDED_STATIC_MAX_LOSS" | "FUNDED_DAILY_LOSS";
    readonly dailyFloor?: string;
    readonly dailyReference?: string;
    readonly previousEquity: string;
    readonly evaluationTimestamp: Date;
    readonly quoteTimestamp: Date;
  }): Promise<FundedStaticBreachRecord>;
}

export interface CompetitionBreachRecord {
  readonly riskBreachId: string;
  readonly tradingAccountId: string;
  readonly lifecycleVersion: bigint;
  readonly breachKey: string;
  readonly ruleType: "COMPETITION_DAILY_LOSS" | "COMPETITION_MAXIMUM_DRAWDOWN";
  readonly status: "PROCESSING" | "FINALIZED";
  readonly evidence: Readonly<{
    ruleSnapshotVersion: number;
    brokerTradingDay: string;
    observedBalance: string;
    observedEquity: string;
    previousEquity: string;
    dailyReference: string;
    dailyFloor: string | null;
    maximumDrawdownReference: string;
    maximumDrawdownFloor: string | null;
    evaluationTimestamp: string;
    quoteTimestamp: string;
  }>;
  readonly detectedAt: Date;
  readonly finalizedAt: Date | null;
}

export interface CompetitionRiskPort {
  rollover(
    input: Readonly<{
      tradingAccountId: string;
      brokerTradingDay: string;
      referenceBalance: string;
      referenceEquity: string;
      dailyLossPercent: string;
      ruleSnapshotVersion: number;
      capturedAt: Date;
    }>,
  ): Promise<HydratedDailyRiskState>;
  claim(
    input: Readonly<{
      riskBreachId: string;
      tradingAccountId: string;
      lifecycleVersion: bigint;
      ruleSnapshotVersion: number;
      ruleType: CompetitionBreachRecord["ruleType"];
      brokerTradingDay: string;
      observedBalance: string;
      observedEquity: string;
      previousEquity: string;
      dailyReference: string;
      dailyFloor: string | null;
      maximumDrawdownReference: string;
      maximumDrawdownFloor: string | null;
      evaluationTimestamp: Date;
      quoteTimestamp: Date;
    }>,
  ): Promise<CompetitionBreachRecord>;
}

export interface ClaimChallengeTerminalBreachResult {
  readonly breach: ChallengeTerminalBreachRecord;
  readonly claimed: boolean;
}

export interface ChallengeLiquidationSettlementProof {
  readonly kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF";
  readonly riskBreachId: string;
  readonly tradingAccountId: string;
  readonly liquidationOperationId: string;
  readonly finalBalance: string;
  readonly finalEquity: string;
  readonly finalizedAt: Date;
}

export interface ChallengeBreachFinalizationResult {
  readonly breach: ChallengeTerminalBreachRecord;
  readonly challengeId: string;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly finalized: boolean;
}

export interface RecoverableChallengeBreach {
  readonly breach: ChallengeTerminalBreachRecord;
  readonly challengeId: string;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly accountVersion: bigint;
}

export interface ChallengeTerminalBreachPersistencePort {
  claim(input: ClaimChallengeTerminalBreachInput): Promise<ClaimChallengeTerminalBreachResult>;
  finalize(proof: ChallengeLiquidationSettlementProof): Promise<ChallengeBreachFinalizationResult>;
  findRecoverable(): Promise<readonly RecoverableChallengeBreach[]>;
}

export interface BrokerCalendarPort {
  brokerTradingDay(instant: Date): string;
}

export interface LiveRiskHotStatePort {
  readonly accountIds?: readonly string[];
  riskAccountIdsForSymbol(symbol: string): readonly string[];
  requireAccount(accountId: string): HydratedTradingAccount;
  updateAccountRiskSnapshot(
    accountId: string,
    snapshot: LiveAccountRiskSnapshot,
    evaluatedAt: Date,
  ): HydratedTradingAccount;
  updateAccountDailyRiskState(
    accountId: string,
    state: HydratedDailyRiskState,
  ): HydratedTradingAccount;
  updateAccountDrawdownState(
    accountId: string,
    state: HydratedDrawdownState,
  ): HydratedTradingAccount;
  updateAccountRuleSnapshot(accountId: string, rule: ActiveChallengeRule): HydratedTradingAccount;
  updateAccountStatus(
    accountId: string,
    status: EngineOwnedAccountStatus,
    version?: bigint,
  ): HydratedTradingAccount;
}

export interface LiveRiskRuntimePort {
  readonly hotState: LiveRiskHotStatePort | null;
  executeAccountCommand?<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result>;
  executeAcceptedTickAccountCommand<Result>(
    capability: unknown,
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result>;
}

export interface LiveRiskMarketDataPort {
  requireTradableQuote(symbol: string): Pick<AcceptedQuote, "symbol" | "bid" | "ask">;
}

export interface LiveRiskBreachClaimPort {
  execute(input: ClaimChallengeTerminalBreachInput): Promise<ClaimChallengeTerminalBreachResult>;
}

export interface LiveRiskDailyRolloverPort {
  execute(input: ApplyChallengeDailyRolloverInput): Promise<AppendDailyRiskStateResult>;
}

export interface LiveRiskServiceDependencies {
  readonly runtime: LiveRiskRuntimePort;
  readonly marketData: LiveRiskMarketDataPort;
  readonly brokerCalendar: BrokerCalendarPort;
  readonly dailyRollover: LiveRiskDailyRolloverPort;
  readonly breachClaim: LiveRiskBreachClaimPort;
  readonly fundedBreachClaim?: FundedStaticBreachPort;
  readonly competitionRisk?: CompetitionRiskPort;
  readonly clock: Clock;
  readonly createId: () => string;
  readonly concurrency?: number;
  readonly maximumDeferredEvaluations?: number;
}

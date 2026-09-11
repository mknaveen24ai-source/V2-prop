import type { ChallengeBreachEvaluation, ChallengeRiskFloorRuleId } from "../domain/index.js";
import type { Clock } from "@propfirm/shared/time";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import type {
  EngineOwnedAccountStatus,
  HydratedDailyRiskState,
  HydratedTradingAccount,
} from "../../runtime/domain/index.js";
import type { LiveAccountRiskSnapshot } from "../domain/index.js";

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
  readonly replayed: boolean;
}

export interface ChallengeDailyRiskStatePersistencePort {
  appendCanonicalState(state: DailyRiskStateRecord): Promise<AppendDailyRiskStateResult>;
}

export interface RecordSettledTradeBalanceInput {
  readonly tradingAccountId: string;
  readonly newSettledBalance: string;
  readonly settledAt: Date;
  readonly expectedDrawdownVersion: bigint;
}

export interface TrailingDrawdownState {
  readonly tradingAccountId: string;
  readonly highestBalance: string;
  readonly currentFloor: string;
  readonly rulePercent: string;
  readonly updatedAt: Date;
  readonly version: bigint;
}

export interface RaiseTrailingHighInput {
  readonly tradingAccountId: string;
  readonly newHighestBalance: string;
  readonly newFloor: string;
  readonly settledAt: Date;
  readonly expectedVersion: bigint;
}

export interface ChallengeTrailingDrawdownPersistencePort {
  loadTrailingState(tradingAccountId: string): Promise<TrailingDrawdownState>;
  raiseTrailingHigh(input: RaiseTrailingHighInput): Promise<TrailingDrawdownState | null>;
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
    | "AUTOMATIC_SL_TP";
  readonly symbol?: string;
  readonly logicalActionId: string;
  readonly eventKey: string;
  readonly occurredAt: string;
  readonly violationNumber: 2;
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
  updateAccountStatus(
    accountId: string,
    status: EngineOwnedAccountStatus,
    version?: bigint,
  ): HydratedTradingAccount;
}

export interface LiveRiskRuntimePort {
  readonly hotState: LiveRiskHotStatePort | null;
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
  readonly clock: Clock;
  readonly createId: () => string;
  readonly concurrency?: number;
  readonly maximumDeferredEvaluations?: number;
}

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
  readonly ruleType: "FUNDED_STATIC_MAX_LOSS" | "FUNDED_DAILY_LOSS" | "FUNDED_INACTIVITY";
  readonly status: "PROCESSING" | "FINALIZED";
  readonly evidence:
    | {
        readonly ruleSnapshotVersion: number;
        readonly observedEquity: string;
        readonly staticFloor: string;
        readonly dailyFloor?: string;
        readonly dailyReference?: string;
        readonly previousEquity: string;
        readonly evaluationTimestamp: string;
        readonly quoteTimestamp: string;
      }
    | {
        readonly fundedAccountId: string;
        readonly inactivityDeadlineAt: string;
        readonly claimedAt: string;
      };
  readonly detectedAt: Date;
  readonly finalizedAt: Date | null;
}

export interface FundedStaticBreachPort {
  claim(input: {
    readonly riskBreachId: string;
    readonly tradingAccountId: string;
    readonly lifecycleVersion: bigint;
    readonly ruleSnapshotVersion: number;
    readonly observedEquity: string;
    readonly staticFloor: string;
    readonly ruleType?: "FUNDED_STATIC_MAX_LOSS";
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
  getAccount?(accountId: string): HydratedTradingAccount | undefined;
  markAccountRiskUnavailable?(accountId: string): HydratedTradingAccount;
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
  /** Serialized claim of a stored breach candidate ahead of other version-changing commands. */
  executeRiskClaimAccountCommand?<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result>;
  /** Serialized, side-effect-free observation while shared command authority is unavailable. */
  executeRiskObservationAccountCommand?<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result>;
}

export interface LiveRiskMarketDataPort {
  requireTradableQuote(
    symbol: string,
  ): Pick<AcceptedQuote, "symbol" | "bid" | "ask"> &
    Partial<
      Pick<
        AcceptedQuote,
        | "providerId"
        | "feedInstanceId"
        | "normalizedSequence"
        | "providerTimestamp"
        | "receivedTimestamp"
      >
    >;
  /** The accepted tick's quote with exactly `requireTradableQuote` authority. Acceptance alone
   * never authorizes numeric risk: a non-executable tick throws a typed unavailability error. */
  requireTradableAcceptedQuote(quote: AcceptedQuote): AcceptedQuote;
}

/** One authoritative quote used by a complete risk snapshot. */
export interface RiskQuoteEvidence {
  readonly symbol: string;
  readonly bid: string;
  readonly ask: string;
  readonly providerId: string | null;
  readonly feedInstanceId: string | null;
  readonly normalizedSequence: string | null;
  readonly providerTimestamp: string | null;
  readonly receivedTimestamp: string | null;
}

/** The exact claim a complete, threshold-decisive snapshot requires; claim ports re-verify it. */
export type RiskBreachDecision = Readonly<
  | {
      kind: "CHALLENGE";
      evaluation: ChallengeBreachEvaluation;
      evidence: ChallengeRiskBreachEvidence;
      detectedAt: string;
    }
  | {
      kind: "FUNDED_STATIC";
      ruleSnapshotVersion: number;
      observedEquity: string;
      staticFloor: string;
      previousEquity: string;
      evaluationTimestamp: string;
      quoteTimestamp: string;
    }
  | {
      kind: "COMPETITION";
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
      evaluationTimestamp: string;
      quoteTimestamp: string;
    }
>;

/** Evidence of a breach observed while it could not be claimed. It is bound to one immutable
 * account epoch and is only ever claimed against that same epoch. */
export interface RiskBreachCandidate {
  readonly key: string;
  readonly accountId: string;
  readonly accountVersion: string;
  readonly epoch: string;
  readonly decision: RiskBreachDecision;
  readonly snapshot: LiveAccountRiskSnapshot;
  readonly quotes: readonly RiskQuoteEvidence[];
  readonly observedAt: string;
  readonly unavailableReason: string;
}

export type RiskObligationCaptureResult = Readonly<
  | { outcome: "CAPTURED" }
  | { outcome: "EXISTING"; status: "PENDING" | "RESOLVED" | "SUPERSEDED" }
  | { outcome: "SUPERSEDED" }
  | { outcome: "ACCOUNT_NOT_ACTIVE" }
>;

export interface StoredRiskObligation {
  readonly status: "PENDING" | "SUPERSEDED";
  readonly candidate: RiskBreachCandidate;
}

export type RiskObligationResolution = Readonly<
  | { kind: "CLAIMED"; riskBreachId: string; resolvedAt: Date }
  | { kind: "ACCOUNT_NOT_ACTIVE"; resolvedAt: Date }
>;

/** Durable breach candidates in the generic idempotency store. Completion requires durable
 * proof that the account left ACTIVE; an epoch mismatch is retained as FAILED_FINAL evidence. */
export interface RiskObligationPersistencePort {
  capture(candidate: RiskBreachCandidate): Promise<RiskObligationCaptureResult>;
  listOpen(): Promise<readonly StoredRiskObligation[]>;
  resolve(
    candidate: RiskBreachCandidate,
    resolution: RiskObligationResolution,
  ): Promise<"RESOLVED" | "ALREADY_RESOLVED" | "ACCOUNT_ACTIVE">;
  supersede(candidate: RiskBreachCandidate, reason: string, at: Date): Promise<void>;
}

/** A pending EPOCH_SUPERSEDED_BREACH hold and its immutable captured candidate. */
export interface PendingLateClaim {
  readonly holdId: string;
  readonly accountId: string;
  readonly candidate: RiskBreachCandidate;
}

/** Shared durable account risk holds (migration 0048), as the Engine reads and reconciles them.
 * Holds are created inside the risk-obligation and continuity transactions, never here. */
export interface AccountRiskHoldPort {
  /** Every account with a pending hold, keyset-paged over the pending-only index. */
  pendingAccounts(): Promise<ReadonlySet<string>>;
  pendingLateClaims(limit: number): Promise<readonly PendingLateClaim[]>;
  /** Final AUTOMATIC_LATE_CLAIM resolution referencing the claimed breach. */
  resolveLateClaim(holdId: string, riskBreachId: string, at: Date): Promise<boolean>;
  recordAttempt(holdId: string, code: string, at: Date): Promise<void>;
  /** A pending hold on an account that already carries an uncorrected terminal breach is moot:
   * the terminal treatment already applies. Resolves up to `limit` such holds. */
  resolveWithExistingBreaches(limit: number, at: Date): Promise<number>;
}

export interface LiveRiskBreachClaimPort {
  execute(input: ClaimChallengeTerminalBreachInput): Promise<ClaimChallengeTerminalBreachResult>;
}

export interface LiveRiskDailyRolloverPort {
  execute(input: ApplyChallengeDailyRolloverInput): Promise<AppendDailyRiskStateResult>;
}

/** Evidence that a mapped EOD-equity evaluation account is at or above its profit target. */
export interface EquityTargetWitnessInput {
  readonly accountId: string;
  /** Version of the hot account actually valued; never stamped from a later durable read. */
  readonly accountVersion: string;
  /** Complete position set used by that valuation, including positions being closed. */
  readonly positionVersions: readonly { readonly id: string; readonly version: string }[];
  /** Exact live equity (8 dp) of the complete risk snapshot. */
  readonly equity: string;
  /** The hot closed balance the equity was computed from. */
  readonly balance: string;
  readonly quotes: readonly RiskQuoteEvidence[];
  readonly observedAt: Date;
  /** Earliest executable-quote staleness expiry across the quotes. */
  readonly validUntil: Date;
}

export interface EquityTargetWitnessPort {
  observe(input: EquityTargetWitnessInput): Promise<"EMITTED" | "NOT_APPLICABLE">;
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
  readonly obligations?: RiskObligationPersistencePort;
  readonly holds?: AccountRiskHoldPort;
  /** Optional T08 trigger: witnesses target-reaching equity of mapped EOD-equity accounts. */
  readonly equityWitness?: EquityTargetWitnessPort;
  /** Executable-quote staleness expiry (the Engine's existing limit); required with a witness. */
  readonly quoteExpiresAt?: (quote: { symbol: string; receivedTimestamp?: string }) => Date;
  /** Accounts with an unclaimed breach candidate before all new-risk admission closes. */
  readonly maximumPendingRiskObligations?: number;
  readonly onDiagnostic?: (event: Readonly<Record<string, string>>) => void;
}

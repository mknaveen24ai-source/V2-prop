import type { Clock } from "@propfirm/shared/time";
import type {
  HydratedAcceptedOrder,
  HydratedExecutableOrder,
  HydratedTriggeredOrder,
  HydratedPendingOrder,
  HydratedPosition,
  HydratedTradingAccount,
} from "../../runtime/domain/index.js";
import type {
  Day31InitialOrderStatus,
  OrderSide,
  OrderRecord,
  ValidatedPlaceOrderCommand,
} from "../domain/index.js";

export interface PersistOrderInput {
  readonly validateQuote?: () => void;
  readonly id: string;
  readonly command: ValidatedPlaceOrderCommand;
  readonly expectedAccountVersion: bigint;
  readonly status: Day31InitialOrderStatus;
  readonly createdAt: Date;
}

export type PersistOrderResult = Readonly<
  { outcome: "CREATED"; order: OrderRecord } | { outcome: "REPLAY"; order: OrderRecord }
>;

export type CancelPendingOrderPersistenceResult = Readonly<
  | { outcome: "CANCELLED"; order: OrderRecord }
  | { outcome: "ALREADY_CANCELLED"; order: OrderRecord }
  | { outcome: "NOT_FOUND" }
  | { outcome: "ACCOUNT_MISMATCH" }
  | { outcome: "NOT_PENDING" }
>;

export interface OrderPersistencePort {
  findByCommand(accountId: string, clientCommandId: string): Promise<OrderRecord | undefined>;
  createOrReplay(input: PersistOrderInput): Promise<PersistOrderResult>;
  cancelPending(
    accountId: string,
    orderId: string,
    cancelledAt: Date,
  ): Promise<CancelPendingOrderPersistenceResult>;
}

export interface PersistOpeningExecutionInput {
  readonly expectedBalance?: string;
  readonly validateQuote?: () => void;
  readonly quoteValidUntil?: Date;
  readonly orderId: string;
  readonly accountId: string;
  readonly expectedOrderStatus: "ACCEPTED" | "TRIGGERED" | "PENDING";
  readonly executionId: string;
  readonly positionId: string;
  readonly rawProviderBid: string;
  readonly rawProviderAsk: string;
  readonly effectiveBid: string;
  readonly effectiveAsk: string;
  readonly spreadMarkupPoints: string;
  readonly slippageCategory: "MARKET" | "STOP_TRIGGER" | null;
  readonly slippagePoints: string;
  readonly baseExecutionPrice: string;
  readonly executionPrice: string;
  readonly commission: string;
  readonly swap: string;
  readonly provider: string;
  readonly providerTimestamp: Date;
  readonly executedAt: Date;
  readonly requiredMargin: string;
  readonly plannedRiskEvidence?: Readonly<{
    specialRuleType: "PRECISION_SCORE" | "AXIS_IDEA_RISK";
    plannedLoss: string;
    validStopLoss: boolean;
  }>;
  readonly policy: Readonly<{
    maxOpenPositions: number | null;
    hedgingRestricted: boolean;
  }>;
}

export interface OpeningPositionRecord {
  readonly id: string;
  readonly tradingAccountId: string;
  readonly symbol: string;
  readonly side: OrderSide;
  readonly initialVolume: string;
  readonly openVolume: string;
  readonly entryPrice: string;
  readonly requiredMargin: string;
  readonly stopLoss: string | null;
  readonly takeProfit: string | null;
  readonly openedAt: Date;
  readonly status: "OPEN" | "CLOSING" | "CLOSED";
  readonly version: bigint;
}

export type PersistOpeningExecutionResult = Readonly<
  | { outcome: "FILLED"; order: OrderRecord; position: OpeningPositionRecord }
  | { outcome: "ALREADY_FILLED"; order: OrderRecord; position: OpeningPositionRecord }
  | { outcome: "NOT_FOUND" }
  | { outcome: "ACCOUNT_MISMATCH" }
  | { outcome: "STATUS_MISMATCH" }
  | { outcome: "ACCOUNT_INACTIVE" }
  | { outcome: "POSITION_LIMIT_REACHED" }
  | { outcome: "HEDGING_RESTRICTED" }
  | { outcome: "PLANNED_RISK_LIMIT_EXCEEDED" }
>;

export interface OpeningExecutionPersistencePort {
  persistOpeningExecution(
    input: PersistOpeningExecutionInput,
  ): Promise<PersistOpeningExecutionResult>;
}

export interface OrderHotStatePort {
  addTriggeredOrder(order: HydratedTriggeredOrder): void;
  getTriggeredOrder(orderId: string): HydratedTriggeredOrder | undefined;
  removeTriggeredOrder(orderId: string, accountId: string): void;
  outstandingTriggeredOrders(): readonly HydratedTriggeredOrder[];
  triggeredOrdersForSymbol(symbol: string): readonly HydratedTriggeredOrder[];
  acceptedOrdersForSymbol(symbol: string): readonly HydratedAcceptedOrder[];
  addPendingOrder(order: HydratedPendingOrder): void;
  addAcceptedOrder(order: HydratedAcceptedOrder): void;
  addPosition(position: HydratedPosition): void;
  getPendingOrder(orderId: string): HydratedPendingOrder | undefined;
  pendingOrdersForSymbol(symbol: string): readonly HydratedPendingOrder[];
  getAcceptedOrder(orderId: string): HydratedAcceptedOrder | undefined;
  removePendingOrder(orderId: string, accountId: string): HydratedPendingOrder | undefined;
  removeAcceptedOrder(orderId: string, accountId?: string): HydratedAcceptedOrder | undefined;
  outstandingAcceptedOrders(): readonly HydratedAcceptedOrder[];
  updateAccountStatus?(
    accountId: string,
    status: "ACTIVE" | "LOCKED" | "BREACH_PROCESSING",
    version?: bigint,
  ): HydratedTradingAccount;
}

export interface NewsWindowGuardPort {
  enforce(
    input: Readonly<{
      accountId: string;
      symbol: string;
      actionType: "OPEN_TRADE" | "PLACE_PENDING" | "PENDING_EXECUTION";
      logicalActionId: string;
      occurredAt: Date;
    }>,
  ): Promise<void>;
}

export interface OrderRuntimePort {
  readonly hotState: OrderHotStatePort | null;
  executeAcceptedTickAccountCommand<Result>(
    capability: unknown,
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result>;
  executeAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result>;
  executeReplaySafeAccountCommand<Result>(
    accountId: string,
    operation: (
      account: HydratedTradingAccount,
      assertReadyForNewCommand: () => void,
    ) => Promise<Result>,
  ): Promise<Result>;
  synchronizeMarketDataRequirements(): void;
  /** PF-07: waits, outside any account lane, until no accepted tick is queued or in flight;
   * false on timeout or lost market-data authority. */
  awaitAcceptedTickDrain?(timeoutMilliseconds: number): Promise<boolean>;
  /** Account-scoped risk-increasing admission; throws EngineRuntimeUnavailableError. */
  assertAccountReadyForNewExposure?(accountId: string, instrument?: string): void;
}

export interface OrderMarketDataPort {
  requireTradableQuote(symbol: string): unknown;
}

export interface MarketExecutionQuote {
  readonly receivedTimestamp?: string;
  readonly symbol: string;
  readonly bid: string;
  readonly ask: string;
  readonly providerId: string;
  readonly providerTimestamp: string | null;
}

export interface MarketExecutionMarketDataPort {
  quoteExpiresAt?(quote: MarketExecutionQuote): Date;
  requireTradableQuote(symbol: string): MarketExecutionQuote;
}

export interface MarketExecutionPolicy {
  readonly maxOpenPositions: number | null;
  readonly hedgingRestricted: boolean;
  readonly spreadMarkupPoints: string;
  readonly adverseSlippagePoints: string;
  readonly commission: string;
  readonly requiredMargin: string;
}

export type MarketExecutionPolicyDecision = Readonly<
  | { available: true; policy: MarketExecutionPolicy }
  | { available: false; reason: "REQUIRED_MARGIN_UNAVAILABLE" }
>;

export interface MarketExecutionPolicyPort {
  resolveMarketExecutionPolicy(
    account: HydratedTradingAccount,
    order: HydratedExecutableOrder,
    quote: MarketExecutionQuote,
  ): MarketExecutionPolicyDecision | Promise<MarketExecutionPolicyDecision>;
}

export interface MarketExecutionServiceDependencies {
  readonly runtime: OrderRuntimePort;
  readonly persistence: OpeningExecutionPersistencePort;
  readonly marketData: MarketExecutionMarketDataPort;
  readonly policy: MarketExecutionPolicyPort;
  readonly clock: Clock;
  readonly createId: () => string;
  readonly newsWindow?: NewsWindowGuardPort;
}

export interface AcceptedMarketExecutionPort {
  execute(
    command: Readonly<{ accountId: string; orderId: string }>,
    capability?: unknown,
  ): Promise<unknown>;
}

export interface ExecutionRecoveryRuntimePort {
  readonly hotState: Pick<
    OrderHotStatePort,
    | "outstandingAcceptedOrders"
    | "outstandingTriggeredOrders"
    | "acceptedOrdersForSymbol"
    | "triggeredOrdersForSymbol"
  > | null;
  status(): Readonly<{ ready: boolean }>;
  onReady(handler: () => void | Promise<void>): () => void;
}

export interface ExecutionRecoveryServiceDependencies {
  readonly runtime: ExecutionRecoveryRuntimePort;
  readonly executionService: AcceptedMarketExecutionPort;
  readonly concurrency?: number;
}

export interface TriggerPendingOrderInput {
  readonly validateQuote?: () => void;
  readonly accountId: string;
  readonly orderId: string;
  readonly expectedVersion: bigint;
  readonly expectedAccountVersion: bigint;
  readonly triggeredAt: Date;
}

export type TriggerPendingOrderPersistenceResult = Readonly<
  | { outcome: "TRIGGERED"; order: OrderRecord }
  | { outcome: "ALREADY_TRIGGERED"; order: OrderRecord }
  | { outcome: "NOT_PENDING"; order: OrderRecord }
  | { outcome: "VERSION_MISMATCH"; order: OrderRecord }
  | { outcome: "ACCOUNT_INACTIVE" }
  | { outcome: "ACCOUNT_STATE_STALE" }
  | { outcome: "NOT_FOUND" }
  | { outcome: "ACCOUNT_MISMATCH" }
>;

export interface PendingTriggerPersistencePort {
  triggerPending(input: TriggerPendingOrderInput): Promise<TriggerPendingOrderPersistenceResult>;
}

export interface PendingTriggerRuntimePort {
  readonly hotState: Pick<
    OrderHotStatePort,
    | "getPendingOrder"
    | "pendingOrdersForSymbol"
    | "removePendingOrder"
    | "addTriggeredOrder"
    | "updateAccountStatus"
  > | null;
  status(): Readonly<{ ready: boolean }>;
  executeAcceptedTickAccountCommand<Result>(
    capability: unknown,
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result>;
  executeAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result>;
  synchronizeMarketDataRequirements(): void;
  /** Account-scoped risk-increasing admission; throws EngineRuntimeUnavailableError. */
  assertAccountReadyForNewExposure?(accountId: string, instrument?: string): void;
}

export interface PendingTriggerServiceDependencies {
  readonly marketData?: OrderMarketDataPort;
  readonly runtime: PendingTriggerRuntimePort;
  readonly persistence: PendingTriggerPersistencePort;
  readonly clock: Clock;
  readonly newsWindow?: NewsWindowGuardPort;
}

export interface OrderSymbolRegistryPort {
  getByCanonical(symbol: string): Readonly<{ enabled: boolean }> | undefined;
}

export interface OrderServiceDependencies {
  readonly runtime: OrderRuntimePort;
  readonly persistence: OrderPersistencePort;
  readonly marketData: OrderMarketDataPort;
  readonly symbolRegistry: OrderSymbolRegistryPort;
  readonly clock: Clock;
  readonly createId: () => string;
  readonly newsWindow?: NewsWindowGuardPort;
  /** PF-07: how long a new order may wait for an in-flight accepted tick to drain before it is
   * refused as ENGINE_UNAVAILABLE. 0 or absent refuses at once. Keep it well below the API's
   * internal request timeout. */
  readonly admissionWaitMilliseconds?: number;
}

export class OrderPersistenceFailure extends Error {
  override readonly name = "OrderPersistenceFailure";
}

export type ProtectiveCloseReason = "STOP_LOSS" | "TAKE_PROFIT";

/** Exact accepted-quote identity that touched the persisted level. It is trigger evidence only
 * and never prices a later execution. */
export interface ProtectionTriggerQuoteEvidence {
  readonly providerId: string;
  readonly feedInstanceId: string;
  readonly normalizedSequence: string;
  readonly bid: string;
  readonly ask: string;
  readonly providerTimestamp: string | null;
  readonly receivedTimestamp: string;
  readonly marketState: "OPEN" | "CLOSED" | "SUSPENDED" | null;
}

export interface ProtectionTriggerCaptureRequest {
  readonly accountId: string;
  readonly positionId: string;
  readonly symbol: string;
  readonly quote: ProtectionTriggerQuoteEvidence;
  readonly observedAt: Date;
}

/** Immutable trigger evidence, revalidated against durable position truth at capture. */
export interface ProtectionTriggerEvidence {
  readonly accountId: string;
  readonly positionId: string;
  readonly symbol: string;
  readonly side: "BUY" | "SELL";
  readonly reason: ProtectiveCloseReason;
  readonly triggeringPositionVersion: string;
  readonly protectionLevel: string;
  readonly openVolumeAtTrigger: string;
  readonly quote: ProtectionTriggerQuoteEvidence;
  readonly observedAt: string;
}

export interface ProtectionObligation {
  readonly key: string;
  readonly evidence: ProtectionTriggerEvidence;
}

export type ProtectionTriggerCaptureResult = Readonly<
  | { outcome: "CAPTURED" | "PENDING"; obligation: ProtectionObligation }
  | { outcome: "RESOLVED" }
  | {
      outcome: "NOT_TRIGGERED";
      reason:
        "ACCOUNT_NOT_FOUND" | "ACCOUNT_NOT_ACTIVE" | "POSITION_NOT_OPEN" | "PROTECTION_NOT_TOUCHED";
    }
>;

export interface DurableProtectedPosition {
  readonly accountStatus: string | null;
  readonly positionStatus: string | null;
  readonly openVolume: string | null;
  readonly version: string | null;
}

export type ProtectionObligationResolution = Readonly<
  | {
      kind: "SETTLED";
      executionId: string;
      closeCommandId: string;
      closedVolume: string;
      positionVersion: string;
      resolvedAt: Date;
    }
  | { kind: "POSITION_FLAT"; resolvedAt: Date }
>;

export type ProtectionObligationResolveResult = "RESOLVED" | "ALREADY_RESOLVED" | "NOT_FLAT";

/** Durable SL/TP obligations in the existing idempotency store; resolution requires a
 * PostgreSQL-verified flat position, never an account-status inference. */
export interface ProtectionTriggerPersistencePort {
  capture(request: ProtectionTriggerCaptureRequest): Promise<ProtectionTriggerCaptureResult>;
  listUnresolved(): Promise<readonly ProtectionObligation[]>;
  inspect(accountId: string, positionId: string): Promise<DurableProtectedPosition>;
  resolve(
    key: string,
    positionId: string,
    resolution: ProtectionObligationResolution,
  ): Promise<ProtectionObligationResolveResult>;
}

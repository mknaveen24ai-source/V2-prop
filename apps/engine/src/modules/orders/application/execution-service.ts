import { TradableQuoteUnavailableError } from "../../market-data/application/index.js";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import { EngineHotStateError, type HydratedTradingAccount } from "../../runtime/domain/index.js";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import {
  calculateExecutionPricing,
  ExecutionPricingValidationError,
  LimitOrderUnmarketableError,
} from "../domain/index.js";
import {
  OrderPersistenceFailure,
  type MarketExecutionServiceDependencies,
  type PersistOpeningExecutionResult,
} from "./ports.js";

const NUMERIC_24_8_MAX_INTEGER_DIGITS = 16;
const NUMERIC_24_8_MAX_FRACTIONAL_DIGITS = 8;

export interface ExecuteAcceptedMarketOrderCommand {
  readonly accountId: string;
  readonly orderId: string;
}

export type MarketExecutionResult = Readonly<
  | {
      outcome: "EXECUTED";
      orderId: string;
      executionId: string;
      positionId: string;
      executionPrice: string;
      executedAt: Date;
    }
  | { outcome: "ALREADY_PROCESSED"; orderId: string }
>;

export type MarketExecutionErrorCode =
  | "ENGINE_UNAVAILABLE"
  | "ACCOUNT_NOT_ACTIVE"
  | "ACCEPTED_ORDER_NOT_FOUND"
  | "FEED_UNAVAILABLE"
  | "MARGIN_UNAVAILABLE"
  | "LIMIT_UNMARKETABLE"
  | "EXECUTION_CONFIGURATION_INVALID"
  | "POSITION_LIMIT_REACHED"
  | "HEDGING_RESTRICTED"
  | "EXECUTION_REJECTED"
  | "PERSISTENCE_FAILURE";

export class MarketExecutionError extends Error {
  override readonly name = "MarketExecutionError";

  constructor(
    readonly code: MarketExecutionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export class MarketExecutionService {
  constructor(private readonly dependencies: MarketExecutionServiceDependencies) {}

  async execute(
    command: ExecuteAcceptedMarketOrderCommand,
    capability?: unknown,
  ): Promise<MarketExecutionResult> {
    try {
      if (command.accountId.trim().length === 0 || command.orderId.trim().length === 0) {
        throw new MarketExecutionError(
          "ACCEPTED_ORDER_NOT_FOUND",
          "accountId and orderId are required",
        );
      }
      const operation = async (account: HydratedTradingAccount) =>
        this.#executeSerialized(command, account);
      if (capability !== undefined) {
        return await this.dependencies.runtime.executeAcceptedTickAccountCommand(
          capability,
          command.accountId,
          operation,
        );
      }
      return await this.dependencies.runtime.executeAccountCommand(command.accountId, operation);
    } catch (error: unknown) {
      throw this.#normalizeFailure(error);
    }
  }

  async #executeSerialized(
    command: ExecuteAcceptedMarketOrderCommand,
    account: HydratedTradingAccount,
  ): Promise<MarketExecutionResult> {
    this.#requireActiveAccount(account);
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) {
      throw new MarketExecutionError("ENGINE_UNAVAILABLE", "Engine hot state is unavailable");
    }
    const order =
      hotState.getAcceptedOrder(command.orderId) ?? hotState.getTriggeredOrder(command.orderId);
    if (order === undefined || order.tradingAccountId !== command.accountId) {
      throw new MarketExecutionError(
        "ACCEPTED_ORDER_NOT_FOUND",
        "Accepted MARKET order was not found",
      );
    }

    const quote = this.dependencies.marketData.requireTradableQuote(order.symbol);
    if (quote.symbol !== order.symbol) {
      throw new MarketExecutionError(
        "FEED_UNAVAILABLE",
        "Current quote does not match the order symbol",
      );
    }
    if (quote.providerTimestamp === null) {
      throw new MarketExecutionError(
        "FEED_UNAVAILABLE",
        "Current quote has no authoritative provider timestamp",
      );
    }
    const providerTimestamp = new Date(quote.providerTimestamp);
    if (!Number.isFinite(providerTimestamp.getTime())) {
      throw new MarketExecutionError(
        "FEED_UNAVAILABLE",
        "Current quote has an invalid provider timestamp",
      );
    }

    const policyDecision = await this.dependencies.policy.resolveMarketExecutionPolicy(
      account,
      order,
      quote,
    );
    if (!policyDecision.available) {
      throw new MarketExecutionError(
        "MARGIN_UNAVAILABLE",
        "Authoritative required margin is unavailable",
      );
    }
    const requiredMargin = this.#requirePositiveRequiredMargin(
      policyDecision.policy.requiredMargin,
    );
    const pricing = calculateExecutionPricing({
      providerBid: quote.bid,
      providerAsk: quote.ask,
      spreadMarkupPoints: policyDecision.policy.spreadMarkupPoints,
      side: order.side,
      adverseSlippagePoints: policyDecision.policy.adverseSlippagePoints,
      ...(order.orderType === "LIMIT" ? { limitPrice: order.requestedPrice } : {}),
    });
    const executionId = this.dependencies.createId();
    const positionId = this.dependencies.createId();
    const executedAt = this.dependencies.clock.now();
    const persisted = await this.dependencies.persistence.persistOpeningExecution({
      orderId: order.id,
      accountId: order.tradingAccountId,
      expectedOrderStatus: order.orderType === "MARKET" ? "ACCEPTED" : "TRIGGERED",
      executionId,
      positionId,
      rawProviderBid: quote.bid,
      rawProviderAsk: quote.ask,
      effectiveBid: pricing.effectiveBid,
      effectiveAsk: pricing.effectiveAsk,
      spreadMarkupPoints: policyDecision.policy.spreadMarkupPoints,
      slippageCategory:
        order.orderType === "STOP"
          ? "STOP_TRIGGER"
          : order.orderType === "MARKET"
            ? "MARKET"
            : null,
      slippagePoints: policyDecision.policy.adverseSlippagePoints,
      baseExecutionPrice: pricing.baseExecutionPrice,
      executionPrice: pricing.executionPrice,
      commission: policyDecision.policy.commission,
      swap: "0",
      provider: quote.providerId,
      providerTimestamp,
      executedAt,
      requiredMargin,
      policy: {
        maxOpenPositions: policyDecision.policy.maxOpenPositions,
        hedgingRestricted: policyDecision.policy.hedgingRestricted,
      },
    });

    if (persisted.outcome !== "FILLED" && persisted.outcome !== "ALREADY_FILLED")
      this.#throwRejected(persisted);

    if (persisted.position.status !== "CLOSED") {
      hotState.addPosition({ ...persisted.position, status: persisted.position.status });
    }
    hotState.removeAcceptedOrder(order.id, order.tradingAccountId);
    hotState.removeTriggeredOrder(order.id, order.tradingAccountId);
    this.dependencies.runtime.synchronizeMarketDataRequirements();
    if (persisted.outcome === "ALREADY_FILLED") {
      return Object.freeze({ outcome: "ALREADY_PROCESSED", orderId: order.id });
    }
    return Object.freeze({
      outcome: "EXECUTED",
      orderId: order.id,
      executionId,
      positionId: persisted.position.id,
      executionPrice: persisted.position.entryPrice,
      executedAt: new Date(persisted.position.openedAt),
    });
  }

  #requirePositiveRequiredMargin(value: string): string {
    try {
      const normalizedIntegerZeros = value.replace(/^0+(?=\d)/, "");
      const requiredMargin = decimalFromString(normalizedIntegerZeros);
      if (!requiredMargin.greaterThan(0)) throw new Error("Required margin must be positive");
      const normalizedMargin = decimalToString(requiredMargin);
      const [integerPart, fractionalPart = ""] = normalizedMargin.split(".");
      if (
        integerPart === undefined ||
        integerPart.length > NUMERIC_24_8_MAX_INTEGER_DIGITS ||
        fractionalPart.length > NUMERIC_24_8_MAX_FRACTIONAL_DIGITS
      ) {
        throw new Error("Required margin exceeds numeric(24,8)");
      }
      return normalizedMargin;
    } catch {
      throw new MarketExecutionError(
        "MARGIN_UNAVAILABLE",
        "Authoritative required margin is unavailable",
      );
    }
  }

  #requireActiveAccount(account: HydratedTradingAccount): void {
    if (account.status !== "ACTIVE") {
      throw new MarketExecutionError("ACCOUNT_NOT_ACTIVE", "Trading account is not active");
    }
  }

  #throwRejected(
    result: Exclude<PersistOpeningExecutionResult, { outcome: "FILLED" | "ALREADY_FILLED" }>,
  ): never {
    if (result.outcome === "POSITION_LIMIT_REACHED") {
      throw new MarketExecutionError("POSITION_LIMIT_REACHED", "Open-position limit reached");
    }
    if (result.outcome === "HEDGING_RESTRICTED") {
      throw new MarketExecutionError("HEDGING_RESTRICTED", "Opposite-side exposure is restricted");
    }
    if (result.outcome === "ACCOUNT_INACTIVE") {
      throw new MarketExecutionError("ACCOUNT_NOT_ACTIVE", "Trading account is not active");
    }
    throw new MarketExecutionError("EXECUTION_REJECTED", "Opening execution was rejected safely");
  }

  #normalizeFailure(error: unknown): MarketExecutionError {
    if (error instanceof MarketExecutionError) return error;
    if (error instanceof TradableQuoteUnavailableError) {
      return new MarketExecutionError(
        "FEED_UNAVAILABLE",
        "A fresh current-feed quote is unavailable for execution",
      );
    }
    if (error instanceof ExecutionPricingValidationError) {
      return new MarketExecutionError("EXECUTION_CONFIGURATION_INVALID", error.message);
    }
    if (error instanceof LimitOrderUnmarketableError) {
      return new MarketExecutionError("LIMIT_UNMARKETABLE", error.message);
    }
    if (error instanceof OrderPersistenceFailure) {
      return new MarketExecutionError("PERSISTENCE_FAILURE", "Execution persistence failed safely");
    }
    if (error instanceof EngineRuntimeUnavailableError || error instanceof EngineHotStateError) {
      return new MarketExecutionError("ENGINE_UNAVAILABLE", "Engine cannot execute this order");
    }
    return new MarketExecutionError("ENGINE_UNAVAILABLE", "Market execution failed safely");
  }
}

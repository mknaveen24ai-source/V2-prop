import { EngineHotStateError } from "../../runtime/domain/index.js";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import { TradableQuoteUnavailableError } from "../../market-data/application/index.js";
import {
  initialOrderStatus,
  isDay31OrderTransitionAllowed,
  orderSemanticallyMatches,
  OrderValidationError,
  validatePlaceOrderCommand,
  type CancelPendingOrderCommand,
  type OrderRecord,
  type PlaceOrderCommand,
} from "../domain/index.js";
import { OrderPersistenceFailure, type OrderServiceDependencies } from "./ports.js";

export type OrderCommandErrorCode =
  | "ENGINE_UNAVAILABLE"
  | "ACCOUNT_NOT_ACTIVE"
  | "ACCOUNT_LOCKED"
  | "SYMBOL_NOT_TRADABLE"
  | "FEED_UNAVAILABLE"
  | "INVALID_ORDER"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "ORDER_NOT_FOUND"
  | "ORDER_NOT_PENDING"
  | "PERSISTENCE_FAILURE";

export class OrderCommandError extends Error {
  override readonly name = "OrderCommandError";

  constructor(
    readonly code: OrderCommandErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export interface OrderCommandStatistics {
  readonly ordersCreated: number;
  readonly ordersRejected: number;
  readonly pendingOrdersCreated: number;
  readonly ordersCancelled: number;
  readonly duplicateCommands: number;
}

export class OrderService {
  #ordersCreated = 0;
  #ordersRejected = 0;
  #pendingOrdersCreated = 0;
  #ordersCancelled = 0;
  #duplicateCommands = 0;

  constructor(private readonly dependencies: OrderServiceDependencies) {}

  statistics(): OrderCommandStatistics {
    return Object.freeze({
      ordersCreated: this.#ordersCreated,
      ordersRejected: this.#ordersRejected,
      pendingOrdersCreated: this.#pendingOrdersCreated,
      ordersCancelled: this.#ordersCancelled,
      duplicateCommands: this.#duplicateCommands,
    });
  }

  async place(command: PlaceOrderCommand): Promise<OrderRecord> {
    try {
      const validated = validatePlaceOrderCommand(command);
      return await this.dependencies.runtime.executeReplaySafeAccountCommand(
        validated.accountId,
        async (account, assertReadyForNewCommand) => {
          const existing = await this.dependencies.persistence.findByCommand(
            validated.accountId,
            validated.clientCommandId,
          );
          if (existing !== undefined) {
            this.#duplicateCommands += 1;
            if (!orderSemanticallyMatches(existing, validated)) {
              throw new OrderCommandError(
                "IDEMPOTENCY_KEY_CONFLICT",
                "This clientCommandId was already used for a different order command",
              );
            }
            this.#reconcileOperationalOrder(existing);
            return existing;
          }

          assertReadyForNewCommand();
          this.#requireActiveAccount(account.status);
          const symbol = this.dependencies.symbolRegistry.getByCanonical(validated.symbol);
          if (symbol === undefined || !symbol.enabled) {
            throw new OrderCommandError(
              "SYMBOL_NOT_TRADABLE",
              "The requested symbol is not a canonical enabled launch symbol",
            );
          }
          this.dependencies.marketData.requireTradableQuote(validated.symbol);

          const persisted = await this.dependencies.persistence.createOrReplay({
            id: this.dependencies.createId(),
            command: validated,
            status: initialOrderStatus(validated.orderType),
            createdAt: this.dependencies.clock.now(),
          });
          if (persisted.outcome === "REPLAY") this.#duplicateCommands += 1;
          if (!orderSemanticallyMatches(persisted.order, validated)) {
            throw new OrderCommandError(
              "IDEMPOTENCY_KEY_CONFLICT",
              "This clientCommandId was already used for a different order command",
            );
          }

          this.#reconcileOperationalOrder(persisted.order);

          if (persisted.outcome === "CREATED") {
            this.#ordersCreated += 1;
            if (persisted.order.status === "PENDING") this.#pendingOrdersCreated += 1;
          }
          return persisted.order;
        },
      );
    } catch (error: unknown) {
      this.#ordersRejected += 1;
      throw this.#normalizeFailure(error);
    }
  }

  async cancel(command: CancelPendingOrderCommand): Promise<OrderRecord> {
    try {
      if (command.accountId.trim().length === 0 || command.orderId.trim().length === 0) {
        throw new OrderCommandError("INVALID_ORDER", "accountId and orderId are required");
      }
      return await this.dependencies.runtime.executeAccountCommand(
        command.accountId,
        async (account) => {
          this.#requireActiveAccount(account.status);
          const persisted = await this.dependencies.persistence.cancelPending(
            command.accountId,
            command.orderId,
            this.dependencies.clock.now(),
          );
          if (persisted.outcome === "NOT_FOUND" || persisted.outcome === "ACCOUNT_MISMATCH") {
            throw new OrderCommandError("ORDER_NOT_FOUND", "Pending order was not found");
          }
          if (persisted.outcome === "NOT_PENDING") {
            throw new OrderCommandError("ORDER_NOT_PENDING", "Order is not cancellable");
          }
          if (!isDay31OrderTransitionAllowed("PENDING", persisted.order.status)) {
            throw new OrderCommandError(
              "ENGINE_UNAVAILABLE",
              "Persistence returned an invalid Day 31 cancellation transition",
            );
          }

          this.#requireHotState().removePendingOrder(command.orderId, command.accountId);
          this.dependencies.runtime.synchronizeMarketDataRequirements();
          if (persisted.outcome === "CANCELLED") this.#ordersCancelled += 1;
          return persisted.order;
        },
      );
    } catch (error: unknown) {
      this.#ordersRejected += 1;
      throw this.#normalizeFailure(error);
    }
  }

  #requireActiveAccount(status: string): void {
    if (status === "ACTIVE") return;
    if (status === "LOCKED" || status === "BREACH_PROCESSING") {
      throw new OrderCommandError("ACCOUNT_LOCKED", "Trading account is execution-locked");
    }
    throw new OrderCommandError("ACCOUNT_NOT_ACTIVE", "Trading account is not active");
  }

  #requireHotState() {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) {
      throw new OrderCommandError("ENGINE_UNAVAILABLE", "Engine hot state is unavailable");
    }
    return hotState;
  }

  #reconcilePendingOrder(order: OrderRecord): void {
    if (order.status !== "PENDING") return;
    if (
      (order.orderType !== "LIMIT" && order.orderType !== "STOP") ||
      order.requestedPrice === null
    ) {
      throw new OrderCommandError(
        "ENGINE_UNAVAILABLE",
        "Persisted pending order state is inconsistent",
      );
    }
    this.#requireHotState().addPendingOrder(
      Object.freeze({
        id: order.id,
        tradingAccountId: order.accountId,
        orderType: order.orderType,
        side: order.side,
        symbol: order.symbol,
        requestedVolume: order.requestedVolume,
        requestedPrice: order.requestedPrice,
        stopLoss: order.stopLoss,
        takeProfit: order.takeProfit,
        version: order.version,
      }),
    );
    this.dependencies.runtime.synchronizeMarketDataRequirements();
  }

  #reconcileOperationalOrder(order: OrderRecord): void {
    if (order.status === "PENDING") {
      this.#reconcilePendingOrder(order);
      return;
    }
    if (order.status !== "ACCEPTED") return;
    if (order.orderType !== "MARKET" || order.requestedPrice !== null) {
      throw new OrderCommandError(
        "ENGINE_UNAVAILABLE",
        "Persisted accepted order state is inconsistent",
      );
    }
    this.#requireHotState().addAcceptedOrder(
      Object.freeze({
        id: order.id,
        tradingAccountId: order.accountId,
        orderType: order.orderType,
        side: order.side,
        symbol: order.symbol,
        requestedVolume: order.requestedVolume,
        requestedPrice: order.requestedPrice,
        stopLoss: order.stopLoss,
        takeProfit: order.takeProfit,
        version: order.version,
      }),
    );
    this.dependencies.runtime.synchronizeMarketDataRequirements();
  }

  #normalizeFailure(error: unknown): OrderCommandError {
    if (error instanceof OrderCommandError) return error;
    if (error instanceof OrderValidationError) {
      return new OrderCommandError("INVALID_ORDER", error.message);
    }
    if (error instanceof TradableQuoteUnavailableError) {
      return new OrderCommandError(
        error.reason === "UNKNOWN_OR_DISABLED_SYMBOL" ? "SYMBOL_NOT_TRADABLE" : "FEED_UNAVAILABLE",
        "A fresh current-feed quote is unavailable for the requested symbol",
      );
    }
    if (error instanceof EngineRuntimeUnavailableError || error instanceof EngineHotStateError) {
      return new OrderCommandError("ENGINE_UNAVAILABLE", "Engine cannot accept this order command");
    }
    if (error instanceof OrderPersistenceFailure) {
      return new OrderCommandError("PERSISTENCE_FAILURE", "Order persistence failed safely");
    }
    return new OrderCommandError("ENGINE_UNAVAILABLE", "Order command failed safely");
  }
}

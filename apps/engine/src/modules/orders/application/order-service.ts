import { TradingEntitlementError } from "@propfirm/database";
import { EngineHotStateError } from "../../runtime/domain/index.js";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import { TradableQuoteUnavailableError } from "../../market-data/application/index.js";
import { decimalFromString } from "@propfirm/shared/decimal";
import {
  assertCompetitionRuleSnapshot,
  type CompetitionRuleSnapshot,
} from "@propfirm/shared/competitions";
import {
  initialOrderStatus,
  isDay31OrderTransitionAllowed,
  orderSemanticallyMatches,
  OrderValidationError,
  validatePlaceOrderCommand,
  type CancelPendingOrderCommand,
  type OrderRecord,
  type PlaceOrderCommand,
  type ValidatedPlaceOrderCommand,
} from "../domain/index.js";
import { OrderPersistenceFailure, type OrderServiceDependencies } from "./ports.js";
import {
  AccountTradingAuthorityError,
  GlobalOrderHaltError,
} from "../infrastructure/postgres-order-persistence.js";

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
  | "NEWS_RESTRICTED"
  | "NEWS_CALENDAR_UNAVAILABLE"
  | "NEWS_LIQUIDATION_PENDING"
  | "PERSISTENCE_FAILURE"
  | "GLOBAL_ORDER_HALT"
  | "BILLING_NOT_ENTITLED"
  | "MARKET_CLOSED"
  | "MARKET_SUSPENDED"
  | "MARKET_SCHEDULE_UNAVAILABLE"
  | "MARKET_SCHEDULE_STALE"
  | "FRIDAY_CUTOFF"
  | "TRADING_WEEKEND_CLOSED";

export class OrderCommandError extends Error {
  override readonly name = "OrderCommandError";

  constructor(
    readonly code: OrderCommandErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** PF-07: a busy accepted-tick queue is retried at most this many times within the wait. */
const MAXIMUM_ADMISSION_ATTEMPTS = 8;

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
      const deadline =
        this.dependencies.clock.now().getTime() +
        (this.dependencies.admissionWaitMilliseconds ?? 0);
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await this.#placeOnce(validated);
        } catch (error: unknown) {
          if (!(await this.#waitedForAcceptedTick(error, deadline, attempt))) throw error;
        }
      }
    } catch (error: unknown) {
      this.#ordersRejected += 1;
      throw this.#normalizeFailure(error);
    }
  }

  /** PF-07: a tick in flight blocks admission only until it drains. The wait runs after the
   * account lane was released (nothing durable is written before admission), so the tick's own
   * account work is never queued behind it; the whole command then re-checks every gate.
   * Anything else, the deadline, or a lost feed refuses as before. */
  async #waitedForAcceptedTick(
    error: unknown,
    deadline: number,
    attempt: number,
  ): Promise<boolean> {
    if (
      !(error instanceof EngineRuntimeUnavailableError) ||
      error.reason !== "ACCEPTED_TICK_IN_FLIGHT" ||
      attempt >= MAXIMUM_ADMISSION_ATTEMPTS ||
      this.dependencies.runtime.awaitAcceptedTickDrain === undefined
    )
      return false;
    const remaining = deadline - this.dependencies.clock.now().getTime();
    if (remaining <= 0) return false;
    return this.dependencies.runtime.awaitAcceptedTickDrain(remaining);
  }

  #placeOnce(validated: ValidatedPlaceOrderCommand): Promise<OrderRecord> {
    return this.dependencies.runtime.executeReplaySafeAccountCommand(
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
        if (account.purpose === "COMPETITION") {
          let rules: CompetitionRuleSnapshot;
          try {
            rules = assertCompetitionRuleSnapshot(account.ruleSnapshot as CompetitionRuleSnapshot);
          } catch {
            throw new OrderCommandError(
              "ENGINE_UNAVAILABLE",
              "Competition execution rules are unavailable",
            );
          }
          if (!rules.allowedSymbols.includes(validated.symbol)) {
            throw new OrderCommandError(
              "SYMBOL_NOT_TRADABLE",
              "Symbol is not enabled for this competition",
            );
          }
          if (
            decimalFromString(validated.requestedVolume).greaterThan(
              decimalFromString(rules.maxLotSize),
            )
          ) {
            throw new OrderCommandError(
              "INVALID_ORDER",
              "Order volume exceeds the competition limit",
            );
          }
        }
        const symbol = this.dependencies.symbolRegistry.getByCanonical(validated.symbol);
        if (symbol === undefined || !symbol.enabled) {
          throw new OrderCommandError(
            "SYMBOL_NOT_TRADABLE",
            "The requested symbol is not a canonical enabled launch symbol",
          );
        }
        this.dependencies.marketData.requireTradableQuote(validated.symbol);
        // A MARKET order fills next: its conversion dependencies must be as authoritative as
        // its quote. Pending orders are rechecked at activation and fill.
        if (validated.orderType === "MARKET")
          this.dependencies.runtime.assertAccountReadyForNewExposure?.(
            validated.accountId,
            validated.symbol,
          );
        try {
          if (account.purpose !== "CHALLENGE")
            await this.dependencies.newsWindow?.enforce({
              accountId: validated.accountId,
              symbol: validated.symbol,
              actionType: validated.orderType === "MARKET" ? "OPEN_TRADE" : "PLACE_PENDING",
              logicalActionId: validated.clientCommandId,
              occurredAt: this.dependencies.clock.now(),
            });
        } catch (error: unknown) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "NEWS_RESTRICTED" &&
            "disposition" in error &&
            error.disposition === "BREACH"
          ) {
            this.dependencies.runtime.hotState?.updateAccountStatus?.(
              validated.accountId,
              "BREACH_PROCESSING",
            );
          }
          throw error;
        }

        const persisted = await this.dependencies.persistence.createOrReplay({
          validateQuote: () => {
            this.dependencies.marketData.requireTradableQuote(validated.symbol);
          },
          id: this.dependencies.createId(),
          command: validated,
          expectedAccountVersion: account.version,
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
    if (error instanceof TradingEntitlementError)
      return new OrderCommandError(error.code as OrderCommandErrorCode, error.message);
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
    if (error instanceof GlobalOrderHaltError) {
      return new OrderCommandError("GLOBAL_ORDER_HALT", "New orders are globally halted");
    }
    if (error instanceof AccountTradingAuthorityError) {
      return error.reason === "NOT_ACTIVE"
        ? new OrderCommandError("ACCOUNT_LOCKED", "Trading account is execution-locked")
        : new OrderCommandError(
            "ENGINE_UNAVAILABLE",
            "Engine account state requires authoritative reconciliation",
          );
    }
    if (error instanceof Error && "code" in error && error.code === "NEWS_RESTRICTED") {
      if ("disposition" in error && error.disposition === "BREACH") {
        const accountId =
          "accountId" in error && typeof error.accountId === "string" ? error.accountId : undefined;
        if (accountId !== undefined) {
          this.dependencies.runtime.hotState?.updateAccountStatus?.(accountId, "BREACH_PROCESSING");
        }
      }
      return new OrderCommandError("NEWS_RESTRICTED", error.message);
    }
    return new OrderCommandError("ENGINE_UNAVAILABLE", "Order command failed safely");
  }
}

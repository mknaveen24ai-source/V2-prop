import { TradingEntitlementError } from "@propfirm/database";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import type { HydratedPendingOrder } from "../../runtime/domain/index.js";
import { hasPendingOrderCrossedTrigger, type PendingTriggerQuote } from "../domain/index.js";
import type { PendingTriggerServiceDependencies } from "./ports.js";

export interface PendingTriggerTickResult {
  readonly candidates: number;
  readonly dispatched: number;
  readonly triggered: number;
}

type TriggerAttemptOutcome = "TRIGGERED" | "NO_LONGER_PENDING" | "NOT_READY";

export class PendingTriggerService {
  readonly #previousQuotesBySymbol = new Map<string, Map<string, PendingTriggerQuote>>();
  readonly #inFlightOrderIds = new Set<string>();

  constructor(private readonly dependencies: PendingTriggerServiceDependencies) {}

  async onAcceptedTick(
    quote: Pick<AcceptedQuote, "symbol" | "bid" | "ask"> &
      Partial<Pick<AcceptedQuote, "providerTimestamp" | "marketState">>,
    capability: unknown,
  ): Promise<PendingTriggerTickResult> {
    if (quote.marketState !== undefined && quote.marketState !== "OPEN")
      return this.#result(0, 0, 0);
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) return this.#result(0, 0, 0);

    const candidates = hotState.pendingOrdersForSymbol(quote.symbol);
    const previousQuotes =
      this.#previousQuotesBySymbol.get(quote.symbol) ?? new Map<string, PendingTriggerQuote>();
    this.#previousQuotesBySymbol.set(quote.symbol, previousQuotes);
    const candidateIds = new Set(candidates.map((order) => order.id));
    for (const orderId of previousQuotes.keys()) {
      if (!candidateIds.has(orderId)) previousQuotes.delete(orderId);
    }

    const currentQuote = Object.freeze({ bid: quote.bid, ask: quote.ask });
    const attempts: Promise<TriggerAttemptOutcome>[] = [];
    for (const order of candidates) {
      const previousQuote = previousQuotes.get(order.id);
      const crossed = hasPendingOrderCrossedTrigger({
        orderType: order.orderType,
        side: order.side,
        requestedPrice: order.requestedPrice,
        currentQuote,
        ...(previousQuote === undefined ? {} : { previousQuote }),
      });
      if (!crossed) {
        previousQuotes.set(order.id, currentQuote);
        continue;
      }
      if (this.#inFlightOrderIds.has(order.id)) continue;
      this.#inFlightOrderIds.add(order.id);
      attempts.push(
        this.#trigger(
          order,
          capability,
          quote.providerTimestamp === null || quote.providerTimestamp === undefined
            ? this.dependencies.clock.now()
            : new Date(quote.providerTimestamp),
        )
          .then((outcome) => {
            if (outcome !== "NOT_READY") previousQuotes.delete(order.id);
            return outcome;
          })
          .finally(() => this.#inFlightOrderIds.delete(order.id)),
      );
    }
    if (candidates.length === 0) this.#previousQuotesBySymbol.delete(quote.symbol);

    const settled = await Promise.allSettled(attempts);
    const failure = settled.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure !== undefined) throw failure.reason;
    const triggered = settled.filter(
      (result) => result.status === "fulfilled" && result.value === "TRIGGERED",
    ).length;
    const dispatched = settled.filter(
      (result) => result.status === "fulfilled" && result.value !== "NOT_READY",
    ).length;
    return this.#result(candidates.length, dispatched, triggered);
  }

  async #trigger(
    order: HydratedPendingOrder,
    capability: unknown,
    occurredAt: Date,
  ): Promise<TriggerAttemptOutcome> {
    try {
      return await this.dependencies.runtime.executeAcceptedTickAccountCommand(
        capability,
        order.tradingAccountId,
        async (account) => {
          const hotState = this.dependencies.runtime.hotState;
          const current = hotState?.getPendingOrder(order.id);
          if (hotState === null || current === undefined) return "NO_LONGER_PENDING";
          if (account.status !== "ACTIVE") return "NOT_READY";
          if (!Number.isFinite(occurredAt.getTime())) return "NOT_READY";
          // Activation leads to exposure; it waits for this account's complete risk evidence.
          this.dependencies.runtime.assertAccountReadyForNewExposure?.(
            current.tradingAccountId,
            current.symbol,
          );
          try {
            if (account.purpose !== "CHALLENGE")
              await this.dependencies.newsWindow?.enforce({
                accountId: current.tradingAccountId,
                symbol: current.symbol,
                actionType: "PENDING_EXECUTION",
                logicalActionId: current.id,
                occurredAt,
              });
          } catch (error: unknown) {
            if (error instanceof Error && "code" in error && error.code === "NEWS_RESTRICTED") {
              if ("disposition" in error && error.disposition === "BREACH") {
                hotState.updateAccountStatus?.(current.tradingAccountId, "BREACH_PROCESSING");
              }
              return "NOT_READY";
            }
            throw error;
          }
          const persisted = await this.dependencies.persistence.triggerPending({
            accountId: current.tradingAccountId,
            orderId: current.id,
            expectedVersion: current.version,
            expectedAccountVersion: account.version,
            triggeredAt: occurredAt,
            ...(this.dependencies.marketData
              ? {
                  validateQuote: () => {
                    this.dependencies.marketData!.requireTradableQuote(current.symbol);
                  },
                }
              : {}),
          });
          if (persisted.outcome === "NOT_FOUND" || persisted.outcome === "ACCOUNT_MISMATCH") {
            throw new Error("Durable pending order identity does not match Engine hot state");
          }
          if (persisted.outcome === "VERSION_MISMATCH") {
            throw new Error("Durable pending order version does not match Engine hot state");
          }
          if (
            persisted.outcome === "ACCOUNT_INACTIVE" ||
            persisted.outcome === "ACCOUNT_STATE_STALE"
          ) {
            return "NOT_READY";
          }
          if (persisted.outcome === "TRIGGERED" || persisted.outcome === "ALREADY_TRIGGERED") {
            hotState.addTriggeredOrder({ ...current, version: persisted.order.version });
          }
          hotState.removePendingOrder(current.id, current.tradingAccountId);
          this.dependencies.runtime.synchronizeMarketDataRequirements();
          return persisted.outcome === "TRIGGERED" ? "TRIGGERED" : "NO_LONGER_PENDING";
        },
      );
    } catch (error: unknown) {
      if (
        error instanceof TradingEntitlementError ||
        error instanceof EngineRuntimeUnavailableError
      )
        return "NOT_READY";
      throw error;
    }
  }

  #result(candidates: number, dispatched: number, triggered: number): PendingTriggerTickResult {
    return Object.freeze({ candidates, dispatched, triggered });
  }
}

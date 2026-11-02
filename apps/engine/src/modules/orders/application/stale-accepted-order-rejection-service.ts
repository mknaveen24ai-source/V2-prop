import type { Clock } from "@propfirm/shared/time";
import type { HydratedAcceptedOrder } from "../../runtime/domain/index.js";
import {
  STALE_ACCEPTED_ORDER_REJECTION_CODE,
  acceptedOrderStaleBefore,
  isStaleAcceptedMarketOrder,
} from "./stale-accepted-order-policy.js";

/** What recovery must do with one ACCEPTED market order after the D-69 age check. */
export type StaleOrderDisposition =
  /** Not stale: execute it as before. */
  | "FRESH"
  /** Stale and durably REJECTED (now or earlier): do not execute. */
  | "REJECTED"
  /** Already terminal elsewhere (cancelled, rejected, gone): drop it, do not execute. */
  | "GONE"
  /** Durably no longer ACCEPTED but possibly FILLED: run the idempotent execution to reconcile. */
  | "RECONCILE"
  /** Could not reject now (account not active, fence, persistence failure): never fill a stale
   * order; leave it retryable. */
  | "DEFERRED";

export interface StaleAcceptedOrderRejector {
  rejectIfStale(order: HydratedAcceptedOrder, capability?: unknown): Promise<StaleOrderDisposition>;
}

export interface RejectStaleAcceptedOrderInput {
  readonly orderId: string;
  readonly accountId: string;
  readonly rejectedAt: Date;
  /** The row is rejected only if `created_at < staleBefore`: the database re-checks the age. */
  readonly staleBefore: Date;
  readonly rejectionCode: string;
}

export type RejectStaleAcceptedOrderResult = Readonly<
  | { outcome: "REJECTED" }
  | { outcome: "NOT_STALE" }
  | { outcome: "NOT_ACCEPTED"; status: string | null }
  | { outcome: "ACCOUNT_NOT_ACTIVE" }
>;

export interface StaleAcceptedOrderPersistencePort {
  /** Idempotent: a second call for the same order reports `NOT_ACCEPTED` with status REJECTED. */
  rejectStaleAcceptedMarketOrder(
    input: RejectStaleAcceptedOrderInput,
  ): Promise<RejectStaleAcceptedOrderResult>;
}

export interface StaleAcceptedOrderRuntimePort {
  readonly hotState: {
    getAcceptedOrder(orderId: string): HydratedAcceptedOrder | undefined;
    removeAcceptedOrder(orderId: string, accountId?: string): HydratedAcceptedOrder | undefined;
  } | null;
  executeAccountCommand<Result>(
    accountId: string,
    operation: (account: unknown) => Promise<Result>,
  ): Promise<Result>;
  executeAcceptedTickAccountCommand<Result>(
    capability: unknown,
    accountId: string,
    operation: (account: unknown) => Promise<Result>,
  ): Promise<Result>;
  synchronizeMarketDataRequirements(): void;
}

export interface StaleAcceptedOrderRejectionDependencies {
  readonly runtime: StaleAcceptedOrderRuntimePort;
  readonly persistence: StaleAcceptedOrderPersistencePort;
  readonly clock: Clock;
  /** Operational log hook (one structured line per rejected order). */
  readonly onRejected?: (
    event: Readonly<{ orderId: string; accountId: string; ageMilliseconds: number }>,
  ) => void;
}

const DROPPABLE_TERMINAL_STATUSES: ReadonlySet<string> = new Set([
  "REJECTED",
  "CANCELLED",
  "EXPIRED",
]);

/**
 * D-69 at Engine recovery. The rejection is one durable, idempotent UPDATE guarded by
 * `status = 'ACCEPTED' AND created_at < staleBefore`, run as a serialized account command so it
 * cannot interleave with a fill of the same account. Any doubt defers: a stale order is never
 * executed, and a deferred one is retried on the next recovery pass or accepted tick.
 */
export class StaleAcceptedOrderRejectionService implements StaleAcceptedOrderRejector {
  #rejected = 0;
  #deferred = 0;

  constructor(private readonly dependencies: StaleAcceptedOrderRejectionDependencies) {}

  statistics(): Readonly<{ rejected: number; deferred: number }> {
    return Object.freeze({ rejected: this.#rejected, deferred: this.#deferred });
  }

  async rejectIfStale(
    order: HydratedAcceptedOrder,
    capability?: unknown,
  ): Promise<StaleOrderDisposition> {
    const startedAt = this.dependencies.clock.now();
    if (!isStaleAcceptedMarketOrder(order, startedAt)) return "FRESH";
    try {
      const operation = () => this.#reject(order);
      return capability === undefined
        ? await this.dependencies.runtime.executeAccountCommand(order.tradingAccountId, operation)
        : await this.dependencies.runtime.executeAcceptedTickAccountCommand(
            capability,
            order.tradingAccountId,
            operation,
          );
    } catch {
      this.#deferred += 1;
      return "DEFERRED";
    }
  }

  async #reject(order: HydratedAcceptedOrder): Promise<StaleOrderDisposition> {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null || hotState.getAcceptedOrder(order.id) === undefined) return "GONE";
    const rejectedAt = this.dependencies.clock.now();
    // Re-check inside the serialized slot: the clock moved while this command queued.
    if (!isStaleAcceptedMarketOrder(order, rejectedAt)) return "FRESH";
    const result = await this.dependencies.persistence.rejectStaleAcceptedMarketOrder({
      orderId: order.id,
      accountId: order.tradingAccountId,
      rejectedAt,
      staleBefore: acceptedOrderStaleBefore(rejectedAt),
      rejectionCode: STALE_ACCEPTED_ORDER_REJECTION_CODE,
    });
    switch (result.outcome) {
      case "REJECTED":
        this.#rejected += 1;
        this.#drop(order);
        this.dependencies.onRejected?.(
          Object.freeze({
            orderId: order.id,
            accountId: order.tradingAccountId,
            ageMilliseconds: rejectedAt.getTime() - (order.acceptedAt?.getTime() ?? 0),
          }),
        );
        return "REJECTED";
      case "NOT_STALE":
        return "FRESH";
      case "ACCOUNT_NOT_ACTIVE":
        this.#deferred += 1;
        return "DEFERRED";
      case "NOT_ACCEPTED":
        if (result.status === "FILLED") return "RECONCILE";
        if (result.status === null || DROPPABLE_TERMINAL_STATUSES.has(result.status)) {
          this.#drop(order);
          return result.status === "REJECTED" ? "REJECTED" : "GONE";
        }
        this.#deferred += 1;
        return "DEFERRED";
    }
  }

  #drop(order: HydratedAcceptedOrder): void {
    this.dependencies.runtime.hotState?.removeAcceptedOrder(order.id, order.tradingAccountId);
    this.dependencies.runtime.synchronizeMarketDataRequirements();
  }
}

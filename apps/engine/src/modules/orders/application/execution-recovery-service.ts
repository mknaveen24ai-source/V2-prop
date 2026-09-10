import type { ExecutionRecoveryServiceDependencies } from "./ports.js";
import type { HydratedExecutableOrder } from "../../runtime/domain/index.js";

export interface ExecutionRecoveryResult {
  readonly attempted: number;
  readonly completed: number;
  readonly retryable: number;
}

export class ExecutionRecoveryService {
  #unsubscribe: (() => void) | undefined;
  #inFlight: Promise<ExecutionRecoveryResult> | undefined;
  readonly #concurrency: number;
  readonly #activeOrders = new Set<string>();

  constructor(private readonly dependencies: ExecutionRecoveryServiceDependencies) {
    // Production pool has eight connections; ownership holds one for its lifetime.
    this.#concurrency = dependencies.concurrency ?? 7;
    if (
      !Number.isSafeInteger(this.#concurrency) ||
      this.#concurrency < 1 ||
      this.#concurrency > 8
    ) {
      throw new Error("Execution recovery concurrency must be an integer between 1 and 8");
    }
  }

  start(): void {
    if (this.#unsubscribe !== undefined) return;
    this.#unsubscribe = this.dependencies.runtime.onReady(() =>
      this.recover().then(() => undefined),
    );
    if (this.dependencies.runtime.status().ready) void this.recover();
  }

  stop(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
  }

  recover(): Promise<ExecutionRecoveryResult> {
    if (this.#inFlight !== undefined) return this.#inFlight;
    const operation = this.#recoverReadyBacklog();
    this.#inFlight = operation;
    const clear = () => {
      if (this.#inFlight === operation) this.#inFlight = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }

  recoverAcceptedTick(symbol: string, capability: unknown): Promise<ExecutionRecoveryResult> {
    const hotState = this.dependencies.runtime.hotState;
    return this.#drain(
      hotState === null
        ? []
        : [
            ...hotState.acceptedOrdersForSymbol(symbol),
            ...hotState.triggeredOrdersForSymbol(symbol),
          ],
      capability,
    );
  }

  async #recoverReadyBacklog(): Promise<ExecutionRecoveryResult> {
    if (!this.dependencies.runtime.status().ready) {
      return Object.freeze({ attempted: 0, completed: 0, retryable: 0 });
    }
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) {
      return Object.freeze({ attempted: 0, completed: 0, retryable: 0 });
    }
    const backlog = [
      ...hotState.outstandingAcceptedOrders(),
      ...hotState.outstandingTriggeredOrders(),
    ];
    return this.#drain(backlog);
  }

  async #drain(
    backlog: readonly HydratedExecutableOrder[],
    capability?: unknown,
  ): Promise<ExecutionRecoveryResult> {
    let completed = 0;
    let retryable = 0;
    let next = 0;
    const worker = async () => {
      while (next < backlog.length) {
        const order = backlog[next++];
        if (order === undefined) return;
        if (this.#activeOrders.size >= this.#concurrency || this.#activeOrders.has(order.id)) {
          retryable += 1;
          continue;
        }
        if (capability === undefined && !this.dependencies.runtime.status().ready) {
          retryable += 1;
          continue;
        }
        this.#activeOrders.add(order.id);
        try {
          await this.dependencies.executionService.execute(
            {
              accountId: order.tradingAccountId,
              orderId: order.id,
            },
            capability,
          );
          completed += 1;
        } catch {
          // Failures leave the durable execution backlog retryable.
          retryable += 1;
        } finally {
          this.#activeOrders.delete(order.id);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.#concurrency, backlog.length) }, worker));
    return Object.freeze({ attempted: backlog.length, completed, retryable });
  }
}

import type { ExecutionRecoveryServiceDependencies } from "./ports.js";

export interface ExecutionRecoveryResult {
  readonly attempted: number;
  readonly completed: number;
  readonly retryable: number;
}

export class ExecutionRecoveryService {
  #unsubscribe: (() => void) | undefined;
  #inFlight: Promise<ExecutionRecoveryResult> | undefined;

  constructor(private readonly dependencies: ExecutionRecoveryServiceDependencies) {}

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

  async #recoverReadyBacklog(): Promise<ExecutionRecoveryResult> {
    if (!this.dependencies.runtime.status().ready) {
      return Object.freeze({ attempted: 0, completed: 0, retryable: 0 });
    }
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) {
      return Object.freeze({ attempted: 0, completed: 0, retryable: 0 });
    }
    const backlog = [...hotState.outstandingAcceptedOrders()];
    let completed = 0;
    let retryable = 0;
    await Promise.all(
      backlog.map(async (order) => {
        if (!this.dependencies.runtime.status().ready) {
          retryable += 1;
          return;
        }
        try {
          await this.dependencies.executionService.execute({
            accountId: order.tradingAccountId,
            orderId: order.id,
          });
          completed += 1;
        } catch {
          // Quote, margin and persistence failures leave the durable ACCEPTED order retryable.
          retryable += 1;
        }
      }),
    );
    return Object.freeze({ attempted: backlog.length, completed, retryable });
  }
}

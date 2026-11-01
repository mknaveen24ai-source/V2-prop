import type { Clock } from "@propfirm/shared/time";
import type { PositionCloseService } from "../../orders/application/index.js";
import type { PostgresOrderPersistence } from "../../orders/infrastructure/postgres-order-persistence.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { BreachLiquidationSink } from "./breach-latency.js";
import type { ChallengeLiquidationSettlementProof } from "./ports.js";

export interface ChallengeBreachRecoveryResult {
  readonly attempted: number;
  readonly finalized: number;
  readonly retryable: number;
}

/**
 * Drains durable terminal-breach claims through cancellation, authoritative settlement and final
 * lifecycle failure. Every operation is replay-safe, so a crash at any boundary resumes from the
 * durable BREACH_PROCESSING state without duplicate executions or P&L.
 */
export class ChallengeBreachRecoveryService {
  #timer: ReturnType<typeof setInterval> | undefined;
  #recovering: Promise<ChallengeBreachRecoveryResult> | undefined;
  /** Breaches whose flat time was already reported, so a finalization retry does not report twice. */
  readonly #reportedFlat = new Set<string>();

  constructor(
    private readonly runtime: EngineRuntime,
    private readonly breaches: {
      findRecoverable(): Promise<
        readonly {
          readonly breach: {
            readonly riskBreachId: string;
            readonly tradingAccountId: string;
            /** Durable claim time; the start of the FI-03 breach-to-flat measurement. */
            readonly detectedAt?: Date;
          };
        }[]
      >;
      finalize(proof: ChallengeLiquidationSettlementProof): Promise<unknown>;
    },
    private readonly orders: Pick<PostgresOrderPersistence, "cancelOutstandingForTerminalBreach">,
    private readonly positions: Pick<PositionCloseService, "close">,
    private readonly clock: Clock,
    private readonly intervalMilliseconds = 2_000,
    /** FI-03: best-effort observation of the moment a breached account became flat. */
    private readonly onLiquidated?: BreachLiquidationSink,
  ) {
    if (!Number.isSafeInteger(intervalMilliseconds) || intervalMilliseconds < 250) {
      throw new RangeError("Challenge breach recovery interval must be at least 250 milliseconds");
    }
  }

  start(): void {
    if (this.#timer !== undefined) return;
    const run = () => void this.recover().catch(() => undefined);
    run();
    this.#timer = setInterval(run, this.intervalMilliseconds);
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  recover(): Promise<ChallengeBreachRecoveryResult> {
    if (this.#recovering !== undefined) return this.#recovering;
    const operation = this.#recover();
    this.#recovering = operation;
    const clear = () => {
      if (this.#recovering === operation) this.#recovering = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }

  async #recover(): Promise<ChallengeBreachRecoveryResult> {
    if (!this.runtime.status().ready && !this.runtime.terminalRecoveryAvailable) {
      return Object.freeze({ attempted: 0, finalized: 0, retryable: 0 });
    }
    const backlog = await this.breaches.findRecoverable();
    let finalized = 0;
    let retryable = 0;
    for (const item of backlog) {
      try {
        // Worker inactivity claims and crash recovery can change durable lifecycle
        // authority while this Engine still holds an ACTIVE snapshot.
        if (!(await this.runtime.synchronizeTerminalAccount(item.breach.tradingAccountId))) {
          throw new Error("Terminal account authority could not be synchronized");
        }
        const hotState = this.runtime.hotState;
        const account = hotState?.getAccount(item.breach.tradingAccountId);
        if (hotState === null || account === undefined) {
          throw new Error("Recoverable breached account is absent from Engine hot state");
        }
        const cancelled = await this.orders.cancelOutstandingForTerminalBreach(
          account.id,
          this.clock.now(),
        );
        for (const order of cancelled) {
          if (order.previousStatus === "PENDING") hotState.removePendingOrder(order.id, account.id);
          else if (order.previousStatus === "ACCEPTED") {
            hotState.removeAcceptedOrder(order.id, account.id);
          } else hotState.removeTriggeredOrder(order.id, account.id);
        }
        this.runtime.synchronizeMarketDataRequirements();

        for (const position of [...hotState.requireAccount(account.id).positions]) {
          await this.positions.close({
            accountId: account.id,
            positionId: position.id,
            clientCommandId: `breach-liquidation:${item.breach.riskBreachId}:${position.id}`,
            volume: position.openVolume,
            reason: "BREACH_LIQUIDATION",
            occurredAt: this.clock.now(),
          });
        }
        const settled = hotState.requireAccount(account.id);
        if (
          settled.positions.length !== 0 ||
          settled.pendingOrders.length !== 0 ||
          settled.acceptedOrders.length !== 0 ||
          (settled.triggeredOrders?.length ?? 0) !== 0
        ) {
          throw new Error("Terminal breach liquidation did not drain account exposure");
        }
        this.#reportFlat(item.breach);
        await this.breaches.finalize({
          kind: "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF",
          riskBreachId: item.breach.riskBreachId,
          tradingAccountId: account.id,
          liquidationOperationId: `breach-liquidation:${item.breach.riskBreachId}`,
          finalBalance: settled.balance,
          finalEquity: settled.equitySnapshot,
          finalizedAt: this.clock.now(),
        });
        hotState.removeAccount(account.id);
        this.runtime.synchronizeMarketDataRequirements();
        this.#reportedFlat.delete(item.breach.riskBreachId);
        finalized += 1;
      } catch {
        retryable += 1;
      }
    }
    return Object.freeze({ attempted: backlog.length, finalized, retryable });
  }

  /** FI-03: the account holds no position or order. Observability never affects recovery. */
  #reportFlat(breach: { readonly riskBreachId: string; readonly detectedAt?: Date }): void {
    if (this.onLiquidated === undefined || breach.detectedAt === undefined) return;
    if (this.#reportedFlat.has(breach.riskBreachId)) return;
    this.#reportedFlat.add(breach.riskBreachId);
    try {
      this.onLiquidated({
        riskBreachId: breach.riskBreachId,
        detectedAtMs: breach.detectedAt.getTime(),
        flatAtMs: this.clock.now().getTime(),
      });
    } catch {
      // A metrics fault must not stop the finalization that follows.
    }
  }
}

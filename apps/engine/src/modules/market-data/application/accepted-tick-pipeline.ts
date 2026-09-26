import type { LiveRiskAccountUpdate, LiveRiskTickResult } from "../../risk/application/index.js";
import type { AcceptedQuote } from "../domain/index.js";

export interface AcceptedTickPipelineDependencies {
  readonly pendingTriggers: Readonly<{
    onAcceptedTick(quote: AcceptedQuote, capability: unknown): Promise<unknown>;
  }>;
  readonly executionRecovery: Readonly<{
    recoverAcceptedTick(symbol: string, capability: unknown): Promise<unknown>;
  }>;
  readonly positionProtection?: Readonly<{
    onAcceptedTick(quote: AcceptedQuote, capability: unknown): Promise<unknown>;
  }>;
  readonly liveRisk: Readonly<{
    onAcceptedTick(quote: AcceptedQuote, capability: unknown): Promise<LiveRiskTickResult>;
  }>;
  readonly realtime: Readonly<{
    publishAccountRisk(update: LiveRiskAccountUpdate): void;
    publishAccountStatus(accountId: string): void;
    publishRiskBreach(update: LiveRiskAccountUpdate): void;
    publishQuote(quote: AcceptedQuote): void;
  }>;
}

/** Preserves financial authority order and isolates best-effort network publication. */
export class AcceptedTickPipeline {
  constructor(private readonly dependencies: AcceptedTickPipelineDependencies) {}

  async onAcceptedTick(quote: AcceptedQuote, capability: unknown): Promise<void> {
    await this.dependencies.pendingTriggers.onAcceptedTick(quote, capability);
    await this.dependencies.executionRecovery.recoverAcceptedTick(quote.symbol, capability);
    await this.dependencies.positionProtection?.onAcceptedTick(quote, capability);
    const risk = await this.dependencies.liveRisk.onAcceptedTick(quote, capability);
    for (const update of risk.updates) {
      this.#publish(() => this.dependencies.realtime.publishAccountRisk(update));
      if (update.breach !== undefined) {
        this.#publish(() => this.dependencies.realtime.publishAccountStatus(update.accountId));
        this.#publish(() => this.dependencies.realtime.publishRiskBreach(update));
      }
    }
    this.#publish(() => this.dependencies.realtime.publishQuote(quote));
  }

  #publish(operation: () => void): void {
    try {
      operation();
    } catch {
      // Client/network publication must never fail the authoritative tick path.
    }
  }
}

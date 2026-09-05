import type {
  MarketDataConnectionState,
  MarketDataProvider,
  MarketDataProviderStatus,
  MarketDataStateHandler,
  MarketDataTickHandler,
} from "../market-data-provider.js";
import type { NormalizedTick } from "../normalized-tick.js";

export class MockMarketDataProvider implements MarketDataProvider {
  readonly #desired = new Set<string>();
  readonly #active = new Set<string>();
  readonly #tickHandlers = new Set<MarketDataTickHandler>();
  readonly #stateHandlers = new Set<MarketDataStateHandler>();
  #connectionState: MarketDataConnectionState = "DISCONNECTED";
  #feedCounter = 0;
  #feedInstanceId: string | null = null;
  #statistics = {
    ticksReceived: 0,
    ticksNormalized: 0,
    ticksRejected: 0,
    unknownSymbols: 0,
    disconnects: 0,
    reconnects: 0,
  };

  connect(): Promise<void> {
    if (this.#connectionState === "CONNECTED") return Promise.resolve();
    this.#setState("CONNECTING");
    this.#feedCounter += 1;
    this.#feedInstanceId = `mock-${this.#feedCounter}`;
    this.#active.clear();
    for (const symbol of this.#desired) this.#active.add(symbol);
    this.#setState("CONNECTED");
    return Promise.resolve();
  }

  disconnect(): Promise<void> {
    if (this.#connectionState === "DISCONNECTED") return Promise.resolve();
    this.#active.clear();
    this.#statistics.disconnects += 1;
    this.#setState("DISCONNECTED");
    return Promise.resolve();
  }

  subscribe(canonicalSymbols: readonly string[]): Promise<void> {
    for (const symbol of canonicalSymbols) {
      this.#desired.add(symbol);
      if (this.#connectionState === "CONNECTED") this.#active.add(symbol);
    }
    this.#emitState();
    return Promise.resolve();
  }

  unsubscribe(canonicalSymbols: readonly string[]): Promise<void> {
    for (const symbol of canonicalSymbols) {
      this.#desired.delete(symbol);
      this.#active.delete(symbol);
    }
    this.#emitState();
    return Promise.resolve();
  }

  onTick(handler: MarketDataTickHandler): () => void {
    this.#tickHandlers.add(handler);
    return () => this.#tickHandlers.delete(handler);
  }

  onStateChange(handler: MarketDataStateHandler): () => void {
    this.#stateHandlers.add(handler);
    return () => this.#stateHandlers.delete(handler);
  }

  status(): MarketDataProviderStatus {
    return Object.freeze({
      providerId: "mock",
      connectionState: this.#connectionState,
      feedInstanceId: this.#feedInstanceId,
      desiredSubscriptions: Object.freeze([...this.#desired].sort()),
      activeSubscriptions: Object.freeze([...this.#active].sort()),
      statistics: Object.freeze({ ...this.#statistics }),
    });
  }

  async emitTick(tick: Omit<NormalizedTick, "providerId" | "feedInstanceId">): Promise<void> {
    if (
      this.#connectionState !== "CONNECTED" ||
      !this.#active.has(tick.symbol) ||
      this.#feedInstanceId === null
    ) {
      return;
    }
    this.#statistics.ticksReceived += 1;
    this.#statistics.ticksNormalized += 1;
    const normalized = Object.freeze({
      ...tick,
      providerId: "mock",
      feedInstanceId: this.#feedInstanceId,
    });
    await Promise.all([...this.#tickHandlers].map(async (handler) => handler(normalized)));
  }

  simulateRecovering(): void {
    if (this.#connectionState !== "CONNECTED") return;
    this.#active.clear();
    this.#setState("RECOVERING");
  }

  simulateReconnect(): void {
    if (this.#connectionState !== "RECOVERING") return;
    this.#feedCounter += 1;
    this.#feedInstanceId = `mock-${this.#feedCounter}`;
    for (const symbol of this.#desired) this.#active.add(symbol);
    this.#statistics.reconnects += 1;
    this.#setState("CONNECTED");
  }

  #setState(state: MarketDataConnectionState): void {
    this.#connectionState = state;
    this.#emitState();
  }

  #emitState(): void {
    const status = this.status();
    for (const handler of this.#stateHandlers) handler(status);
  }
}

import { randomUUID } from "node:crypto";
import type { Clock } from "@propfirm/shared/time";
import type {
  MarketDataConnectionState,
  MarketDataProvider,
  MarketDataProviderStatus,
  MarketDataStateHandler,
  MarketDataTickHandler,
} from "../market-data-provider.js";
import type { LaunchSymbolRegistry } from "../symbol-registry.js";
import { BiQuoteMappingError, mapBiQuoteTick } from "./biquote-mapper.js";
import { biquoteSubscriptionsSchema } from "./biquote-schemas.js";
import { createBiQuoteSymbolMap, type BiQuoteSymbolMap } from "./biquote-symbol-map.js";
import {
  createBiQuoteHubConnection,
  type BiQuoteHubConnection,
  type BiQuoteHubConnectionFactory,
} from "./signalr-connection.js";

export interface BiQuoteMarketDataProviderOptions {
  readonly hubUrl: string;
  readonly registry: LaunchSymbolRegistry;
  readonly clock: Clock;
  readonly connectionFactory?: BiQuoteHubConnectionFactory;
  readonly feedInstanceIdFactory?: () => string;
  readonly symbolMap?: BiQuoteSymbolMap;
}

export class BiQuoteMarketDataProvider implements MarketDataProvider {
  readonly #connection: BiQuoteHubConnection;
  readonly #desired = new Set<string>();
  readonly #active = new Set<string>();
  readonly #tickHandlers = new Set<MarketDataTickHandler>();
  readonly #stateHandlers = new Set<MarketDataStateHandler>();
  readonly #feedInstanceIdFactory: () => string;
  readonly #symbolMap: BiQuoteSymbolMap;
  #connectionState: MarketDataConnectionState = "DISCONNECTED";
  #feedInstanceId: string | null = null;
  #transportStarted = false;
  #disconnectRequested = false;
  #lifecycleGeneration = 0;
  #connectPromise: Promise<void> | undefined;
  #restorePromise: Promise<void> | undefined;
  #restoreGeneration = 0;
  #disconnectPromise: Promise<void> | undefined;
  #statistics = {
    ticksReceived: 0,
    ticksNormalized: 0,
    ticksRejected: 0,
    unknownSymbols: 0,
    disconnects: 0,
    reconnects: 0,
  };

  constructor(private readonly options: BiQuoteMarketDataProviderOptions) {
    this.#connection = (options.connectionFactory ?? createBiQuoteHubConnection)(options.hubUrl);
    this.#feedInstanceIdFactory = options.feedInstanceIdFactory ?? randomUUID;
    this.#symbolMap = options.symbolMap ?? createBiQuoteSymbolMap(options.registry);
    this.#connection.on("ReceiveTick", (payload) => this.#handleTick(payload));
    this.#connection.onreconnecting(() => {
      if (this.#disconnectRequested) return;
      this.#lifecycleGeneration++;
      this.#active.clear();
      this.#setState("RECOVERING");
    });
    this.#connection.onreconnected(() => {
      if (this.#disconnectRequested) return;
      this.#statistics.reconnects += 1;
      this.#feedInstanceId = this.#feedInstanceIdFactory();
      void this.#restoreSubscriptions(this.#lifecycleGeneration).catch(() => undefined);
    });
    this.#connection.onclose(() => {
      this.#lifecycleGeneration++;
      this.#transportStarted = false;
      this.#active.clear();
      if (!this.#disconnectRequested) this.#statistics.disconnects += 1;
      this.#setState("DISCONNECTED");
    });
  }

  connect(): Promise<void> {
    if (this.#connectionState === "CONNECTED") return Promise.resolve();
    if (this.#disconnectPromise !== undefined) {
      return this.#disconnectPromise.then(() => this.connect());
    }
    if (this.#connectPromise !== undefined) return this.#connectPromise;
    this.#disconnectRequested = false;
    const generation = this.#transportStarted
      ? this.#lifecycleGeneration
      : ++this.#lifecycleGeneration;
    const pending = this.#connect(generation);
    this.#connectPromise = pending;
    void pending.then(
      () => {
        if (this.#connectPromise === pending) this.#connectPromise = undefined;
      },
      () => {
        if (this.#connectPromise === pending) this.#connectPromise = undefined;
      },
    );
    return pending;
  }

  disconnect(): Promise<void> {
    if (this.#disconnectPromise !== undefined) return this.#disconnectPromise;
    this.#disconnectRequested = true;
    this.#lifecycleGeneration += 1;
    const pendingConnect = this.#connectPromise;
    const pending = this.#disconnect(pendingConnect);
    this.#disconnectPromise = pending;
    void pending.then(
      () => {
        if (this.#disconnectPromise === pending) this.#disconnectPromise = undefined;
      },
      () => {
        if (this.#disconnectPromise === pending) this.#disconnectPromise = undefined;
      },
    );
    return pending;
  }

  async #disconnect(pendingConnect: Promise<void> | undefined): Promise<void> {
    this.#active.clear();
    // Stop first: a pending Subscribe/GetSubscriptions RPC may only settle when
    // transport shutdown rejects it. Waiting first can deadlock intentional stop.
    if (this.#transportStarted) {
      await this.#connection.stop();
      this.#transportStarted = false;
    }
    try {
      await pendingConnect;
    } catch {
      /* A failed/cancelled start is already quiescent. */
    }
    // An initial start completing after cancellation stops itself in #connect.
    this.#transportStarted = false;
    this.#setState("DISCONNECTED");
  }

  async subscribe(canonicalSymbols: readonly string[]): Promise<void> {
    const requested = [...new Set(canonicalSymbols)];
    this.#toProviderSymbols(requested);
    const added = requested.filter((symbol) => !this.#desired.has(symbol));
    for (const symbol of added) this.#desired.add(symbol);
    if (this.#connectionState === "CONNECTED" && added.length > 0) {
      await this.#connection.invoke("Subscribe", this.#toProviderSymbols(added));
      for (const symbol of added) this.#active.add(symbol);
    }
    this.#emitState();
  }

  async unsubscribe(canonicalSymbols: readonly string[]): Promise<void> {
    const requested = [...new Set(canonicalSymbols)];
    this.#toProviderSymbols(requested);
    const removed = requested.filter((symbol) => this.#desired.has(symbol));
    for (const symbol of removed) this.#desired.delete(symbol);
    if (this.#connectionState === "CONNECTED" && removed.length > 0) {
      await this.#connection.invoke("Unsubscribe", this.#toProviderSymbols(removed));
    }
    for (const symbol of removed) this.#active.delete(symbol);
    this.#emitState();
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
      providerId: "biquote",
      connectionState: this.#connectionState,
      feedInstanceId: this.#feedInstanceId,
      desiredSubscriptions: Object.freeze([...this.#desired].sort()),
      activeSubscriptions: Object.freeze([...this.#active].sort()),
      statistics: Object.freeze({ ...this.#statistics }),
    });
  }

  async #connect(generation: number): Promise<void> {
    this.#setState(this.#transportStarted ? "RECOVERING" : "CONNECTING");
    try {
      if (!this.#transportStarted) {
        await this.#connection.start();
        if (!this.#isCurrentLifecycle(generation)) {
          await this.#connection.stop();
          return;
        }
        this.#transportStarted = true;
        this.#feedInstanceId = this.#feedInstanceIdFactory();
      }
      if (!this.#isCurrentLifecycle(generation)) return;
      await this.#restoreSubscriptions(generation);
    } catch (error: unknown) {
      this.#active.clear();
      if (!this.#isCurrentLifecycle(generation)) return;
      this.#setState("DISCONNECTED");
      throw error;
    }
  }

  #restoreSubscriptions(generation = this.#lifecycleGeneration): Promise<void> {
    if (this.#restorePromise) {
      if (this.#restoreGeneration === generation) return this.#restorePromise;
      return this.#restorePromise
        .catch(() => undefined)
        .then(() => this.#restoreSubscriptions(generation));
    }
    this.#restoreGeneration = generation;
    const pending = this.#restoreExactSubscriptions(generation);
    this.#restorePromise = pending;
    const clear = () => {
      if (this.#restorePromise === pending) this.#restorePromise = undefined;
    };
    void pending.then(clear, clear);
    return pending;
  }

  async #restoreExactSubscriptions(generation: number): Promise<void> {
    if (!this.#isCurrentLifecycle(generation)) return;
    this.#active.clear();
    try {
      const initial = [...this.#desired].sort();
      if (initial.length)
        await this.#connection.invoke("Subscribe", this.#toProviderSymbols(initial));
      for (let pass = 0; pass < 4; pass++) {
        if (!this.#isCurrentLifecycle(generation)) return;
        const subscriptions = biquoteSubscriptionsSchema.parse(
          await this.#connection.invoke("GetSubscriptions"),
        );
        if (!this.#isCurrentLifecycle(generation)) return;
        const desired = this.#toProviderSymbols([...this.#desired].sort());
        const extras = subscriptions.filter((symbol) => !desired.includes(symbol));
        const missing = desired.filter((symbol) => !subscriptions.includes(symbol));
        if (!extras.length && !missing.length) {
          this.#active.clear();
          for (const symbol of this.#desired) this.#active.add(symbol);
          this.#setState("CONNECTED");
          return;
        }
        if (extras.length) await this.#connection.invoke("Unsubscribe", extras);
        if (!this.#isCurrentLifecycle(generation)) return;
        if (missing.length) await this.#connection.invoke("Subscribe", missing);
      }
      throw new Error("BiQuote subscription confirmation did not converge");
    } catch (error: unknown) {
      if (!this.#isCurrentLifecycle(generation)) return;
      this.#setState("RECOVERING");
      throw error;
    }
  }

  #handleTick(payload: unknown): void {
    this.#statistics.ticksReceived += 1;
    if (this.#connectionState !== "CONNECTED" || this.#feedInstanceId === null) {
      this.#statistics.ticksRejected += 1;
      return;
    }
    try {
      const tick = mapBiQuoteTick(
        payload,
        this.options.registry,
        this.#symbolMap,
        this.options.clock,
        this.#feedInstanceId,
      );
      if (!this.#active.has(tick.symbol)) {
        this.#statistics.ticksRejected += 1;
        return;
      }
      this.#statistics.ticksNormalized += 1;
      for (const handler of this.#tickHandlers) {
        try {
          void Promise.resolve(handler(tick)).catch(() => {
            this.#statistics.ticksRejected += 1;
          });
        } catch {
          this.#statistics.ticksRejected += 1;
        }
      }
    } catch (error: unknown) {
      this.#statistics.ticksRejected += 1;
      if (error instanceof BiQuoteMappingError && error.code === "UNKNOWN_PROVIDER_SYMBOL") {
        this.#statistics.unknownSymbols += 1;
      }
    }
  }

  #setState(state: MarketDataConnectionState): void {
    this.#connectionState = state;
    this.#emitState();
  }

  #isCurrentLifecycle(generation: number): boolean {
    return !this.#disconnectRequested && generation === this.#lifecycleGeneration;
  }

  #toProviderSymbols(canonicalSymbols: readonly string[]): string[] {
    return canonicalSymbols.map((canonicalSymbol) => {
      const entry = this.options.registry.getByCanonical(canonicalSymbol);
      const providerSymbol = this.#symbolMap.toProvider(canonicalSymbol);
      if (entry === undefined || !entry.enabled || providerSymbol === undefined) {
        throw new BiQuoteMappingError("UNKNOWN_CANONICAL_SYMBOL");
      }
      return providerSymbol;
    });
  }

  #emitState(): void {
    const status = this.status();
    for (const handler of this.#stateHandlers) handler(status);
  }
}

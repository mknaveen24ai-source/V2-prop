import type {
  LaunchSymbolRegistry,
  MarketDataConnectionState,
  MarketDataProvider,
  MarketDataProviderStatus,
  NormalizedTick,
} from "@propfirm/providers";
import type { Clock } from "@propfirm/shared/time";
import type { AcceptedQuote, QuoteStore, TickRejectionReason } from "../domain/index.js";

export interface ScheduledTask {
  cancel(): void;
}

export interface MarketDataScheduler {
  schedule(delayMilliseconds: number, task: () => void): ScheduledTask;
}

export const systemMarketDataScheduler: MarketDataScheduler = {
  schedule(delayMilliseconds, task) {
    const timer = setTimeout(task, delayMilliseconds);
    return { cancel: () => clearTimeout(timer) };
  },
};

export type SymbolMarketDataState = "LIVE" | "DEGRADED" | "STALE" | "DISCONNECTED";

export interface EngineMarketDataStatistics {
  readonly ticksAccepted: number;
  readonly ticksRejected: number;
  readonly ticksDuplicate: number;
  readonly ticksOutOfOrder: number;
  readonly ticksStale: number;
  readonly unknownSymbols: number;
  readonly abnormalSpreads: number;
  readonly abnormalJumps: number;
  readonly processingFailures: number;
}

export interface EngineMarketDataStatus {
  readonly provider: MarketDataProviderStatus;
  readonly accepting: boolean;
  readonly ready: boolean;
  readonly reconciled: boolean;
  readonly requiredSymbols: readonly string[];
  readonly symbolStates: Readonly<Record<string, SymbolMarketDataState>>;
  readonly statistics: EngineMarketDataStatistics;
}

export interface EngineMarketDataOptions {
  readonly provider: MarketDataProvider;
  readonly registry: LaunchSymbolRegistry;
  readonly configuredCanonicalSymbols: readonly string[];
  readonly quoteStore: QuoteStore;
  readonly clock: Clock;
  readonly initialRetryMilliseconds: number;
  readonly maximumRetryMilliseconds: number;
  readonly staleAfterMilliseconds: number;
  readonly scheduler?: MarketDataScheduler;
  readonly onAcceptedTick?: (quote: AcceptedQuote) => void | Promise<void>;
}

export class EngineMarketData {
  readonly #scheduler: MarketDataScheduler;
  readonly #configuredCanonicalSymbols: readonly string[];
  readonly #configuredProviderSymbols: readonly string[];
  readonly #stateHandlers = new Set<() => void>();
  readonly #inFlightAcceptedTicks = new Set<Promise<void>>();
  readonly #rejections = new Map<TickRejectionReason, number>();
  #requiredSymbols: readonly string[] = Object.freeze([]);
  #accepting = false;
  #started = false;
  #reconciled = false;
  #retryAttempt = 0;
  #retryTask: ScheduledTask | undefined;
  #freshnessTask: ScheduledTask | undefined;
  #ticksAccepted = 0;
  #abnormalSpreads = 0;
  #abnormalJumps = 0;
  #processingFailures = 0;
  #processingHealthy = true;
  #lastEmittedStateKey: string | undefined;

  constructor(private readonly options: EngineMarketDataOptions) {
    this.#scheduler = options.scheduler ?? systemMarketDataScheduler;
    this.#configuredCanonicalSymbols = Object.freeze([...options.configuredCanonicalSymbols]);
    this.#configuredProviderSymbols = Object.freeze(
      this.#configuredCanonicalSymbols.map((symbol) => {
        const entry = options.registry.getByCanonical(symbol);
        if (entry === undefined || !entry.enabled)
          throw new Error(`Unknown market-data symbol: ${symbol}`);
        return entry.providerSymbol;
      }),
    );
    options.provider.onTick((tick) => this.#receiveTick(tick));
    options.provider.onStateChange((status) => this.#handleProviderState(status.connectionState));
  }

  async start(requiredCanonicalSymbols: readonly string[]): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    this.#accepting = true;
    this.#requiredSymbols = Object.freeze([...new Set(requiredCanonicalSymbols)].sort());
    this.#reconciled = false;
    this.#processingHealthy = true;
    await this.options.provider.subscribe(this.#configuredProviderSymbols);
    await this.#connectWithRecovery();
  }

  onStateChange(handler: () => void): () => void {
    this.#stateHandlers.add(handler);
    return () => this.#stateHandlers.delete(handler);
  }

  isReady(): boolean {
    if (!this.#canReconcile()) this.#reconciled = false;
    return this.#reconciled;
  }

  reconcile(): boolean {
    this.#reconciled = this.#canReconcile();
    this.#lastEmittedStateKey = this.#stateKey();
    return this.#reconciled;
  }

  status(): EngineMarketDataStatus {
    const provider = this.options.provider.status();
    const symbolStates: Record<string, SymbolMarketDataState> = {};
    for (const symbol of this.#configuredCanonicalSymbols) {
      const quote = this.options.quoteStore.get(symbol);
      if (provider.connectionState !== "CONNECTED" || provider.feedInstanceId === null) {
        symbolStates[symbol] = "DISCONNECTED";
      } else if (
        !this.options.quoteStore.isFresh(symbol, this.options.clock.now(), provider.feedInstanceId)
      ) {
        symbolStates[symbol] = quote === undefined ? "DISCONNECTED" : "STALE";
      } else {
        symbolStates[symbol] = (quote?.qualityFlags.length ?? 0) > 0 ? "DEGRADED" : "LIVE";
      }
    }
    return Object.freeze({
      provider,
      accepting: this.#accepting,
      ready: this.isReady(),
      reconciled: this.#reconciled,
      requiredSymbols: this.#requiredSymbols,
      symbolStates: Object.freeze(symbolStates),
      statistics: Object.freeze({
        ticksAccepted: this.#ticksAccepted,
        ticksRejected: [...this.#rejections.values()].reduce((sum, count) => sum + count, 0),
        ticksDuplicate: this.#rejections.get("DUPLICATE") ?? 0,
        ticksOutOfOrder: this.#rejections.get("OUT_OF_ORDER") ?? 0,
        ticksStale: this.#rejections.get("STALE") ?? 0,
        unknownSymbols: this.#rejections.get("UNKNOWN_SYMBOL") ?? 0,
        abnormalSpreads: this.#abnormalSpreads,
        abnormalJumps: this.#abnormalJumps,
        processingFailures: this.#processingFailures,
      }),
    });
  }

  stopAccepting(): void {
    this.#accepting = false;
    this.#reconciled = false;
    this.#retryTask?.cancel();
    this.#retryTask = undefined;
    this.#freshnessTask?.cancel();
    this.#freshnessTask = undefined;
    this.#emitState();
  }

  async stop(): Promise<void> {
    this.stopAccepting();
    await this.options.provider.disconnect();
    while (this.#inFlightAcceptedTicks.size > 0) {
      await Promise.all([...this.#inFlightAcceptedTicks]);
    }
    this.#started = false;
  }

  async #connectWithRecovery(): Promise<void> {
    try {
      await this.options.provider.connect();
      this.#retryAttempt = 0;
    } catch {
      this.#scheduleRetry();
    }
  }

  #scheduleRetry(): void {
    if (!this.#accepting || this.#retryTask !== undefined) return;
    const delay = Math.min(
      this.options.initialRetryMilliseconds * 2 ** this.#retryAttempt,
      this.options.maximumRetryMilliseconds,
    );
    this.#retryAttempt += 1;
    this.#retryTask = this.#scheduler.schedule(delay, () => {
      this.#retryTask = undefined;
      void this.#connectWithRecovery();
    });
  }

  #handleProviderState(state: MarketDataConnectionState): void {
    if (state !== "CONNECTED") this.#reconciled = false;
    if (state === "CONNECTED") {
      this.#retryTask?.cancel();
      this.#retryTask = undefined;
      this.#retryAttempt = 0;
    }
    if (state === "DISCONNECTED" || state === "RECOVERING") this.#scheduleRetry();
    this.#emitState();
  }

  #receiveTick(tick: NormalizedTick): void {
    if (!this.#accepting) return;
    const provider = this.options.provider.status();
    if (
      provider.connectionState !== "CONNECTED" ||
      provider.providerId !== tick.providerId ||
      provider.feedInstanceId !== tick.feedInstanceId
    ) {
      return;
    }
    const result = this.options.quoteStore.accept(tick, this.options.clock.now());
    if (!result.accepted) {
      this.#rejections.set(result.reason, (this.#rejections.get(result.reason) ?? 0) + 1);
      return;
    }
    this.#ticksAccepted += 1;
    if (result.quote.qualityFlags.includes("ABNORMAL_SPREAD")) this.#abnormalSpreads += 1;
    if (result.quote.qualityFlags.includes("ABNORMAL_JUMP")) this.#abnormalJumps += 1;
    const work = Promise.resolve()
      .then(async () => this.options.onAcceptedTick?.(result.quote))
      .catch(() => {
        this.#processingFailures += 1;
        this.#processingHealthy = false;
        this.#reconciled = false;
      });
    this.#inFlightAcceptedTicks.add(work);
    void work.finally(() => {
      this.#inFlightAcceptedTicks.delete(work);
      this.#scheduleFreshnessCheck();
      this.#emitState();
    });
  }

  #scheduleFreshnessCheck(): void {
    this.#freshnessTask?.cancel();
    if (!this.#accepting || this.#requiredSymbols.length === 0) return;
    const provider = this.options.provider.status();
    if (provider.connectionState !== "CONNECTED" || provider.feedInstanceId === null) return;
    const now = this.options.clock.now().getTime();
    let delay = this.options.staleAfterMilliseconds + 1;
    for (const symbol of this.#requiredSymbols) {
      const quote = this.options.quoteStore.get(symbol);
      if (quote === undefined || quote.feedInstanceId !== provider.feedInstanceId) continue;
      const received = Date.parse(quote.receivedTimestamp);
      if (!Number.isFinite(received)) continue;
      delay = Math.min(
        delay,
        Math.max(1, received + this.options.staleAfterMilliseconds + 1 - now),
      );
    }
    this.#freshnessTask = this.#scheduler.schedule(delay, () => {
      this.#freshnessTask = undefined;
      if (!this.#canReconcile()) {
        this.#reconciled = false;
        this.#emitState();
      } else {
        this.#scheduleFreshnessCheck();
      }
    });
  }

  #canReconcile(): boolean {
    if (!this.#accepting || !this.#processingHealthy || this.#inFlightAcceptedTicks.size > 0) {
      return false;
    }
    const provider = this.options.provider.status();
    if (provider.connectionState !== "CONNECTED" || provider.feedInstanceId === null) return false;
    const feedInstanceId = provider.feedInstanceId;
    const active = new Set(provider.activeSubscriptions);
    return this.#requiredSymbols.every((symbol) => {
      const mapping = this.options.registry.getByCanonical(symbol);
      const quote = this.options.quoteStore.get(symbol);
      return (
        mapping !== undefined &&
        active.has(mapping.providerSymbol) &&
        quote?.qualityFlags.includes("ABNORMAL_SPREAD") === false &&
        this.options.quoteStore.isFresh(symbol, this.options.clock.now(), feedInstanceId)
      );
    });
  }

  #emitState(): void {
    const stateKey = this.#stateKey();
    if (stateKey === this.#lastEmittedStateKey) return;
    this.#lastEmittedStateKey = stateKey;
    for (const handler of this.#stateHandlers) handler();
  }

  #stateKey(): string {
    const provider = this.options.provider.status();
    return [
      provider.connectionState,
      provider.feedInstanceId ?? "none",
      this.#accepting ? "accepting" : "stopped",
      this.#canReconcile() ? "fresh" : "unavailable",
      this.#reconciled ? "reconciled" : "unreconciled",
    ].join(":");
  }
}

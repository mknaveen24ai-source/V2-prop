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

export const DEFAULT_MAXIMUM_ACCEPTED_TICK_QUEUE = 1_024;
const MAXIMUM_ACCEPTED_TICK_QUEUE = 65_536;

export class AcceptedTickQueueOverflowError extends Error {
  override readonly name = "AcceptedTickQueueOverflowError";
}

/** Display state per symbol. Only LIVE and DEGRADED quotes are current; CLOSED (provider
 * CLOSED/SUSPENDED) is never executable even when fresh. Execution authority is always the
 * typed `symbolAvailability` decision, never this label. */
export type SymbolMarketDataState = "LIVE" | "DEGRADED" | "CLOSED" | "STALE" | "DISCONNECTED";

export type TradableQuoteUnavailableReason =
  | "UNKNOWN_OR_DISABLED_SYMBOL"
  | "NOT_ACCEPTING"
  | "PROVIDER_NOT_CONNECTED"
  | "SUBSCRIPTION_INACTIVE"
  | "CURRENT_FEED_QUOTE_MISSING"
  | "MARKET_CLOSED"
  | "QUOTE_STALE"
  | "UNSAFE_SPREAD"
  | "PROCESSING_UNHEALTHY";

export class TradableQuoteUnavailableError extends Error {
  override readonly name = "TradableQuoteUnavailableError";

  constructor(
    readonly symbol: string,
    readonly reason: TradableQuoteUnavailableReason,
  ) {
    super(`A tradable current-feed quote is unavailable for ${symbol}`);
  }
}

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
  readonly acceptedTickQueueDepth: number;
  readonly acceptedTickQueueLimit: number;
  readonly acceptedTickQueueHighWaterMark: number;
  readonly acceptedTickQueueOverflows: number;
  readonly acceptedTickProcessingLimit: 1;
}

export interface EngineMarketDataStatus {
  readonly feedDiagnostics: Readonly<Record<string, "LIVE" | "STALE">>;
  readonly provider: MarketDataProviderStatus;
  readonly accepting: boolean;
  readonly processingHealthy: boolean;
  readonly ready: boolean;
  readonly reconciled: boolean;
  readonly requiredSymbols: readonly string[];
  readonly symbolStates: Readonly<Record<string, SymbolMarketDataState>>;
  readonly statistics: EngineMarketDataStatistics;
}

/** Executable availability across symbols, with exactly `requireTradableQuote` semantics. */
export interface EngineMarketDataAvailability {
  readonly configuredSymbols: number;
  readonly executableSymbols: number;
  /** Symbols that owned exposure or orders depend on, without an executable quote. */
  readonly unavailableRequiredSymbols: readonly string[];
}

export interface EngineMarketDataOptions {
  readonly provider: MarketDataProvider;
  readonly registry: LaunchSymbolRegistry;
  readonly configuredCanonicalSymbols: readonly string[];
  readonly quoteStore: QuoteStore;
  readonly clock: Clock;
  readonly retryJitter?: () => number;
  readonly initialRetryMilliseconds: number;
  readonly maximumRetryMilliseconds: number;
  readonly scheduler?: MarketDataScheduler;
  readonly maximumAcceptedTickQueue?: number;
  readonly verifiedOpenSymbols?: () => Promise<readonly string[]>;
  readonly onFeedDiagnostic?: (
    event: Readonly<{ event: "SYMBOL_FEED_STALLED" | "SYMBOL_FEED_RECOVERED"; symbol: string }>,
  ) => void;
  readonly onAcceptedTick?: (quote: AcceptedQuote, capability: object) => void | Promise<void>;
}

interface QueuedAcceptedTick {
  readonly tick: NormalizedTick;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
}

type OverflowRecoveryState = "NONE" | "DRAINING" | "DISCONNECTING" | "CONNECTING";

export class EngineMarketData {
  readonly #scheduler: MarketDataScheduler;
  readonly #configuredCanonicalSymbols: readonly string[];
  readonly #maximumAcceptedTickQueue: number;
  readonly #stateHandlers = new Set<() => void>();
  readonly #acceptedTickQueue: QueuedAcceptedTick[] = [];
  readonly #activeTickCapabilities = new WeakSet<object>();
  readonly #rejections = new Map<TickRejectionReason, number>();
  readonly #feedDiagnostics = new Map<string, "LIVE" | "STALE">();
  #diagnosticTask: ScheduledTask | undefined;
  #diagnosticOperation: Promise<void> | undefined;
  readonly #providerClosures = new Map<string, string>();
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
  #acceptedTickQueueHighWaterMark = 0;
  #acceptedTickQueueOverflows = 0;
  #acceptedTickActive = false;
  #acceptedTickDispatcher: Promise<void> | undefined;
  #lifecycleOperation: Promise<void> | undefined;
  #disconnectAfterDispatch = false;
  #processingHealthy = true;
  #overflowRecoveryState: OverflowRecoveryState = "NONE";
  #overflowRecoveryOperationActive = false;
  #shutdownRequested = false;
  #lastEmittedStateKey: string | undefined;
  /** PF-07: callers waiting, outside any account lane, for the accepted-tick queue to drain. */
  readonly #drainWaiters = new Set<(drained: boolean) => void>();

  constructor(private readonly options: EngineMarketDataOptions) {
    this.#scheduler = options.scheduler ?? systemMarketDataScheduler;
    this.#maximumAcceptedTickQueue =
      options.maximumAcceptedTickQueue ?? DEFAULT_MAXIMUM_ACCEPTED_TICK_QUEUE;
    if (
      !Number.isSafeInteger(this.#maximumAcceptedTickQueue) ||
      this.#maximumAcceptedTickQueue < 1 ||
      this.#maximumAcceptedTickQueue > MAXIMUM_ACCEPTED_TICK_QUEUE
    ) {
      throw new Error("Accepted-tick queue limit must be an integer between 1 and 65536");
    }
    this.#configuredCanonicalSymbols = Object.freeze([...options.configuredCanonicalSymbols]);
    for (const symbol of this.#configuredCanonicalSymbols) {
      const entry = options.registry.getByCanonical(symbol);
      if (entry === undefined || !entry.enabled) {
        throw new Error(`Unknown market-data symbol: ${symbol}`);
      }
    }
    options.provider.onTick((tick) => this.#receiveTick(tick));
    options.provider.onStateChange((status) => this.#handleProviderState(status.connectionState));
  }

  async start(requiredCanonicalSymbols: readonly string[]): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    this.#shutdownRequested = false;
    this.#accepting = true;
    this.#requiredSymbols = Object.freeze([...new Set(requiredCanonicalSymbols)].sort());
    this.#reconciled = false;
    this.#processingHealthy = true;
    this.#overflowRecoveryState = "NONE";
    this.#disconnectAfterDispatch = false;
    await this.options.provider.subscribe(this.#configuredCanonicalSymbols);
    await this.#connectWithRecovery();
    this.#scheduleDiagnostics();
  }

  onStateChange(handler: () => void): () => void {
    this.#stateHandlers.add(handler);
    return () => this.#stateHandlers.delete(handler);
  }

  quoteExpiresAt(quote: { symbol: string; receivedTimestamp?: string }): Date {
    const received = Date.parse(quote.receivedTimestamp ?? "");
    if (!Number.isFinite(received))
      throw new TradableQuoteUnavailableError(quote.symbol, "QUOTE_STALE");
    return new Date(received + this.options.quoteStore.staleAfterMillisecondsFor(quote.symbol) + 1);
  }
  requireTradableQuote(symbol: string): AcceptedQuote {
    const registryEntry = this.options.registry.getByCanonical(symbol);
    if (
      registryEntry === undefined ||
      !registryEntry.enabled ||
      !this.#configuredCanonicalSymbols.includes(symbol)
    ) {
      throw new TradableQuoteUnavailableError(symbol, "UNKNOWN_OR_DISABLED_SYMBOL");
    }
    if (!this.#accepting && !this.#acceptedTickActive) {
      throw new TradableQuoteUnavailableError(symbol, "NOT_ACCEPTING");
    }
    if (!this.#processingHealthy && !this.#acceptedTickActive) {
      throw new TradableQuoteUnavailableError(symbol, "PROCESSING_UNHEALTHY");
    }

    const provider = this.options.provider.status();
    if (provider.connectionState !== "CONNECTED" || provider.feedInstanceId === null) {
      throw new TradableQuoteUnavailableError(symbol, "PROVIDER_NOT_CONNECTED");
    }
    if (!provider.activeSubscriptions.includes(symbol)) {
      throw new TradableQuoteUnavailableError(symbol, "SUBSCRIPTION_INACTIVE");
    }

    if (this.#providerClosures.get(symbol) === provider.feedInstanceId)
      throw new TradableQuoteUnavailableError(symbol, "MARKET_CLOSED");
    const quote = this.options.quoteStore.get(symbol);
    if (quote === undefined || quote.feedInstanceId !== provider.feedInstanceId) {
      throw new TradableQuoteUnavailableError(symbol, "CURRENT_FEED_QUOTE_MISSING");
    }
    if (
      !this.options.quoteStore.isFresh(symbol, this.options.clock.now(), provider.feedInstanceId)
    ) {
      throw new TradableQuoteUnavailableError(symbol, "QUOTE_STALE");
    }
    if (quote.marketState !== undefined && quote.marketState !== "OPEN")
      throw new TradableQuoteUnavailableError(symbol, "MARKET_CLOSED");
    if (quote.qualityFlags.includes("ABNORMAL_SPREAD")) {
      throw new TradableQuoteUnavailableError(symbol, "UNSAFE_SPREAD");
    }
    return quote;
  }

  /** The accepted callback quote under exactly `requireTradableQuote` authority. Acceptance only
   * proves sequencing and shape: a CLOSED/SUSPENDED, stale, old-feed or unsafe-spread tick is
   * status evidence, never a price for a financial decision. A newer current quote supersedes it. */
  requireTradableAcceptedQuote(accepted: AcceptedQuote): AcceptedQuote {
    const current = this.requireTradableQuote(accepted.symbol);
    if (
      current.providerId !== accepted.providerId ||
      current.feedInstanceId !== accepted.feedInstanceId ||
      current.normalizedSequence < accepted.normalizedSequence
    ) {
      throw new TradableQuoteUnavailableError(accepted.symbol, "CURRENT_FEED_QUOTE_MISSING");
    }
    return current;
  }

  /** Typed executable availability of one symbol with exactly `requireTradableQuote` semantics:
   * subscribed, current-feed, fresh, provider-OPEN and safe-spread. A verified session schedule
   * is diagnostic context only and never makes a quote executable. */
  symbolAvailability(symbol: string): TradableQuoteUnavailableReason | null {
    try {
      this.requireTradableQuote(symbol);
      return null;
    } catch (error: unknown) {
      if (error instanceof TradableQuoteUnavailableError) return error.reason;
      throw error;
    }
  }

  availability(): EngineMarketDataAvailability {
    const unavailable = new Set(
      this.#configuredCanonicalSymbols.filter((symbol) => this.symbolAvailability(symbol) !== null),
    );
    return Object.freeze({
      configuredSymbols: this.#configuredCanonicalSymbols.length,
      executableSymbols: this.#configuredCanonicalSymbols.length - unavailable.size,
      unavailableRequiredSymbols: Object.freeze(
        this.#requiredSymbols.filter((symbol) => unavailable.has(symbol)),
      ),
    });
  }

  latestAcceptedQuote(symbol: string): AcceptedQuote | undefined {
    const entry = this.options.registry.getByCanonical(symbol);
    if (
      entry === undefined ||
      !entry.enabled ||
      !this.#configuredCanonicalSymbols.includes(symbol)
    ) {
      return undefined;
    }
    const provider = this.options.provider.status();
    const quote = this.options.quoteStore.get(symbol);
    if (
      provider.connectionState !== "CONNECTED" ||
      provider.feedInstanceId === null ||
      quote === undefined ||
      quote.feedInstanceId !== provider.feedInstanceId ||
      !this.options.quoteStore.isFresh(symbol, this.options.clock.now(), provider.feedInstanceId)
    ) {
      return undefined;
    }
    return quote;
  }

  /** PF-03: the requirement predicate of `updateRequiredSymbols`, with no side effect. */
  acceptsRequiredSymbol(symbol: string): boolean {
    const entry = this.options.registry.getByCanonical(symbol);
    return (
      entry !== undefined && entry.enabled && this.#configuredCanonicalSymbols.includes(symbol)
    );
  }

  updateRequiredSymbols(requiredCanonicalSymbols: readonly string[]): void {
    const required = [...new Set(requiredCanonicalSymbols)].sort();
    for (const symbol of required) {
      if (!this.acceptsRequiredSymbol(symbol)) {
        throw new Error(`Unknown required market-data symbol: ${symbol}`);
      }
    }
    this.#requiredSymbols = Object.freeze(required);
    // PF-07: a tick in flight (for example a fill re-publishing its symbols) is transient and
    // never revokes reconciled authority; only a genuine loss does.
    if (this.#reconciled && !this.#hasHealthyProcessAuthority()) this.#reconciled = false;
    this.#scheduleFreshnessCheck();
    this.#emitState();
  }

  /** Shared process authority only: accepting, healthy accepted-tick processing, a connected
   * current feed and a drained queue. One stale or closed symbol never makes the process
   * unready; every operation checks the symbols it actually depends on. A busy queue makes this
   * false only while it is busy (admission must see every received tick first); it never
   * revokes the reconciled authority, so no reconcile() is needed after the drain (PF-07). */
  isReady(): boolean {
    return this.hasProcessAuthority() && this.#acceptedTickQueueDepth() === 0;
  }

  /** PF-07: reconciled process authority, ignoring a transient accepted-tick backlog. A genuine
   * loss (not accepting, unhealthy processing, lost feed) clears it until reconcile(). */
  hasProcessAuthority(): boolean {
    if (!this.#hasHealthyProcessAuthority()) this.#reconciled = false;
    return this.#reconciled;
  }

  /** PF-07: true once no accepted tick is queued or in flight; false after the timeout or as
   * soon as process authority is lost with work still queued. Holds no account lane. */
  whenAcceptedTicksDrained(timeoutMilliseconds: number): Promise<boolean> {
    if (this.#acceptedTickQueueDepth() === 0) return Promise.resolve(true);
    if (!this.#hasHealthyProcessAuthority() || !(timeoutMilliseconds > 0))
      return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      // Assigned after `settle` is registered so a scheduler that fires at once still settles.
      // eslint-disable-next-line prefer-const
      let timer: ScheduledTask | undefined;
      const settle = (drained: boolean) => {
        if (!this.#drainWaiters.delete(settle)) return;
        timer?.cancel();
        resolve(drained);
      };
      this.#drainWaiters.add(settle);
      timer = this.#scheduler.schedule(timeoutMilliseconds, () => settle(false));
    });
  }

  isReadyForAcceptedTick(capability: unknown): boolean {
    return (
      typeof capability === "object" &&
      capability !== null &&
      this.#activeTickCapabilities.has(capability) &&
      this.#hasHealthyProcessAuthority(false, true)
    );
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
      } else if (this.symbolAvailability(symbol) === "MARKET_CLOSED") {
        symbolStates[symbol] = "CLOSED";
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
      processingHealthy: this.#processingHealthy,
      ready: this.isReady(),
      reconciled: this.#reconciled,
      requiredSymbols: this.#requiredSymbols,
      symbolStates: Object.freeze(symbolStates),
      feedDiagnostics: Object.freeze(Object.fromEntries(this.#feedDiagnostics)),
      statistics: Object.freeze({
        ticksAccepted: this.#ticksAccepted,
        ticksRejected:
          [...this.#rejections.values()].reduce((sum, count) => sum + count, 0) +
          this.#acceptedTickQueueOverflows,
        ticksDuplicate: this.#rejections.get("DUPLICATE") ?? 0,
        ticksOutOfOrder: this.#rejections.get("OUT_OF_ORDER") ?? 0,
        ticksStale: this.#rejections.get("STALE") ?? 0,
        unknownSymbols: this.#rejections.get("UNKNOWN_SYMBOL") ?? 0,
        abnormalSpreads: this.#abnormalSpreads,
        abnormalJumps: this.#abnormalJumps,
        processingFailures: this.#processingFailures,
        acceptedTickQueueDepth: this.#acceptedTickQueueDepth(),
        acceptedTickQueueLimit: this.#maximumAcceptedTickQueue,
        acceptedTickQueueHighWaterMark: this.#acceptedTickQueueHighWaterMark,
        acceptedTickQueueOverflows: this.#acceptedTickQueueOverflows,
        acceptedTickProcessingLimit: 1,
      }),
    });
  }

  stopAccepting(): void {
    this.#shutdownRequested = true;
    this.#diagnosticTask?.cancel();
    this.#diagnosticTask = undefined;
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
    await this.#diagnosticOperation?.catch(() => undefined);
    await this.#acceptedTickDispatcher;
    await this.options.provider.disconnect();
    await this.#lifecycleOperation;
    await this.options.provider.disconnect();
    this.#overflowRecoveryState = "NONE";
    this.#overflowRecoveryOperationActive = false;
    this.#started = false;
  }

  async #connectWithRecovery(): Promise<void> {
    if (this.#shutdownRequested || !this.#started) return;
    try {
      await this.options.provider.connect();
      if (this.#shutdownRequested || !this.#started) return;
      this.#retryAttempt = 0;
    } catch {
      this.#scheduleRetry();
    }
  }

  #scheduleRetry(): void {
    if (
      this.#shutdownRequested ||
      !this.#started ||
      this.#retryTask !== undefined ||
      this.#overflowRecoveryOperationActive ||
      this.#overflowRecoveryState === "DRAINING" ||
      (!this.#accepting && this.#overflowRecoveryState === "NONE")
    ) {
      return;
    }
    const ceiling = Math.min(
      this.options.initialRetryMilliseconds * 2 ** this.#retryAttempt,
      this.options.maximumRetryMilliseconds,
    );
    const random = Math.max(0, Math.min(1, (this.options.retryJitter ?? Math.random)()));
    const delay = Math.max(1, Math.floor(ceiling * (0.8 + 0.2 * random)));
    this.#retryAttempt += 1;
    this.#retryTask = this.#scheduler.schedule(delay, () => {
      this.#retryTask = undefined;
      this.#launchLifecycleOperation(() =>
        this.#overflowRecoveryState === "NONE"
          ? this.#connectWithRecovery()
          : this.#recoverProviderAfterOverflow(),
      );
    });
  }

  #launchLifecycleOperation(operation: () => Promise<void>): void {
    if (this.#lifecycleOperation !== undefined || this.#shutdownRequested) return;
    const pending = operation();
    this.#lifecycleOperation = pending;
    void pending.then(
      () => {
        if (this.#lifecycleOperation === pending) this.#lifecycleOperation = undefined;
      },
      () => {
        if (this.#lifecycleOperation === pending) this.#lifecycleOperation = undefined;
      },
    );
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

  #receiveTick(tick: NormalizedTick): Promise<void> {
    if (!this.#accepting) return Promise.resolve();
    const provider = this.options.provider.status();
    if (
      provider.connectionState !== "CONNECTED" ||
      provider.providerId !== tick.providerId ||
      provider.feedInstanceId !== tick.feedInstanceId
    ) {
      return Promise.resolve();
    }
    if (tick.marketState === "CLOSED" || tick.marketState === "SUSPENDED")
      this.#providerClosures.set(tick.symbol, tick.feedInstanceId);
    if (this.#acceptedTickQueueDepth() >= this.#maximumAcceptedTickQueue) {
      const error = new AcceptedTickQueueOverflowError(
        `Accepted-tick queue capacity ${this.#maximumAcceptedTickQueue} was exhausted`,
      );
      this.#acceptedTickQueueOverflows += 1;
      this.#beginOverflowRecovery();
      return Promise.reject(error);
    }
    const completion = new Promise<void>((resolve, reject) => {
      this.#acceptedTickQueue.push(Object.freeze({ tick, resolve, reject }));
    });
    this.#acceptedTickQueueHighWaterMark = Math.max(
      this.#acceptedTickQueueHighWaterMark,
      this.#acceptedTickQueueDepth(),
    );
    this.#ensureAcceptedTickDispatcher();
    return completion;
  }

  async #processAcceptedTick(tick: NormalizedTick): Promise<void> {
    const result = this.options.quoteStore.accept(tick, this.options.clock.now());
    if (!result.accepted) {
      this.#rejections.set(result.reason, (this.#rejections.get(result.reason) ?? 0) + 1);
      return;
    }
    if (tick.marketState === undefined || tick.marketState === "OPEN")
      this.#providerClosures.delete(tick.symbol);
    this.#ticksAccepted += 1;
    if (result.quote.qualityFlags.includes("ABNORMAL_SPREAD")) this.#abnormalSpreads += 1;
    if (result.quote.qualityFlags.includes("ABNORMAL_JUMP")) this.#abnormalJumps += 1;
    const capability = Object.freeze({});
    this.#activeTickCapabilities.add(capability);
    try {
      await this.options.onAcceptedTick?.(result.quote, capability);
    } finally {
      this.#activeTickCapabilities.delete(capability);
    }
  }

  #ensureAcceptedTickDispatcher(): void {
    if (this.#acceptedTickDispatcher !== undefined) return;
    const dispatcher = this.#drainAcceptedTicks();
    this.#acceptedTickDispatcher = dispatcher;
    void dispatcher.then(
      () => this.#finishAcceptedTickDispatcher(dispatcher),
      () => this.#finishAcceptedTickDispatcher(dispatcher),
    );
  }

  async #drainAcceptedTicks(): Promise<void> {
    while (this.#acceptedTickQueue.length > 0) {
      const item = this.#acceptedTickQueue.shift();
      if (item === undefined) break;
      this.#acceptedTickActive = true;
      try {
        await this.#processAcceptedTick(item.tick);
        item.resolve();
      } catch (error: unknown) {
        this.#processingFailures += 1;
        item.reject(error);
        this.#failClosed(error);
        break;
      } finally {
        this.#acceptedTickActive = false;
      }
    }
    if (this.#disconnectAfterDispatch) {
      try {
        await this.options.provider.disconnect();
      } catch {
        // Processing is already failed closed; lifecycle shutdown may retry disconnect.
      }
    } else if (this.#overflowRecoveryState === "DRAINING") {
      this.#launchLifecycleOperation(() => this.#recoverProviderAfterOverflow());
    }
  }

  #finishAcceptedTickDispatcher(dispatcher: Promise<void>): void {
    if (this.#acceptedTickDispatcher !== dispatcher) return;
    this.#acceptedTickDispatcher = undefined;
    if (this.#acceptedTickQueue.length > 0) {
      this.#ensureAcceptedTickDispatcher();
      return;
    }
    this.#scheduleFreshnessCheck();
    this.#emitState();
  }

  #beginOverflowRecovery(): void {
    this.#accepting = false;
    this.#processingHealthy = false;
    this.#reconciled = false;
    this.#overflowRecoveryState = "DRAINING";
    this.#retryTask?.cancel();
    this.#retryTask = undefined;
    this.#freshnessTask?.cancel();
    this.#freshnessTask = undefined;
    this.#emitState();
  }

  async #recoverProviderAfterOverflow(): Promise<void> {
    if (
      this.#shutdownRequested ||
      !this.#started ||
      this.#overflowRecoveryState === "NONE" ||
      this.#overflowRecoveryOperationActive
    ) {
      return;
    }
    this.#overflowRecoveryOperationActive = true;
    try {
      if (
        this.#overflowRecoveryState === "DRAINING" ||
        this.#overflowRecoveryState === "DISCONNECTING"
      ) {
        this.#overflowRecoveryState = "DISCONNECTING";
        try {
          await this.options.provider.disconnect();
        } catch {
          return;
        }
      }
      if (this.#shutdownRequested || !this.#started) return;
      this.#overflowRecoveryState = "CONNECTING";
      try {
        await this.options.provider.connect();
      } catch {
        return;
      }
      if (this.#shutdownRequested || !this.#started) return;
      this.#retryAttempt = 0;
      this.#overflowRecoveryState = "NONE";
      this.#processingHealthy = true;
      this.#accepting = true;
      this.#reconciled = false;
      this.#emitState();
    } finally {
      this.#overflowRecoveryOperationActive = false;
      if (!this.#shutdownRequested && this.#started && this.#overflowRecoveryState !== "NONE") {
        this.#scheduleRetry();
      }
    }
  }

  #failClosed(error: unknown): void {
    this.#accepting = false;
    this.#processingHealthy = false;
    this.#reconciled = false;
    this.#overflowRecoveryState = "NONE";
    this.#disconnectAfterDispatch = true;
    this.#retryTask?.cancel();
    this.#retryTask = undefined;
    this.#freshnessTask?.cancel();
    this.#freshnessTask = undefined;
    for (const queued of this.#acceptedTickQueue.splice(0)) queued.reject(error);
    this.#emitState();
  }

  #acceptedTickQueueDepth(): number {
    return this.#acceptedTickQueue.length + (this.#acceptedTickActive ? 1 : 0);
  }

  checkFeedDiagnostics(): Promise<void> {
    if (!this.options.verifiedOpenSymbols || this.#shutdownRequested) return Promise.resolve();
    this.#diagnosticOperation ??= this.#checkFeedDiagnostics().finally(() => {
      this.#diagnosticOperation = undefined;
    });
    return this.#diagnosticOperation;
  }
  #scheduleDiagnostics(): void {
    if (!this.options.verifiedOpenSymbols || this.#shutdownRequested || this.#diagnosticTask)
      return;
    this.#diagnosticTask = this.#scheduler.schedule(5000, () => {
      this.#diagnosticTask = undefined;
      void this.checkFeedDiagnostics()
        .catch(() => {
          console.error(JSON.stringify({ event: "SYMBOL_SESSION_DIAGNOSTIC_UNAVAILABLE" }));
        })
        .finally(() => this.#scheduleDiagnostics());
    });
  }
  async #checkFeedDiagnostics(): Promise<void> {
    const open = new Set(await this.options.verifiedOpenSymbols!());
    if (this.#shutdownRequested) return;
    const provider = this.options.provider.status();
    for (const symbol of this.#configuredCanonicalSymbols) {
      if (!open.has(symbol)) {
        this.#feedDiagnostics.delete(symbol);
        continue;
      }
      if (
        provider.connectionState !== "CONNECTED" ||
        !provider.activeSubscriptions.includes(symbol)
      )
        continue;
      let live = false;
      try {
        this.requireTradableQuote(symbol);
        live = true;
      } catch {
        /* Diagnostics grant no quote authority. */
      }
      const previous = this.#feedDiagnostics.get(symbol),
        next = live ? "LIVE" : "STALE";
      this.#feedDiagnostics.set(symbol, next);
      if (previous === next || (previous === undefined && live)) continue;
      const event = {
        event: live ? ("SYMBOL_FEED_RECOVERED" as const) : ("SYMBOL_FEED_STALLED" as const),
        symbol,
      };
      (this.options.onFeedDiagnostic ?? ((value) => console.warn(JSON.stringify(value))))(event);
    }
  }

  #scheduleFreshnessCheck(): void {
    this.#freshnessTask?.cancel();
    if (!this.#accepting || this.#requiredSymbols.length === 0) return;
    const provider = this.options.provider.status();
    if (provider.connectionState !== "CONNECTED" || provider.feedInstanceId === null) return;
    const now = this.options.clock.now().getTime();
    let delay: number | undefined;
    for (const symbol of this.#requiredSymbols) {
      const quote = this.options.quoteStore.get(symbol);
      if (quote === undefined || quote.feedInstanceId !== provider.feedInstanceId) continue;
      const received = Date.parse(quote.receivedTimestamp);
      if (!Number.isFinite(received)) continue;
      const symbolDelay = Math.max(
        1,
        received + this.options.quoteStore.staleAfterMillisecondsFor(symbol) + 1 - now,
      );
      delay = delay === undefined ? symbolDelay : Math.min(delay, symbolDelay);
    }
    if (delay === undefined) return;
    this.#freshnessTask = this.#scheduler.schedule(delay, () => {
      this.#freshnessTask = undefined;
      // PF-07: a busy accepted-tick queue at this moment is not a loss of authority.
      if (!this.#hasHealthyProcessAuthority()) {
        this.#reconciled = false;
        this.#emitState();
      } else {
        this.#scheduleFreshnessCheck();
      }
    });
  }

  #canReconcile(): boolean {
    return this.#acceptedTickQueueDepth() === 0 && this.#hasHealthyProcessAuthority();
  }

  #hasHealthyProcessAuthority(requireAccepting = true, allowUnhealthyActiveTick = false): boolean {
    if (requireAccepting && !this.#accepting) return false;
    if (!this.#processingHealthy && !(allowUnhealthyActiveTick && this.#acceptedTickActive)) {
      return false;
    }
    const provider = this.options.provider.status();
    return provider.connectionState === "CONNECTED" && provider.feedInstanceId !== null;
  }

  #emitState(): void {
    this.#settleDrainWaiters();
    const stateKey = this.#stateKey();
    if (stateKey === this.#lastEmittedStateKey) return;
    this.#lastEmittedStateKey = stateKey;
    for (const handler of this.#stateHandlers) handler();
  }

  #settleDrainWaiters(): void {
    if (this.#drainWaiters.size === 0) return;
    const outcome =
      this.#acceptedTickQueueDepth() === 0
        ? true
        : this.#hasHealthyProcessAuthority()
          ? undefined
          : false;
    if (outcome === undefined) return;
    for (const settle of [...this.#drainWaiters]) settle(outcome);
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

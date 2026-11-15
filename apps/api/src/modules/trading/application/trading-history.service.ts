import { Inject, Injectable } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import type { TraderHistoricalBars } from "@propfirm/contracts/trading";
import {
  BiQuoteHistoricalMarketDataProvider,
  HistoricalProviderError,
  createLaunchSymbolRegistry,
  type HistoricalBarsQuery,
  type HistoricalMarketDataProvider,
} from "@propfirm/providers";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import {
  RedisSecurityCoordinator,
  assertRateLimit,
  rateLimitFingerprint,
  type SecurityCoordinator,
} from "../../../platform/security/redis-security.js";

interface CompletedCacheEntry {
  value: TraderHistoricalBars;
  expiresAt: number;
}

export class HistoricalBarsCache {
  private readonly completedCache = new Map<string, CompletedCacheEntry>();
  private readonly inFlight = new Map<string, Promise<TraderHistoricalBars>>();

  constructor(
    private readonly provider: HistoricalMarketDataProvider,
    private readonly now: () => number = Date.now,
    private readonly maxCompletedEntries = 512,
    private readonly ttlMilliseconds = 5_000,
    private readonly maxInFlightEntries = 512,
  ) {}

  get(query: HistoricalBarsQuery): Promise<TraderHistoricalBars> {
    const key = `${query.symbol}:${query.interval}:${query.limit}`;
    const now = this.now();
    const completed = this.completedCache.get(key);
    if (completed !== undefined && completed.expiresAt > now) {
      return Promise.resolve(completed.value);
    }
    if (completed !== undefined) this.completedCache.delete(key);

    const activeOperation = this.inFlight.get(key);
    if (activeOperation !== undefined) return activeOperation;

    this.pruneExpiredCompleted(now);
    if (this.inFlight.size >= this.maxInFlightEntries) {
      return Promise.reject(new HistoricalProviderError("UNAVAILABLE"));
    }

    const operation = Promise.resolve()
      .then(() => this.provider.getBars(query))
      .then((result): TraderHistoricalBars => {
        const normalized = Object.freeze({
          ...result,
          bars: Object.freeze([...result.bars]),
        }) as TraderHistoricalBars;
        this.storeCompleted(key, normalized);
        return normalized;
      })
      .finally(() => {
        if (this.inFlight.get(key) === operation) this.inFlight.delete(key);
      });
    this.inFlight.set(key, operation);
    return operation;
  }

  private pruneExpiredCompleted(now: number): void {
    for (const [key, entry] of this.completedCache) {
      if (entry.expiresAt <= now) this.completedCache.delete(key);
    }
  }

  private storeCompleted(key: string, value: TraderHistoricalBars): void {
    const now = this.now();
    this.pruneExpiredCompleted(now);
    if (this.maxCompletedEntries <= 0) return;
    this.completedCache.delete(key);
    while (this.completedCache.size >= this.maxCompletedEntries) {
      const oldest = this.completedCache.keys().next().value;
      if (oldest === undefined) break;
      this.completedCache.delete(oldest);
    }
    this.completedCache.set(key, {
      value,
      expiresAt: now + this.ttlMilliseconds,
    });
  }

  get size(): number {
    return this.completedCache.size;
  }

  get inFlightSize(): number {
    return this.inFlight.size;
  }
}

@Injectable()
export class TradingHistoryService {
  private readonly registry = createLaunchSymbolRegistry();
  private readonly config = loadApiConfig();
  private readonly cache: HistoricalBarsCache;
  private readonly coordinator: SecurityCoordinator;

  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {
    this.cache = new HistoricalBarsCache(
      new BiQuoteHistoricalMarketDataProvider({
        baseUrl: this.config.history.baseUrl,
        requestTimeoutMilliseconds: this.config.history.requestTimeoutMilliseconds,
        registry: this.registry,
      }),
    );
    this.coordinator = new RedisSecurityCoordinator(clients.redis);
  }

  async getBars(userId: string, query: HistoricalBarsQuery): Promise<TraderHistoricalBars> {
    // R-06: on a cold process the Redis client is not open yet; connect before the rate limit.
    await this.clients.connect();
    await assertRateLimit(
      this.coordinator,
      "trading-history",
      rateLimitFingerprint("trading-history", userId),
      this.config.history.rateLimit.maxAttempts,
      this.config.history.rateLimit.windowSeconds,
    );
    if (this.registry.getByCanonical(query.symbol)?.enabled !== true) {
      const error = new Error("Invalid trading symbol") as Error & { code: string };
      error.code = "VALIDATION_FAILED";
      throw error;
    }
    try {
      return await this.cache.get(query);
    } catch (error: unknown) {
      if (error instanceof HistoricalProviderError) {
        const code = error.code === "TIMEOUT" ? "PROVIDER_TIMEOUT" : "PROVIDER_UNAVAILABLE";
        throw Object.assign(new Error("Historical bars are temporarily unavailable"), { code });
      }
      throw error;
    }
  }
}

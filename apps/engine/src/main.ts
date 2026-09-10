import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { loadEngineConfig } from "@propfirm/config/server";
import { createDatabaseClient } from "@propfirm/database";
import {
  BiQuoteMarketDataProvider,
  createLaunchSymbolRegistry,
  MockMarketDataProvider,
} from "@propfirm/providers";
import { SystemClock } from "@propfirm/shared/time";
import { EngineMarketData, QuoteStore } from "./modules/market-data/index.js";
import {
  ExecutionRecoveryService,
  InternalExecutionPolicy,
  MarketExecutionService,
  PendingTriggerService,
  PostgresExecutionPersistence,
  PostgresOrderPersistence,
} from "./modules/orders/index.js";
import {
  createEngineHealthHandler,
  EngineRuntime,
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "./modules/runtime/index.js";

const config = loadEngineConfig();
const database = createDatabaseClient({
  databaseUrl: config.database.url,
  pool: { max: 8 },
});
const clock = new SystemClock();
const symbolRegistry = createLaunchSymbolRegistry();
const marketDataProvider =
  config.marketData.provider === "biquote"
    ? new BiQuoteMarketDataProvider({
        hubUrl: config.marketData.biquote.hubUrl,
        registry: symbolRegistry,
        clock,
      })
    : new MockMarketDataProvider();
const staleAfterMillisecondsBySymbol = Object.freeze(
  Object.fromEntries(
    symbolRegistry.entries.map((entry) => [
      entry.canonicalSymbol,
      config.marketData.staleAfterMillisecondsByAssetClass[entry.assetClass],
    ]),
  ),
);
const quoteStore = new QuoteStore({
  canonicalSymbols: symbolRegistry.entries.map((entry) => entry.canonicalSymbol),
  staleAfterMillisecondsBySymbol,
  futureToleranceMilliseconds: config.marketData.futureToleranceMilliseconds,
  maximumSpreadBasisPoints: config.marketData.maximumSpreadBasisPoints,
  maximumJumpBasisPoints: config.marketData.maximumJumpBasisPoints,
});
const marketData = new EngineMarketData({
  provider: marketDataProvider,
  registry: symbolRegistry,
  configuredCanonicalSymbols: config.marketData.symbols,
  quoteStore,
  clock,
  initialRetryMilliseconds: config.marketData.initialRetryMilliseconds,
  maximumRetryMilliseconds: config.marketData.maximumRetryMilliseconds,
  onAcceptedTick: async (quote, capability) => {
    await pendingTriggerService.onAcceptedTick(quote, capability);
    await executionRecovery.recoverAcceptedTick(quote.symbol, capability);
  },
});
const runtime = new EngineRuntime(
  config.instanceId,
  new PostgresEngineHydrationRepository(database),
  new PostgresSingleEngineOwnership(database),
  marketData,
);
const marketExecution = new MarketExecutionService({
  runtime,
  persistence: new PostgresExecutionPersistence(database),
  marketData,
  policy: new InternalExecutionPolicy(marketData, config.execution),
  clock,
  createId: randomUUID,
});
const executionRecovery = new ExecutionRecoveryService({
  runtime,
  executionService: marketExecution,
});
const pendingTriggerService = new PendingTriggerService({
  runtime,
  persistence: new PostgresOrderPersistence(database),
  clock,
});
executionRecovery.start();

const server = createServer(
  createEngineHealthHandler(runtime, {
    serviceName: config.serviceName,
    appVersion: config.appVersion,
  }),
);
let shutdownPromise: Promise<void> | undefined;

function closeServer(): Promise<void> {
  if (!server.listening) return Promise.resolve();
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error === undefined) resolve();
      else reject(error);
    });
  });
}

function shutdown(): Promise<void> {
  shutdownPromise ??= (async () => {
    executionRecovery.stop();
    runtime.beginStopping();
    await closeServer();
    await runtime.stop();
    await database.close();
  })();
  return shutdownPromise;
}

function handleSignal(): void {
  void shutdown().catch(() => {
    process.exitCode = 1;
  });
}

process.once("SIGINT", handleSignal);
process.once("SIGTERM", handleSignal);

server.listen(config.port, () => {
  void runtime.start().catch(() => {
    process.exitCode = 1;
  });
});

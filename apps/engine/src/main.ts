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
import { AcceptedTickPipeline, EngineMarketData, QuoteStore } from "./modules/market-data/index.js";
import {
  ExecutionRecoveryService,
  InternalExecutionPolicy,
  MarketExecutionService,
  OrderService,
  PendingTriggerService,
  PostgresExecutionPersistence,
  PostgresOrderPersistence,
  createEngineTradingIngressHandler,
} from "./modules/orders/index.js";
import {
  createEngineHealthHandler,
  EngineRuntime,
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "./modules/runtime/index.js";
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
  ConfiguredBrokerCalendar,
  DrizzleChallengeRiskPersistence,
  LiveRiskService,
} from "./modules/risk/index.js";
import {
  EngineRealtimeSnapshotSource,
  ApiRealtimeTicketVerifier,
  TraderRealtimeTicketAuthenticator,
  TraderRealtimeBroadcaster,
  TraderRealtimeServer,
} from "./modules/realtime/index.js";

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
    await acceptedTickPipeline.onAcceptedTick(quote, capability);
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
const orderPersistence = new PostgresOrderPersistence(database);
const orderService = new OrderService({
  runtime,
  persistence: orderPersistence,
  marketData,
  symbolRegistry,
  clock,
  createId: randomUUID,
});
const executionRecovery = new ExecutionRecoveryService({
  runtime,
  executionService: marketExecution,
});
const pendingTriggerService = new PendingTriggerService({
  runtime,
  persistence: orderPersistence,
  clock,
});
const challengeRiskPersistence = new DrizzleChallengeRiskPersistence(database);
const liveRiskService = new LiveRiskService({
  runtime,
  marketData,
  brokerCalendar: new ConfiguredBrokerCalendar(config.brokerTimeZone),
  dailyRollover: new ApplyChallengeDailyRollover(challengeRiskPersistence),
  breachClaim: new ClaimChallengeTerminalBreach(challengeRiskPersistence),
  clock,
  createId: randomUUID,
});
executionRecovery.start();

const realtimeSnapshotSource = new EngineRealtimeSnapshotSource(runtime, marketData);
const healthHandler = createEngineHealthHandler(runtime, {
  serviceName: config.serviceName,
  appVersion: config.appVersion,
});
const tradingIngressHandler = createEngineTradingIngressHandler({
  runtime,
  orders: orderService,
  snapshots: realtimeSnapshotSource,
  internalAuthSecret: config.internal.authSecret,
});
const server = createServer((request, response) => {
  if (request.url?.startsWith("/internal/v1/trading/") === true) {
    tradingIngressHandler(request, response);
    return;
  }
  healthHandler(request, response);
});
const realtimeBroadcaster = new TraderRealtimeBroadcaster(realtimeSnapshotSource, {
  maximumBufferedBytes: config.realtime.maximumBufferedBytes,
  maximumCriticalQueueBytes: config.realtime.maximumCriticalQueueBytes,
  maximumCriticalFrames: config.realtime.maximumCriticalFrames,
  maximumLossyFrames: config.realtime.maximumLossyFrames,
});
const realtimeServer = new TraderRealtimeServer({
  server,
  authenticator: new TraderRealtimeTicketAuthenticator(
    new ApiRealtimeTicketVerifier({
      apiBaseUrl: config.internal.apiBaseUrl,
      authSecret: config.internal.authSecret,
      requestTimeoutMilliseconds: config.internal.requestTimeoutMilliseconds,
    }),
    runtime,
  ),
  broadcaster: realtimeBroadcaster,
  symbolRegistry,
  path: config.realtime.path,
  allowedOrigins: config.realtime.allowedOrigins,
  authTimeoutMilliseconds: config.realtime.authTimeoutMilliseconds,
  heartbeatIntervalMilliseconds: config.realtime.heartbeatIntervalMilliseconds,
  maximumInboundBytes: config.realtime.maximumInboundBytes,
});
const acceptedTickPipeline = new AcceptedTickPipeline({
  pendingTriggers: pendingTriggerService,
  executionRecovery,
  liveRisk: liveRiskService,
  realtime: realtimeBroadcaster,
});
realtimeServer.start();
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
    const failures: unknown[] = [];
    for (const operation of [
      () => realtimeServer.stop(),
      () => closeServer(),
      () => runtime.stop(),
      () => database.close(),
    ]) {
      try {
        await operation();
      } catch (error: unknown) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, "Engine shutdown did not complete cleanly");
    }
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
  void runtime.start().catch(async () => {
    process.exitCode = 1;
    try {
      await shutdown();
    } catch {
      process.exitCode = 1;
    }
  });
});

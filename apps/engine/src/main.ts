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
import {
  ApplyChallengeDailyRollover,
  ClaimChallengeTerminalBreach,
  ConfiguredBrokerCalendar,
  DrizzleChallengeRiskPersistence,
  LiveRiskService,
} from "./modules/risk/index.js";
import {
  EngineRealtimeSnapshotSource,
  PostgresTraderRealtimeAuthenticator,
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
const executionRecovery = new ExecutionRecoveryService({
  runtime,
  executionService: marketExecution,
});
const pendingTriggerService = new PendingTriggerService({
  runtime,
  persistence: new PostgresOrderPersistence(database),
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

const server = createServer(
  createEngineHealthHandler(runtime, {
    serviceName: config.serviceName,
    appVersion: config.appVersion,
  }),
);
const realtimeBroadcaster = new TraderRealtimeBroadcaster(
  new EngineRealtimeSnapshotSource(runtime, marketData),
  {
    maximumBufferedBytes: config.realtime.maximumBufferedBytes,
    maximumCriticalQueueBytes: config.realtime.maximumCriticalQueueBytes,
    maximumCriticalFrames: config.realtime.maximumCriticalFrames,
    maximumLossyFrames: config.realtime.maximumLossyFrames,
  },
);
const realtimeServer = new TraderRealtimeServer({
  server,
  authenticator: new PostgresTraderRealtimeAuthenticator(database, runtime, clock, {
    secret: config.auth.trader.secret,
    issuer: config.auth.issuer,
    audience: config.auth.trader.audience,
  }),
  broadcaster: realtimeBroadcaster,
  symbolRegistry,
  path: config.realtime.path,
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

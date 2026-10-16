import { FridayCloseWorker } from "./modules/orders/application/friday-close-worker.js";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { loadEngineConfig } from "@propfirm/config/server";
import {
  instrumentSessionStatus,
  type InstrumentSessionSchedule,
  createDatabaseClient,
  OperationalReporter,
} from "@propfirm/database";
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
  PostgresPositionClosePersistence,
  PositionCloseService,
  PositionProtectionService,
  PostgresOrderPersistence,
  createEngineTradingIngressHandler,
} from "./modules/orders/index.js";
import { ProtectionModificationService } from "./modules/orders/application/protection-modification-service.js";
import { PostgresProtectionModification } from "./modules/orders/infrastructure/postgres-protection-modification.js";
import { AdminBalanceAdjustmentService } from "./modules/orders/application/admin-balance-adjustment-service.js";
import { DrizzleChallengeSettledExecutionMetrics } from "./modules/challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { DrizzleNewsWindowGuard } from "./modules/challenge-rules/infrastructure/drizzle-news-window-guard.js";
import { NewsWindowOnsetService } from "./modules/challenge-rules/application/news-window-onset-service.js";
import {
  createEngineHealthHandler,
  EngineAccountLifecycleService,
  EngineRuntime,
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
} from "./modules/runtime/index.js";
import {
  ApplyChallengeDailyRollover,
  ChallengeBreachRecoveryService,
  ChallengeRuleReevaluationService,
  ClaimChallengeTerminalBreach,
  DrizzleFundedStaticRiskPersistence,
  DrizzleChallengeRiskPersistence,
  UtcEvaluationCalendar,
  LiveRiskService,
  DailyRiskRecoveryRequiredError,
  DrizzleCompetitionRiskPersistence,
} from "./modules/risk/index.js";
import { CompetitionExecutionWorker } from "./modules/competitions/index.js";
import { PostgresUtcRiskBoundary } from "./modules/risk/infrastructure/postgres-utc-risk-boundary.js";
import {
  EngineRealtimeSnapshotSource,
  ApiRealtimeTicketVerifier,
  TraderRealtimeTicketAuthenticator,
  TraderRealtimeBroadcaster,
  TraderRealtimeServer,
  createRealtimeRevocationHandler,
} from "./modules/realtime/index.js";

const config = loadEngineConfig();
const database = createDatabaseClient({
  databaseUrl: config.database.url,
  pool: { max: config.database.poolMax },
});
const clock = new SystemClock();
const utcRiskBoundary: PostgresUtcRiskBoundary = new PostgresUtcRiskBoundary(
  database,
  (): boolean => runtime.ownsRecoveryAuthority,
  config.utcRiskRecoveryConcurrency,
);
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
const scheduleWarnings = new Map<string, string>();
const marketData = new EngineMarketData({
  provider: marketDataProvider,
  registry: symbolRegistry,
  configuredCanonicalSymbols: config.marketData.symbols,
  quoteStore,
  clock,
  initialRetryMilliseconds: config.marketData.initialRetryMilliseconds,
  maximumRetryMilliseconds: config.marketData.maximumRetryMilliseconds,
  verifiedOpenSymbols: async () => {
    const schedules = await database.query<{
      symbol: string;
      document: InstrumentSessionSchedule;
      at: Date;
      conflicting: boolean;
    }>(
      "WITH newest AS (SELECT DISTINCT ON(symbol) * FROM instrument_session_schedules ORDER BY symbol,verified_at DESC,id DESC) SELECT n.symbol,n.document,public.pipzora_risk_now() AS at, EXISTS(SELECT 1 FROM instrument_session_schedules s WHERE s.symbol=n.symbol AND s.verified_at=n.verified_at AND s.document<>n.document) AS conflicting FROM newest n",
      [],
    );
    const open: string[] = [];
    for (const symbol of config.marketData.symbols) {
      const row = schedules.rows.find((row) => row.symbol === symbol);
      const status = instrumentSessionStatus(row?.document ?? null, row?.at ?? clock.now());
      const warning = row?.conflicting
        ? "MARKET_SCHEDULE_CONFLICT"
        : !row
          ? "MARKET_SCHEDULE_UNAVAILABLE"
          : !["MARKET_OPEN", "MARKET_CLOSED", "FRIDAY_CUTOFF", "TRADING_WEEKEND_CLOSED"].includes(
                status.code,
              )
            ? status.code
            : Date.parse(row.document.validUntil) - row.at.getTime() < 86400000
              ? "EXPIRES_WITHIN_24H"
              : "";
      if (warning && scheduleWarnings.get(symbol) !== warning)
        console.warn(
          JSON.stringify({ event: "INSTRUMENT_SCHEDULE_WARNING", symbol, code: warning }),
        );
      if (warning) scheduleWarnings.set(symbol, warning);
      else scheduleWarnings.delete(symbol);
      if (row && !row.conflicting && row.symbol === row.document.symbol && status.executable)
        open.push(row.symbol);
    }
    return open;
  },
  onAcceptedTick: async (quote, capability) => {
    if (await utcRiskBoundary.recordAcceptedBoundaryQuote(quote))
      await runtime.reconcileBoundaryQuoteConflict();
    await acceptedTickPipeline.onAcceptedTick(quote, capability);
  },
});
const hydrationRepository = new PostgresEngineHydrationRepository(database);
const runtime: EngineRuntime = new EngineRuntime(
  config.instanceId,
  hydrationRepository,
  new PostgresSingleEngineOwnership(database),
  marketData,
  clock,
  utcRiskBoundary,
);
const newsWindow = new DrizzleNewsWindowGuard(database);
const marketExecution = new MarketExecutionService({
  runtime,
  persistence: new PostgresExecutionPersistence(database),
  marketData,
  policy: new InternalExecutionPolicy(marketData, config.execution),
  clock,
  createId: randomUUID,
  newsWindow,
});
const orderPersistence = new PostgresOrderPersistence(database);
const orderService = new OrderService({
  runtime,
  persistence: orderPersistence,
  marketData,
  symbolRegistry,
  clock,
  createId: randomUUID,
  newsWindow,
});
const executionRecovery = new ExecutionRecoveryService({
  runtime,
  executionService: marketExecution,
});
const pendingTriggerService = new PendingTriggerService({
  marketData,
  runtime,
  persistence: orderPersistence,
  clock,
  newsWindow,
});
const challengeRiskPersistence = new DrizzleChallengeRiskPersistence(database);
const brokerCalendar = new UtcEvaluationCalendar();
const competitionRisk = new DrizzleCompetitionRiskPersistence(database);
const fundedRiskPersistence = new DrizzleFundedStaticRiskPersistence(database);
const liveRiskService = new LiveRiskService({
  runtime,
  marketData,
  brokerCalendar,
  dailyRollover: new ApplyChallengeDailyRollover(challengeRiskPersistence),
  breachClaim: new ClaimChallengeTerminalBreach(challengeRiskPersistence),
  fundedBreachClaim: fundedRiskPersistence,
  competitionRisk,
  clock,
  createId: randomUUID,
});
const positionCloseService = new PositionCloseService(
  runtime,
  marketData,
  liveRiskService,
  new PostgresPositionClosePersistence(
    database,
    new DrizzleChallengeSettledExecutionMetrics(database, brokerCalendar),
  ),
  config.execution,
);
const fridayCloseWorker = new FridayCloseWorker(database, runtime, positionCloseService);
fridayCloseWorker.start();
const positionProtectionService = new PositionProtectionService(runtime, positionCloseService);
const newsWindowOnset = new NewsWindowOnsetService(
  database,
  runtime,
  positionCloseService,
  orderPersistence,
);
const ruleReevaluation = new ChallengeRuleReevaluationService(
  database,
  runtime,
  liveRiskService,
  clock,
);
const breachRecovery = new ChallengeBreachRecoveryService(
  runtime,
  challengeRiskPersistence,
  orderPersistence,
  positionCloseService,
  clock,
);
const fundedBreachRecovery = new ChallengeBreachRecoveryService(
  runtime,
  fundedRiskPersistence,
  orderPersistence,
  positionCloseService,
  clock,
);
const accountLifecycle = new EngineAccountLifecycleService(
  database,
  runtime,
  hydrationRepository,
  clock,
);
const competitionExecution = new CompetitionExecutionWorker(
  database,
  runtime,
  hydrationRepository,
  orderPersistence,
  positionCloseService,
  brokerCalendar,
  clock,
  config.instanceId,
);
executionRecovery.start();
newsWindowOnset.start();
ruleReevaluation.start();
breachRecovery.start();
fundedBreachRecovery.start();
accountLifecycle.start();
competitionExecution.start();

const operationalReporter = new OperationalReporter(database, "engine", () => ({
  ready: runtime.status().ready,
  phase: runtime.status().phase,
  ownsRecoveryAuthority: runtime.ownsRecoveryAuthority,
  marketData: marketData.status().statistics,
  providerState: marketData.status().provider.connectionState,
  providerStatistics: marketData.status().provider.statistics,
  feedDiagnostics: marketData.status().feedDiagnostics,
  utcRecovery: utcRiskBoundary.diagnostics,
}));
operationalReporter.start();
const realtimeSnapshotSource = new EngineRealtimeSnapshotSource(runtime, marketData);
const healthHandler = createEngineHealthHandler(runtime, {
  serviceName: config.serviceName,
  appVersion: config.appVersion,
});
const tradingIngressHandler = createEngineTradingIngressHandler({
  runtime,
  orders: orderService,
  positions: positionCloseService,
  protection: new ProtectionModificationService(
    runtime,
    marketData,
    new PostgresProtectionModification(database),
  ),
  balanceAdjustments: new AdminBalanceAdjustmentService(database, runtime, marketData),
  snapshots: realtimeSnapshotSource,
  internalAuthSecret: config.internal.authSecret,
});
const server = createServer((request, response) => {
  if (request.url?.startsWith("/internal/v1/realtime/") === true) {
    realtimeRevocationHandler(request, response);
    return;
  }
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
const realtimeRevocationHandler = createRealtimeRevocationHandler(
  realtimeServer,
  config.internal.authSecret,
);
const acceptedTickPipeline = new AcceptedTickPipeline({
  pendingTriggers: pendingTriggerService,
  executionRecovery,
  positionProtection: positionProtectionService,
  liveRisk: liveRiskService,
  realtime: realtimeBroadcaster,
});
realtimeServer.start();
let shutdownPromise: Promise<void> | undefined;
let dailyBoundaryTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleDailyBoundary(): void {
  dailyBoundaryTimer = setTimeout(() => {
    const now = clock.now();
    const boundary = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1),
    );
    const status = runtime.status();
    const required =
      boundary.getTime() - now.getTime() <= 120_000 ||
      status.phase === "RECONCILIATION_FAILED" ||
      status.reconciliationIssues.length > 0;
    const operation = required ? runtime.reconcileDailyBoundary() : Promise.resolve(status);
    void operation
      .catch((error: unknown) => {
        reportDailyRiskBlock(error);
        console.error(
          JSON.stringify({
            event: "UTC_RISK_BOUNDARY_RETRY_REQUIRED",
            reason: error instanceof Error ? error.message : "DATABASE_FAILURE",
          }),
        );
      })
      .finally(() => {
        if (shutdownPromise === undefined) scheduleDailyBoundary();
      });
  }, 5_000);
}

function reportDailyRiskBlock(error?: unknown): void {
  const issues = runtime
    .status()
    .reconciliationIssues.filter(
      (issue) =>
        issue.code === "DAILY_RISK_RECOVERY_REQUIRED" ||
        issue.code === "DAILY_RISK_STATE_MISSING" ||
        issue.code === "DAILY_RISK_HISTORY_UNPROVEN",
    );
  if (error instanceof DailyRiskRecoveryRequiredError) issues.push(error.diagnostic);
  if (issues.length > 0) {
    console.error(JSON.stringify({ event: "DAILY_RISK_RECOVERY_BLOCKED", issues }));
  }
}

scheduleDailyBoundary();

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
    if (dailyBoundaryTimer !== undefined) clearTimeout(dailyBoundaryTimer);
    await operationalReporter.stop();
    await newsWindowOnset.stop();
    ruleReevaluation.stop();
    breachRecovery.stop();
    fundedBreachRecovery.stop();
    accountLifecycle.stop();
    competitionExecution.stop();
    executionRecovery.stop();
    await fridayCloseWorker.stop();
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
  void runtime
    .start()
    .then(() => reportDailyRiskBlock())
    .catch(async () => {
      process.exitCode = 1;
      try {
        await shutdown();
      } catch {
        process.exitCode = 1;
      }
    });
});

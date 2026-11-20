// R-02: first import, so the crash handlers exist before configuration or any other module loads.
import "./crash-handlers.js";
import { FridayCloseWorker } from "./modules/orders/application/friday-close-worker.js";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { loadEngineConfig } from "@propfirm/config/server";
import {
  instrumentSessionStatus,
  type InstrumentSessionSchedule,
  createDatabaseClient,
  OperationalReporter,
  databaseOperationalMetrics,
  assertAuthorityLive,
  registerTransactionFence,
} from "@propfirm/database";
import {
  BiQuoteMarketDataProvider,
  createLaunchSymbolRegistry,
  MockMarketDataProvider,
} from "@propfirm/providers";
import { SystemClock } from "@propfirm/shared/time";
import {
  configureCrashFlushTimeout,
  createMetricsRegistry,
  flushErrorReports,
  initErrorReporting,
  reportError,
  startInternalListener,
} from "@propfirm/shared/observability/node";
import { createBreachLatencyRecorder, registerEngineMetrics } from "./engine-metrics.js";
import {
  AcceptedTickPipeline,
  createHarnessTickIngestHandler,
  EngineMarketData,
  QuoteStore,
} from "./modules/market-data/index.js";
import {
  AccountLifecycleRecoveryService,
  ExecutionRecoveryService,
  InternalExecutionPolicy,
  MarketExecutionService,
  OrderService,
  PendingTriggerService,
  PostgresAccountLifecycleRecoveryPersistence,
  PostgresExecutionPersistence,
  PostgresPositionClosePersistence,
  PositionCloseService,
  PositionProtectionService,
  PostgresOrderPersistence,
  createEngineTradingIngressHandler,
} from "./modules/orders/index.js";
import { ProtectionModificationService } from "./modules/orders/application/protection-modification-service.js";
import { StaleAcceptedOrderRejectionService } from "./modules/orders/application/stale-accepted-order-rejection-service.js";
import { PostgresStaleAcceptedOrderRejection } from "./modules/orders/infrastructure/postgres-stale-accepted-order-rejection.js";
import { PostgresProtectionModification } from "./modules/orders/infrastructure/postgres-protection-modification.js";
import { PostgresProtectionTriggerPersistence } from "./modules/orders/infrastructure/postgres-protection-trigger-persistence.js";
import { AdminBalanceAdjustmentService } from "./modules/orders/application/admin-balance-adjustment-service.js";
import { DrizzleChallengeSettledExecutionMetrics } from "./modules/challenge-rules/infrastructure/drizzle-settled-execution-metrics.js";
import { DrizzleNewsWindowGuard } from "./modules/challenge-rules/infrastructure/drizzle-news-window-guard.js";
import { NewsWindowOnsetService } from "./modules/challenge-rules/application/news-window-onset-service.js";
import {
  createEngineHealthHandler,
  EngineAccountLifecycleService,
  EngineProcessSupervisor,
  EngineRuntime,
  PostgresEngineHydrationRepository,
  PostgresSingleEngineOwnership,
  resolveEngineSupervisionSettings,
  selectDailyBoundaryWork,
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
import { PostgresEquityWitnessPersistence } from "./modules/risk/infrastructure/postgres-equity-witness-persistence.js";
import { PostgresRiskObligationPersistence } from "./modules/risk/infrastructure/postgres-risk-obligation-persistence.js";
import { PostgresAccountRiskHoldPersistence } from "./modules/risk/infrastructure/postgres-account-risk-hold-persistence.js";
import { PostgresRiskContinuityPersistence } from "./modules/risk/infrastructure/postgres-risk-continuity-persistence.js";
import { EngineRiskContinuity } from "./modules/risk/application/risk-continuity-service.js";
import { engineTenureFence } from "./modules/runtime/infrastructure/postgres-engine-tenure-fence.js";
import {
  EngineRealtimeSnapshotSource,
  ApiRealtimeTicketVerifier,
  TraderRealtimeTicketAuthenticator,
  TraderRealtimeBroadcaster,
  TraderRealtimeServer,
  createRealtimeRevocationHandler,
} from "./modules/realtime/index.js";

const config = loadEngineConfig();
configureCrashFlushTimeout(config.observability.crashFlushTimeoutMilliseconds);
// O-01: error tracking is off (no SDK load, no network) unless SENTRY_DSN is set.
await initErrorReporting({
  dsn: config.observability.sentryDsn ?? undefined,
  release: config.observability.release,
  environment: config.observability.environment,
  service: "engine",
});
const database = createDatabaseClient({
  databaseUrl: config.database.url,
  // Phase 9 R1 H1: a stable name so the cutover session fence can see this pool.
  pool: { max: config.database.poolMax, application_name: "prop-venturas-engine" },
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
      "WITH newest AS (SELECT DISTINCT ON(symbol) * FROM instrument_session_schedules ORDER BY symbol,verified_at DESC,id DESC) SELECT n.symbol,n.document,public.prop_venturas_risk_now() AS at, EXISTS(SELECT 1 FROM instrument_session_schedules s WHERE s.symbol=n.symbol AND s.verified_at=n.verified_at AND s.document<>n.document) AS conflicting FROM newest n",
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
  // The whole accepted-tick path is one continuity observation: if any part of it fails, some
  // account's risk for that quote may be unaccounted for and the tenure cannot close clean.
  onAcceptedTick: (quote, capability) =>
    riskContinuity.track(async () => {
      if (await utcRiskBoundary.recordAcceptedBoundaryQuote(quote))
        await runtime.reconcileBoundaryQuoteConflict();
      await acceptedTickPipeline.onAcceptedTick(quote, capability);
    }),
});
const hydrationRepository = new PostgresEngineHydrationRepository(database);
// R-01 (b): ONE Engine under `restart: unless-stopped`. The supervisor turns every state in
// which this process can never own the Engine again into a bounded graceful stop and exit 1.
const supervision = resolveEngineSupervisionSettings();
// Phase 9: the Engine owns the advisory lock only while the database is LIVE at the rolling owner
// generation (checked before the lock and on every 15 s heartbeat; a mismatch is ownership loss).
const ownership = new PostgresSingleEngineOwnership(database, undefined, undefined, {
  generationGate: () => assertAuthorityLive(database),
});
const runtime: EngineRuntime = new EngineRuntime(
  config.instanceId,
  hydrationRepository,
  ownership,
  marketData,
  clock,
  utcRiskBoundary,
  {
    ownershipAcquire: {
      windowMilliseconds: supervision.ownershipAcquireWindowMilliseconds,
      initialBackoffMilliseconds: supervision.ownershipAcquireInitialBackoffMilliseconds,
      maxBackoffMilliseconds: supervision.ownershipAcquireMaxBackoffMilliseconds,
    },
  },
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
  // PF-07: a new order waits for an in-flight accepted tick instead of being refused; bounded
  // well inside the API's internal request timeout (the same INTERNAL_REQUEST_TIMEOUT_MS).
  admissionWaitMilliseconds: Math.min(
    1_000,
    Math.floor(config.internal.requestTimeoutMilliseconds / 2),
  ),
});
// D-69: an ACCEPTED market order that outlived an Engine restart by more than 30 s is rejected
// (trader-visible code on the order) instead of filling at the first post-restart quote.
const staleAcceptedOrders = new StaleAcceptedOrderRejectionService({
  runtime,
  persistence: new PostgresStaleAcceptedOrderRejection(database),
  clock,
  onRejected: (event) =>
    console.error(
      JSON.stringify({ event: "STALE_ACCEPTED_ORDER_REJECTED", service: "engine", ...event }),
    ),
});
const executionRecovery = new ExecutionRecoveryService({
  runtime,
  executionService: marketExecution,
  staleOrders: staleAcceptedOrders,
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
// O-01 / FI-03: the metrics registry exists before the risk services so they can record into it.
const metricsRegistry = createMetricsRegistry("engine");
const breachLatency = createBreachLatencyRecorder(metricsRegistry);
const liveRiskService: LiveRiskService = new LiveRiskService({
  runtime,
  marketData,
  brokerCalendar,
  dailyRollover: new ApplyChallengeDailyRollover(challengeRiskPersistence),
  breachClaim: new ClaimChallengeTerminalBreach(challengeRiskPersistence),
  fundedBreachClaim: fundedRiskPersistence,
  competitionRisk,
  clock,
  createId: randomUUID,
  obligations: new PostgresRiskObligationPersistence(database),
  holds: new PostgresAccountRiskHoldPersistence(database),
  equityWitness: new PostgresEquityWitnessPersistence(database),
  quoteExpiresAt: (quote) => marketData.quoteExpiresAt(quote),
  onBreachLatency: (sample) => breachLatency.record(sample),
});
// CTO-PV1-004: the tenure's durable continuity epoch opens before hydration or market data, and
// any predecessor interval not proven complete holds every potentially affected account first.
const riskContinuity: EngineRiskContinuity = new EngineRiskContinuity({
  persistence: new PostgresRiskContinuityPersistence(database),
  proof: liveRiskService,
  clock,
  engineInstanceId: config.instanceId,
  createId: randomUUID,
  authority: () => runtime.ownsRecoveryAuthority,
  onAuthorityLost: () => runtime.beginStopping(),
});
runtime.useRiskContinuity(riskContinuity);
// ENG-FENCE: every Engine transaction runs only while this tenure's epoch is still OPEN, so a
// write that outlives a lost tenure is refused instead of committing after the successor
// hydrated. Inert until open() succeeds (the epoch id is null before that and during a re-open).
registerTransactionFence(
  database.pool,
  engineTenureFence(() => riskContinuity.epochId),
);
// Stored breach candidates load before admission and fence version-changing commands until
// claimed; claiming them is mandatory recovery that gates every pass into READY.
runtime.useAccountRiskFence(liveRiskService);
runtime.registerRecoveryParticipant(liveRiskService);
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
const positionProtectionService = new PositionProtectionService(
  runtime,
  positionCloseService,
  new PostgresProtectionTriggerPersistence(database),
  { quotes: marketData, clock },
);
// Unresolved SL/TP obligations load before market data or commands are admitted; settling them
// or verifying each one's owner is mandatory recovery that gates every pass into READY.
runtime.registerRecoveryParticipant(positionProtectionService);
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
  undefined,
  (sample) => breachLatency.recordLiquidation(sample),
);
const fundedBreachRecovery = new ChallengeBreachRecoveryService(
  runtime,
  fundedRiskPersistence,
  orderPersistence,
  positionCloseService,
  clock,
  undefined,
  (sample) => breachLatency.recordLiquidation(sample),
);
// PV-ROLLING-MODEL-002 Phase 4: durable cancellation and liquidation of expired, qualified and
// terminated accounts. On an empty intent table a tick is one indexed read. It is not a
// mandatory-recovery participant, so a closed market never keeps the Engine non-ready.
const accountLifecycleRecovery = new AccountLifecycleRecoveryService({
  runtime,
  persistence: new PostgresAccountLifecycleRecoveryPersistence(database),
  positions: positionCloseService,
  clock,
  ownerId: config.instanceId,
  onEvent: (event) =>
    console.error(
      JSON.stringify({ event: "ACCOUNT_LIFECYCLE_RECOVERY", service: "engine", ...event }),
    ),
});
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
accountLifecycleRecovery.start();
accountLifecycle.start();
competitionExecution.start();

const operationalReporter = new OperationalReporter(database, "engine", () => ({
  // `ready` is authoritative command service with mandatory recovery complete; trading
  // admission and every other dimension are reported separately in `readiness`.
  ready: runtime.status().ready,
  phase: runtime.status().phase,
  readiness: runtime.readiness(),
  recovery: runtime.recoveryStatus(),
  ownsRecoveryAuthority: runtime.ownsRecoveryAuthority,
  marketData: marketData.status().statistics,
  providerState: marketData.status().provider.connectionState,
  providerStatistics: marketData.status().provider.statistics,
  feedDiagnostics: marketData.status().feedDiagnostics,
  utcRecovery: utcRiskBoundary.diagnostics,
  protection: positionProtectionService.statistics(),
  risk: liveRiskService.statistics(),
  riskContinuity: riskContinuity.status(),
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
// Test-only tick replay; config refuses the flag outside local/test or without the mock provider.
const harnessTickIngestHandler =
  config.marketData.harnessIngest && marketDataProvider instanceof MockMarketDataProvider
    ? createHarnessTickIngestHandler(marketDataProvider, config.internal.authSecret, () =>
        clock.now(),
      )
    : undefined;
const server = createServer((request, response) => {
  if (
    harnessTickIngestHandler !== undefined &&
    request.url?.startsWith("/internal/v1/harness/") === true
  ) {
    harnessTickIngestHandler(request, response);
    return;
  }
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
// O-01: internal-only Prometheus listener on its own port (never published, never proxied).
registerEngineMetrics(metricsRegistry, {
  runtime,
  marketData,
  realtimeServer,
  poolStatistics: () => databaseOperationalMetrics(database.pool).pool,
});
// Observability must never take the Engine down: if the port cannot bind, log, report, continue.
const metricsListener = await startInternalListener({
  registry: metricsRegistry,
  port: config.metricsPort,
}).catch((error: unknown) => {
  reportError(error, { event: "metrics_listener_failed" });
  console.error(
    JSON.stringify({
      event: "metrics_listener_failed",
      service: "engine",
      port: config.metricsPort,
    }),
  );
  return undefined;
});
let shutdownPromise: Promise<void> | undefined;
let dailyBoundaryTimer: ReturnType<typeof setTimeout> | undefined;
let holdReconciliation: Promise<unknown> | undefined;

/** Lifts holds resolved by an authorized reviewer and applies deterministic late claims. */
function reconcileRiskHolds(): void {
  const phase = runtime.status().phase;
  if (
    holdReconciliation !== undefined ||
    (phase !== "READY" && phase !== "WAITING_FOR_MARKET_DATA")
  )
    return;
  holdReconciliation = liveRiskService
    .reconcileHolds()
    .catch((error: unknown) => {
      reportError(error, { event: "RISK_HOLD_RECONCILIATION_FAILED" });
      console.error(
        JSON.stringify({
          event: "RISK_HOLD_RECONCILIATION_FAILED",
          reason: error instanceof Error ? error.name : "UNKNOWN_FAILURE",
        }),
      );
    })
    .finally(() => {
      holdReconciliation = undefined;
    });
}

function scheduleDailyBoundary(): void {
  dailyBoundaryTimer = setTimeout(() => {
    const now = clock.now();
    const status = runtime.status();
    // Mandatory recovery retries on its own backoff even when no probe or tick arrives.
    if (status.phase === "RECOVERY_FAILED") void runtime.refreshReadiness().catch(() => undefined);
    reconcileRiskHolds();
    // R-07: quarantined accounts are re-checked one by one; only the UTC boundary, a failed
    // pass or a missing full pass for today runs the Engine-wide pass.
    const work = selectDailyBoundaryWork({
      now,
      phase: status.phase,
      issueCount: status.reconciliationIssues.length,
      lastFullPassDay: runtime.lastFullPassDay,
    });
    const operation: Promise<unknown> =
      work === "FULL"
        ? runtime.reconcileDailyBoundary()
        : work === "ACCOUNTS"
          ? runtime.reconcileAccountIssues()
          : Promise.resolve();
    void operation
      .catch((error: unknown) => {
        reportDailyRiskBlock(error);
        console.error(
          JSON.stringify({
            event: "UTC_RISK_BOUNDARY_RETRY_REQUIRED",
            work,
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
    await accountLifecycleRecovery.stop();
    accountLifecycle.stop();
    competitionExecution.stop();
    executionRecovery.stop();
    await fridayCloseWorker.stop();
    await holdReconciliation;
    runtime.beginStopping();
    const failures: unknown[] = [];
    // Ownership is still held: one last attempt to secure risk evidence a failed capture left
    // only in memory. Anything still unsecured is reported in full and fails the exit status.
    try {
      const unsecured = await liveRiskService.secureUnpersistedEvidence();
      if (unsecured.length > 0)
        failures.push(new Error(`Unsecured risk breach evidence: ${unsecured.join(",")}`));
    } catch (error: unknown) {
      failures.push(error);
    }
    for (const operation of [
      () => realtimeServer.stop(),
      () => closeServer(),
      () => metricsListener?.close() ?? Promise.resolve(),
      () => runtime.stop(),
      () => database.close(),
      () => flushErrorReports(config.observability.crashFlushTimeoutMilliseconds),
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

const supervisor = new EngineProcessSupervisor(
  {
    phase: () => runtime.status().phase,
    shutdown,
    exit: (code) => process.exit(code),
    log: (event) => {
      if (event.event === "ENGINE_EXIT_REQUESTED")
        reportError(new Error(`Engine exit requested: ${event.reason}`), {
          event: event.event,
          reason: event.reason,
          phase: event.phase,
        });
      console.error(JSON.stringify({ ...event, service: "engine" }));
    },
  },
  supervision,
);
// Runs after the runtime's own loss handler (admission already closed, phase STOPPING).
ownership.onLoss((error) => supervisor.ownershipLost(error));

function handleSignal(): void {
  supervisor.signalReceived();
  void shutdown().catch(() => {
    process.exitCode = 1;
  });
}

process.once("SIGINT", handleSignal);
process.once("SIGTERM", handleSignal);

server.listen(config.port, () => {
  supervisor.armBootDeadline();
  void runtime
    .start()
    .then((status) => {
      supervisor.bootSettled(status.phase);
      reportDailyRiskBlock();
    })
    .catch(async (error: unknown) => {
      process.exitCode = 1;
      // The failed start is handled here; the boot deadline must not keep the process alive.
      supervisor.bootSettled("FAILED");
      reportError(error, { event: "ENGINE_RUNTIME_START_FAILED" });
      try {
        await shutdown();
      } catch {
        process.exitCode = 1;
      }
    });
});

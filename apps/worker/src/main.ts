// R-02: first import, so the crash handlers exist before configuration or any other module loads.
import "./crash-handlers.js";
import { FridaySessionWorker } from "./friday-session-worker.js";
import { loadWorkerConfig } from "@propfirm/config/server";
import {
  OperationalReporter,
  assertAuthorityLive,
  createDatabaseClient,
  databaseOperationalMetrics,
  recordWorkerHeartbeat,
} from "@propfirm/database";
import { randomUUID } from "node:crypto";
import {
  configureCrashFlushTimeout,
  createMetricsRegistry,
  flushErrorReports,
  initErrorReporting,
  registerPoolMetrics,
  startInternalListener,
} from "@propfirm/shared/observability/node";
import { HttpCompetitionRewardApiClient } from "./competition-reward-api.client.js";
import { CompetitionWorker } from "./competition-worker.js";
import { AccountLifecycleWorker } from "./account-lifecycle-worker.js";
import { HttpAccountLifecycleApiClient } from "./account-lifecycle-api.client.js";
import {
  AUTHORITY_GENERATION_MISMATCH,
  requireAuthorityLive,
  startAuthorityWatchdog,
} from "./authority-generation-gate.js";
import { AuthEmailWorker } from "./auth-email-worker.js";
import { PaymentReconciliationWorker } from "./payment-reconciliation-worker.js";
import {
  FRAUD_DETECTION_INTERVAL_MILLISECONDS,
  FRAUD_IDENTITY_SCAN_TIMEOUT_MILLISECONDS,
  FraudDetectionWorker,
} from "./fraud-detection-worker.js";
import { PayoutReconciliationWorker } from "./payout-reconciliation-worker.js";
import { PrivacyWorker } from "./privacy-worker.js";
import { ChallengeCompletionWorker } from "./challenge-completion-worker.js";
import { HttpChallengeCompletionApiClient } from "./challenge-completion-api.client.js";
import {
  WORKER_HEARTBEAT_NAME,
  createWorkerHealthRoute,
  postgresHeartbeatAgeReader,
} from "./health.js";
import { InstanceHeartbeat } from "./instance-heartbeat.js";
import { LoopHealth, registerLoopHealthGauges, startLoop } from "./loop-health.js";
import { shutdownWorker } from "./shutdown.js";

const config = loadWorkerConfig();
// R-09: one id per replica, and one registry the job loops report to; /health serves both.
const instanceId = `worker-${randomUUID()}`;
const loopHealth = new LoopHealth();
const requestTimeout = config.internal.requestTimeoutMilliseconds;
configureCrashFlushTimeout(config.observability.crashFlushTimeoutMilliseconds);
// O-01: error tracking is off (no SDK load, no network) unless SENTRY_DSN is set.
await initErrorReporting({
  dsn: config.observability.sentryDsn ?? undefined,
  release: config.observability.release,
  environment: config.observability.environment,
  service: "worker",
});
const database = createDatabaseClient({
  databaseUrl: config.database.url,
  // Phase 9 R1 H1: a stable name so the cutover session fence can see this pool.
  pool: { max: config.database.poolMax, application_name: "prop-venturas-worker" },
});
// R-05: /health reads the heartbeat through its own one-connection pool with short timeouts, so
// a probe never queues behind (or starves) the jobs on the working pool.
const healthDatabase = createDatabaseClient({
  databaseUrl: config.database.url,
  pool: {
    max: 1,
    connectionTimeoutMillis: 1_000,
    idleTimeoutMillis: 10_000,
    statement_timeout: 1_500,
    query_timeout: 1_500,
    application_name: "prop-venturas-worker-health",
  },
});
// Phase 9: the Worker runs only against the LIVE rolling owner generation. The gate comes before
// the first heartbeat and before every worker start; a mismatch exits 1 and runs nothing.
await requireAuthorityLive({
  assertLive: () => assertAuthorityLive(database),
  onFailure: (reason) => {
    console.error(AUTHORITY_GENERATION_MISMATCH, reason);
    process.exitCode = 1;
    void flushErrorReports(config.observability.crashFlushTimeoutMilliseconds).finally(() =>
      process.exit(1),
    );
  },
});
const operationalReporter = new OperationalReporter(database, "worker");
// The first heartbeat is written now rather than after the reporter's first 15 s interval, so
// /health is healthy as soon as the listener is up.
await recordWorkerHeartbeat(database, WORKER_HEARTBEAT_NAME, "PROCESSING");
operationalReporter.start();
const instanceHeartbeat = new InstanceHeartbeat({
  database,
  instanceId,
  readLoops: () => loopHealth.snapshot(),
});
instanceHeartbeat.start();
// MANUAL-NEWS-001: calendar publication belongs exclusively to Admin.
// Phase 9: the account lifecycle (inactivity and unpaid-expiry terminals) is owned by the API
// sweep; the legacy funded 30-day inactivity worker is retired and no longer started.
const accountLifecycle = startLoop(loopHealth, {
  name: "account-lifecycle",
  intervalMilliseconds: 60_000,
  graceMilliseconds: requestTimeout * 5,
  worker: new AccountLifecycleWorker(
    new HttpAccountLifecycleApiClient(
      config.internal.apiBaseUrl,
      config.internal.authSecret,
      config.internal.requestTimeoutMilliseconds,
    ),
  ),
});
const competitions = startLoop(loopHealth, {
  name: "competitions",
  intervalMilliseconds: 1_000,
  // One run can make up to 25 API calls (operation limit), each bounded by the request timeout.
  graceMilliseconds: requestTimeout * 25,
  worker: new CompetitionWorker(
    database,
    new HttpCompetitionRewardApiClient(
      config.internal.apiBaseUrl,
      config.internal.authSecret,
      config.internal.requestTimeoutMilliseconds,
    ),
  ),
});
const authEmail = startLoop(loopHealth, {
  name: "auth-email",
  intervalMilliseconds: 5_000,
  // One run sends up to 25 emails, each bounded by the auth email request timeout.
  graceMilliseconds: config.authEmail.requestTimeoutMilliseconds * 25,
  worker: new AuthEmailWorker(database, config.authEmail),
});
const paymentReconciliation = startLoop(loopHealth, {
  name: "payment-reconciliation",
  intervalMilliseconds: config.paymentReconciliation.intervalMilliseconds,
  graceMilliseconds: config.paymentReconciliation.requestTimeoutMilliseconds,
  worker: new PaymentReconciliationWorker(
    config.internal.apiBaseUrl,
    config.internal.authSecret,
    // XR1-M3: the reconcile endpoint makes sequential provider calls, so it gets its own deadline.
    config.paymentReconciliation.requestTimeoutMilliseconds,
    config.paymentReconciliation.intervalMilliseconds,
  ),
});
// F-01/F-02: identity linkage (through the API, which holds the decryption keys) and trade
// correlation; flags hold payouts through the release gate, nothing here moves money.
const fraudDetection = startLoop(loopHealth, {
  name: "fraud-detection",
  intervalMilliseconds: FRAUD_DETECTION_INTERVAL_MILLISECONDS,
  graceMilliseconds: Math.max(requestTimeout, FRAUD_IDENTITY_SCAN_TIMEOUT_MILLISECONDS) * 2,
  worker: new FraudDetectionWorker(
    database,
    config.internal.apiBaseUrl,
    config.internal.authSecret,
    Math.max(config.internal.requestTimeoutMilliseconds, FRAUD_IDENTITY_SCAN_TIMEOUT_MILLISECONDS),
  ),
});
const payoutReconciliation = startLoop(loopHealth, {
  name: "payout-reconciliation",
  intervalMilliseconds: config.payoutReconciliation.intervalMilliseconds,
  graceMilliseconds: requestTimeout,
  worker: new PayoutReconciliationWorker(
    config.internal.apiBaseUrl,
    config.internal.authSecret,
    config.internal.requestTimeoutMilliseconds,
    config.payoutReconciliation.intervalMilliseconds,
  ),
});
const privacyJobs = startLoop(loopHealth, {
  name: "privacy-jobs",
  intervalMilliseconds: config.privacyJobs.intervalMilliseconds,
  graceMilliseconds: requestTimeout,
  worker: new PrivacyWorker(
    config.internal.apiBaseUrl,
    config.internal.authSecret,
    config.internal.requestTimeoutMilliseconds,
    config.privacyJobs.intervalMilliseconds,
  ),
});
const challengeCompletion = startLoop(loopHealth, {
  name: "challenge-completion",
  intervalMilliseconds: 1_000,
  graceMilliseconds: requestTimeout * 25,
  worker: new ChallengeCompletionWorker(
    database,
    new HttpChallengeCompletionApiClient(
      config.internal.apiBaseUrl,
      config.internal.authSecret,
      config.internal.requestTimeoutMilliseconds,
    ),
  ),
});

const fridaySessions = startLoop(loopHealth, {
  name: "friday-sessions",
  intervalMilliseconds: 5_000,
  worker: new FridaySessionWorker(database),
});
const keepAlive = setInterval(() => undefined, 60_000);

// Internal-only listener for the container health check and Prometheus: published nowhere,
// proxied by nothing (compose keeps it on the internal network).
const registry = createMetricsRegistry("worker");
registerLoopHealthGauges(registry, loopHealth);
registerPoolMetrics(registry, {
  main: () => databaseOperationalMetrics(database.pool).pool,
  health: () => databaseOperationalMetrics(healthDatabase.pool).pool,
});
let authorityFailure = false;
const authorityGate = startAuthorityWatchdog({
  assertLive: () => assertAuthorityLive(healthDatabase),
  onFailure: (reason) => {
    authorityFailure = true;
    console.error(AUTHORITY_GENERATION_MISMATCH, reason);
    shutdown();
  },
});
const internalListener = await startInternalListener({
  registry,
  port: config.health.port,
  routes: {
    "/health": createWorkerHealthRoute({
      readHeartbeatAgeSeconds: postgresHeartbeatAgeReader(healthDatabase),
      maxHeartbeatAgeSeconds: config.health.heartbeatMaxAgeSeconds,
      readAuthorityState: () => authorityGate.state(),
      instanceId,
      readLoops: () => loopHealth.snapshot(),
    }),
  },
});

let shutdownPromise: Promise<void> | undefined;

/** R-03: stop scheduling, let running jobs finish (bounded), close the pools, exit. */
function shutdown(): void {
  shutdownPromise ??= shutdownWorker({
    workers: [
      { name: "account-lifecycle", stop: () => accountLifecycle.stop() },
      { name: "competitions", stop: () => competitions.stop() },
      { name: "auth-email", stop: () => authEmail.stop() },
      { name: "payment-reconciliation", stop: () => paymentReconciliation.stop() },
      { name: "fraud-detection", stop: () => fraudDetection.stop() },
      { name: "payout-reconciliation", stop: () => payoutReconciliation.stop() },
      { name: "privacy-jobs", stop: () => privacyJobs.stop() },
      { name: "challenge-completion", stop: () => challengeCompletion.stop() },
      { name: "friday-sessions", stop: () => fridaySessions.stop() },
      { name: "operational-reporter", stop: () => operationalReporter.stop() },
      { name: "instance-heartbeat", stop: () => instanceHeartbeat.stop() },
    ],
    timeoutMilliseconds: config.shutdownTimeoutMilliseconds,
    closeResources: async () => {
      clearInterval(keepAlive);
      authorityGate.stop();
      await internalListener.close();
      await Promise.all([database.close(), healthDatabase.close()]);
      await flushErrorReports(config.observability.crashFlushTimeoutMilliseconds);
    },
  }).then((clean) => {
    process.exitCode = clean && !authorityFailure ? 0 : 1;
    // Everything is closed; if a stray handle still keeps the loop alive, do not wait for the
    // supervisor's SIGKILL.
    setTimeout(() => process.exit(process.exitCode ?? 1), 3_000).unref();
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

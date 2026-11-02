# Monitoring and observability

**Status:** API/Engine/Worker health, Admin diagnostic/read surfaces, Sentry error tracking (off until a DSN is set), Prometheus metrics, `ops/alerts.yml` and the optional `monitoring` compose profile exist (Phase 05, O-01 / R-02 / R-03 / R-05; see "Error tracking, metrics and alerts" below). Alerts are delivered to Telegram through Alertmanager (D-30). Log retention is **not decided**.

## Health contracts

| Service   | Source health path                | Meaning                                                    |
| --------- | --------------------------------- | ---------------------------------------------------------- |
| API       | `GET /api/v1/health/live`         | Process response                                           |
| API       | `GET /api/v1/health/ready`        | Bounded database SELECT and Redis ping; 503 if unavailable |
| Engine    | `GET /live`                       | Process response                                           |
| Engine    | `GET /ready`                      | Bounded runtime readiness, phase and 200/503               |
| Engine    | `GET /version`                    | Configured app version                                     |
| Worker    | `GET /health` on `WORKER_HEALTH_PORT` (4200, internal) | 200 only while the database answers and the `WORKER_PROCESS` heartbeat is younger than `WORKER_HEARTBEAT_MAX_AGE_SECONDS` (60 s); 503 `HEARTBEAT_STALE` / `HEARTBEAT_MISSING` / `DATABASE_UNAVAILABLE`. It is the Worker image's `HEALTHCHECK` |
| Admin API | `GET /api/v1/admin/system-health` | Authorized dependency and durable diagnostic view          |

[API health service](../../apps/api/src/modules/health/health.service.ts), [Engine health handler](../../apps/engine/src/modules/runtime/presentation/engine-health-handler.ts) and [Admin system health](../../apps/api/src/modules/admin-system-health/) define exact output. Engine readiness and realtime/feed/risk availability are distinct; one healthy endpoint is insufficient.

## Durable operational signals

Monitor unpublished outbox age/count, retry attempts, stale claims and last error codes by consumer/event type. Auth email backlog approaching token expiry needs attention. Payment CREATE_UNKNOWN, nonterminal invoices, mismatch/manual reviews and failed fulfillment must be reconciled. BREACH_PROCESSING exposure or stale risk references are safety concerns, not routine status labels.

Observe provider connection, requested-symbol freshness, rejected/unreconciled quotes, API/Redis errors and trusted proxy/Origin failures. Separate historical payment records from current provider availability.

## Logs and proposed infrastructure

Request IDs/error envelopes and immutable audit/account/payment/risk evidence provide correlation. Preserve safe IDs, timing and public error codes without logging auth tokens, callback secrets, raw KYC, wallet plaintext or credential-bearing URLs.

Old documentation proposed dashboards, distributed tracing, alert thresholds and service-level targets. No current Prometheus/Grafana/OpenTelemetry production deployment or measured SLO is certified here. Operators must document actual collectors, redaction, rotation/retention, alert owners and restoration tests before claiming them operational.

## Validation

Health/controller and Admin diagnostic tests exist. Run configured smoke checks and force bounded dependency/provider failures in an isolated environment for an approved release. DOCS-001 ran no service probes or production monitoring action.

Related: [incidents](incident-runbooks.md), [jobs](../04-backend/background-jobs.md), [deployment](deployment-overview.md).

## Funded news authority and backlog

Engine and Worker operational reports include `funded_news_calendar_unavailable` and `funded_news_intents`. They emit `FUNDED_NEWS_CALENDAR_UNAVAILABLE` and `FUNDED_NEWS_RECONCILIATION_PENDING`; ingestion emits `CALENDAR_AUTHORITY_UNVERIFIED`, and dispatcher failures emit `FUNDED_NEWS_RETRY_REQUIRED`, `FUNDED_NEWS_ACCOUNT_RETRY_REQUIRED` or `FUNDED_NEWS_POLL_FAILED`. Route these structured events to the approved collector; deployed paging remains unverified.

Inspect verified timestamp/coverage and last run/error, immutable event revisions, discovered-vs-original onset latency, outstanding targets/attempts and actual execution/provider times. Alert on never-verified or >30-minute authority, invalid HIGH timestamps, incomplete publication and unresolved cancellations/closures. Do not infer a clean calendar from zero event rows or a healthy HTTP response. Freshness loss blocks entry but never invents a liquidation event. Preserve error-code-only diagnostics without provider credentials or private trader payloads.

For RC1 recovery, compare verified revision effective intervals and publication ordering against original onset, then inspect stable restriction/intent/attempt identities and durable order/execution lineage. Alert on known missed onsets still awaiting cancellation/close, including superseded or cancelled events. An elapsed first-discovery incident is distinct and must not be reported as completed liquidation. Metadata/repeat publication must not grow equivalent liquidation work.

## Error tracking, metrics and alerts (O-01)

**Error tracking (D-15: Sentry SaaS, free tier).** `@sentry/node` in API, Engine and Worker, `@sentry/browser` in the trader, admin and support apps; never on the public marketing site (D-32: no third-party scripts there). Off until a DSN is set: no SDK load, no init, no network. `SENTRY_DSN` (servers, runtime) and `NEXT_PUBLIC_SENTRY_DSN` (web apps, compiled in at image build) turn it on; `SENTRY_RELEASE` (default `APP_VERSION`) and `APP_ENV` become the release and environment tags. `sendDefaultPii` is false; tracing, profiling and replay are off. Every event and breadcrumb passes through the one shared scrubber (`packages/shared/src/observability/scrub.ts`): by key (passwords, tokens, cookies, CSRF, reauth proofs, API keys, emails, names, wallets, KYC fields) and by value (JWT, bearer, provider keys, emails, EVM/Bitcoin/TRON addresses, connection strings, sensitive query parameters, long secrets); `user`, request bodies/headers/cookies and stack-frame variables are dropped. A free-text name inside an error message cannot be detected by value: servers never attach request data, only the route template and request id.

The browser needs permission to reach Sentry: set `SENTRY_BROWSER_INGEST_ORIGIN` to the single `https://` origin of the browser DSN (for example `https://o123456.ingest.sentry.io`). The edge entrypoint validates it (one https origin, no wildcard, path or credentials; anything else stops the edge) and adds exactly that origin to `connect-src` of the three SPA hosts; the marketing host keeps `connect-src 'none'`. Unset, the policy is byte-for-byte what it was.

**Crash handling (R-02).** `unhandledRejection` and `uncaughtException` handlers are the first import of the API, Engine and Worker entries: one structured `process_crash` log line, an error report, a flush bounded by `CRASH_FLUSH_TIMEOUT_MS` (2 s), then `exit(1)` so Docker restarts the service.

**Worker shutdown (R-03).** On SIGTERM the Worker stops scheduling, claims no further job, waits for running jobs up to `WORKER_SHUTDOWN_TIMEOUT_MS` (20 s, below the 30 s `stop_grace_period`), closes its pools and exits 0 with no error log. A job that outlives the wait is logged `worker_shutdown_timeout`, the exit code is 1, and its outbox lease (2 minutes) expires so another run recovers it.

**Metrics (Prometheus, internal only).** Separate listener ports, never published by compose and never routed by Caddy (a security test checks every host): API `4001`, Engine `4101`, Worker `4200` (with `/health`). `GET /metrics` only; anything else is 404.

| Metric | Labels | Source |
| --- | --- | --- |
| `prop_venturas_http_request_duration_seconds` (histogram) | method, route template, status | API middleware (unmatched routes share one label) |
| `prop_venturas_db_pool_connections`, `prop_venturas_db_pool_max_connections` | pool, state | each service's pool |
| `nodejs_eventloop_lag_*`, `process_*`, heap, GC | service | prom-client defaults |
| `prop_venturas_outbox_pending_messages`, `_retrying_messages`, `_oldest_pending_age_seconds`, `_unconsumed_messages` | none | `outbox_messages` (only event types a service consumes count as backlog) |
| `prop_venturas_payment_reconciliation_failures_24h` | none | `payment_reconciliation_attempts` |
| `prop_venturas_account_risk_holds_active`, `_oldest_age_seconds` | none | `account_risk_holds` |
| `prop_venturas_payout_requests`, `prop_venturas_payout_oldest_age_seconds` | status | `payout_requests` (open statuses) |
| `prop_venturas_payout_reconciliation_mismatches`, `_source_unavailable` | none | `payout_provider_transfers`: transfers in `RECONCILIATION_MISMATCH` whose `PAYOUT_RECONCILIATION_MISMATCH` risk flag is still OPEN, and transfers waiting on a failing chain data source (P-02) |
| `prop_venturas_backlog_items` | kind | `readOperationalBacklogs` |
| `prop_venturas_worker_heartbeat_age_seconds`, `_last_success_timestamp_seconds`, `_failed` | name | `worker_heartbeats` (includes the future `DATABASE_BACKUP` row) |
| `prop_venturas_operational_snapshot_up` | none | 0 when the database read failed (gauges then report NaN, never stale numbers) |
| `prop_venturas_engine_ready`, `_phase`, `_reconciliation_issues`, `_owns_recovery_authority`, `_market_data_connected`, `_realtime_connections` | phase | Engine runtime |
| `prop_venturas_engine_breach_latency_seconds` (histogram, buckets 0.05 to 10 s with edges at 1 s and 2 s) | stage = `detected` or `disabled` | `LiveRiskService` tick path (FI-03, D-64); pre-zeroed at Engine start |
| `prop_venturas_engine_breach_liquidation_seconds` (histogram, buckets 0.5 to 300 s) | none | `ChallengeBreachRecoveryService` (challenge and funded); pre-zeroed |

The database-backed gauges are read on scrape through one cached (10 s), time-limited (2.5 s statement and call timeout) transaction in the API, so Prometheus cannot saturate the pool.

**Breach latency (FI-03, D-64).** All times come from the Engine clock; the only label is `stage`.

| Series | Starts | Ends |
| --- | --- | --- |
| `..._breach_latency_seconds{stage="detected"}` | the accepted tick's `receivedTimestamp` | the breach decision timestamp (queue and fan-out wait) |
| `..._breach_latency_seconds{stage="disabled"}` | the accepted tick's `receivedTimestamp` | the durable breach claim has committed and the account's hot state is `BREACH_PROCESSING`, so new orders are refused |
| `..._breach_liquidation_seconds` | `risk_breaches.detected_at` (durable, survives a restart) | the account is flat: every position closed and every order cancelled (before the final `FAILED` write) |

Tick to flat is `detected` plus liquidation. Observed once per breached account, per account, on the tick path only: settlement, published-rule reevaluation and late claims are not tick latency and report nothing. A breach seen while risk was unavailable and claimed on a later tick is measured from when it was first known and has no `detected` sample. The histograms are process-local (an Engine restart resets them) and observability never changes a claim: a failing recorder is logged as `BREACH_LATENCY_REPORT_FAILED` and the claim stays durable. Competition breaches are closed by the competition worker and are not in the liquidation series.

Phase 02 reported tick to "disabled" p95 993 ms, but that column was the decision timestamp, written before the claim transaction; the commit time was never measured. `perf/breach-latency.mjs` now scrapes these histograms before and after one adverse tick and prints `metric` (`detected`, `disabled`, liquidation: count, p50, p95, p99; bucket-interpolated, so accurate to the bucket width) beside the exact database figures. Runbook: `RUNBOOK.md` "Breach disable latency high".

**Alerts (`ops/alerts.yml`).** Thresholds are starting values to tune: `Api5xxRateHigh` (> 5 % for 5 m), `ApiLatencyP95High` (> 1 s for 10 m, KYC uploads excluded), `OutboxBacklogOld` (> 15 m for 5 m), `PaymentReconciliationFailures` (> 3 in 24 h for 10 m), `EngineReconciliationIssues` (> 0 for 10 m), `PayoutStuck` (an approved or processing payout older than 24 h; the payout flow has no failed status), `PayoutReconciliationMismatch` (critical, a paid payout contradicting the chain with an unreviewed risk flag, 1 m), `PayoutChainSourceUnavailable` (the chain data source failing for 2 h), `EngineNotReady` (5 m), `BreachDisableLatencyHigh` (critical, FI-03: p95 of tick to account disabled over 5 m above 2 s, no `for:`; `increase()` over pre-zeroed series so one rare slow breach is seen, silence is quiet; threshold fixed by D-64), `WorkerHeartbeatStale` (> 120 s or missing, 2 m), `BackupNotRun26h` (no `DATABASE_BACKUP` success for 26 h, or none ever recorded), `DiskSpaceLow` (< 15 % free), `TargetDown`, `OperationalMetricsUnavailable`. Validate with `scripts/observability/check-rules.sh` (`promtool check rules`, `check config`, and a unit test per alert, firing and not firing, in `ops/alerts.test.yml`).

**Monitoring profile.** `docker compose -f docker-compose.prod.yml --profile monitoring up -d` adds Prometheus (retention `PROMETHEUS_RETENTION`, default 15 d), node-exporter (host disk, host root mounted read-only) and Grafana with a provisioned datasource and the starter dashboard `Prop Venturas overview`. Set `GRAFANA_ADMIN_PASSWORD` in `.env` (Grafana refuses to start without it). Grafana is published on `127.0.0.1:3030` only and has no edge route: `ssh -L 3030:127.0.0.1:3030 <vps>`, then open `http://127.0.0.1:3030`. The profile also runs Alertmanager (internal only, no published port, clustering off), and Prometheus sends every firing rule of `ops/alerts.yml` to it.

**Alert delivery to Telegram (D-30; thresholds kept as written, D-31).** Alertmanager's config is rendered at start by `ops/alertmanager/entrypoint.sh` from two `.env` values:

1. In Telegram, open @BotFather, send `/newbot`, and copy the token it returns into `TELEGRAM_BOT_TOKEN`.
2. From the account that should receive alerts, send any message to the new bot.
3. Open `https://api.telegram.org/bot<token>/getUpdates` and copy `message.chat.id` (a number; an @handle does not work) into `TELEGRAM_CHAT_ID`. A group chat also works: add the bot to the group and use the group's (negative) id.
4. `dc --profile monitoring up -d alertmanager`, then check `dc logs alertmanager` for `alerts are delivered to Telegram chat <id>`.

The token is written to a private file on the container's tmpfs and read through `bot_token_file`; it never appears in the config or the logs. Alerts are grouped by name (first message after 30 s, repeats every 4 h while firing) and a resolved message follows. With neither value set, production refuses to start Alertmanager (alerts must reach someone); other environments keep alerts in Prometheus/Alertmanager and log a warning. A half-set or malformed value always refuses. Proof: `node scripts/observability/demo-alert-telegram.mjs` runs Prometheus, Alertmanager (production mode) and a mock Bot API and waits for the `sendMessage` call; `node --test scripts/ci/alertmanager-entrypoint.test.mjs` covers the rendering and refusals.

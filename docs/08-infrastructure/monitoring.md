# Monitoring and observability

**Status:** API/Engine health and Admin diagnostic/read surfaces exist. Deployed metrics collection, alerting, log retention and paging are **UNKNOWN**.

## Health contracts

| Service   | Source health path                | Meaning                                                    |
| --------- | --------------------------------- | ---------------------------------------------------------- |
| API       | `GET /api/v1/health/live`         | Process response                                           |
| API       | `GET /api/v1/health/ready`        | Bounded database SELECT and Redis ping; 503 if unavailable |
| Engine    | `GET /live`                       | Process response                                           |
| Engine    | `GET /ready`                      | Bounded runtime readiness, phase and 200/503               |
| Engine    | `GET /version`                    | Configured app version                                     |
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

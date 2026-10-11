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

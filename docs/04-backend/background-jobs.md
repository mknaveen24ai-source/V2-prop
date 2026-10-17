# Background jobs and outbox

**Status:** the [Worker entry](../../apps/worker/src/main.ts) starts the jobs below. Engine account-lifecycle consumption is a separate Engine process path. There is no scheduled daily-risk Worker wired into current main.

| Job                                                                                                               | Actual work / authority                                                                                |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [Auth email](../../apps/worker/src/auth-email-worker.ts)                                                          | Claims encrypted durable auth-email payloads and sends through configured delivery                     |
| [Payment reconciliation](../../apps/worker/src/payment-reconciliation-worker.ts)                                  | Calls authenticated API reconciliation; API owns payment/fulfillment decisions                         |
| [Challenge completion](../../apps/worker/src/challenge-completion-worker.ts)                                      | Claims settlement/cancellation triggers and invokes API completion evaluation                          |
| [Competition scheduling/rewards](../../apps/worker/src/competition-worker.ts)                                     | Scheduled lifecycle work; free-challenge awards use internal API client                                |
| [Funded inactivity](../../apps/worker/src/funded-inactivity.ts)                                                   | Transactional 30-day inactivity failure/status events                                                  |
| [Economic calendar](../../apps/worker/src/economic-calendar/)                                                     | Retired from Worker startup; historical adapter/tests only                                             |
| [Engine account lifecycle](../../apps/engine/src/modules/runtime/application/engine-account-lifecycle-service.ts) | Adds/removes/rehydrates owned accounts after activation, failure, review, payout and Admin-lock events |

## Challenge trigger handling

`ChallengeSettlementEvaluated` and `ChallengeOrderTerminalized` contain provenance/attempt identity, not financial eligibility. The Worker claims unpublished supported events, uses a recoverable lease, calls `POST /api/v1/internal/challenges/attempts/:attemptId/evaluate-completion`, and acknowledges successful determinate outcomes.

NOT_ELIGIBLE is a completed evaluation, not a failed transport. A later settlement/cancellation can create another trigger. Unresolved boundaries, auth/transport failures and lost claims retain retry behavior. The API locks and rereads durable authority before the one logical review transition.

Cancellation emission covers manual pending cancellation when no working orders remain. REJECTED/EXPIRED enum values do not prove an expiration/rejection scheduler; this trigger must not be described as emitted by every order transition.

## Plisio scheduling and claims

The Worker starts reconciliation immediately and then every `PAYMENT_RECONCILIATION_INTERVAL_MS` (60,000 ms default), suppressing overlap within that process. API persistence claims due Plisio payments with `FOR UPDATE SKIP LOCKED`, a UUID/TTL and attempt cap; it reads/searches provider invoices outside the claim transaction and applies observations through the shared settlement path. Lost claims cannot commit fulfillment. Failure recording releases matching claims and schedules bounded exponential backoff. Confirmed-but-incomplete checkouts have a separate claim predicate; retries/exhaustion are described in [Plisio reconciliation](../07-commerce/plisio-integration.md#reconciliation-and-invoice-families).

P2-006's proposed scheduled risk Worker remains [archived and blocked](../10-reference/blocked-development/p2-006/README.md). `DailyRiskRolledOver` Engine consumption can rehydrate committed authority but does not produce or authorize those daily states.

## Configuration and supervision

Worker requires database and internal API URL/secret/timeout. Auth email and reconciliation have their own config groups. `FOREX_FACTORY_FEED_URL` is retired and never starts an active calendar scheduler. The process has stop hooks, but timers and `published_at` fields alone do not prove deployed job supervision, alerts or exactly-once external delivery.

Outbox writes must share the producer's transaction. Consumers must preserve supported event filters, claim owner, lease, stale recovery and idempotency. A generic consumer must not acknowledge events belonging to another service.

Validate job claim/retry/lease and producer transaction paths using their focused and PostgreSQL tests. DOCS-001 started no Worker, sent no email and called no provider. Related: [data flow](../02-architecture/data-flow.md), [monitoring](../08-infrastructure/monitoring.md), [current state](../11-roadmap/current-state.md).

## MANUAL-NEWS-001 calendar authority and recovery

Admin publication owns the active weekly UTC schedule. Worker startup does not poll external calendars. PostgreSQL rejects new Forex Factory event/sync/authority records and freezes historical evidence, including writes from a surviving old Worker. See [manual calendar operations](manual-news-calendar.md).

Engine dispatch runs approximately every second using the shared database authority. Restrictions and intents persist through restart and retry every five seconds after unsuccessful work. Missing publication is nonblocking; database/publication-control failure is an error. The queue preserves RC1 effective publication intervals, earliest due identity, same-clock ordering, pending-entry cancellation and genuine-price position-close/reconciliation. Publication takes the exclusive calendar fence without financial account locks; every exposure writer keeps account-first/shared-calendar ordering. Due external obligations survive cutover, while future external events have no active authority.

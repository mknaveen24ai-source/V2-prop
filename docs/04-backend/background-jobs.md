# Background jobs and outbox

**Status:** the [Worker entry](../../apps/worker/src/main.ts) starts the jobs below. Engine account-lifecycle consumption is a separate Engine process path. There is no scheduled daily-risk Worker wired into current main.

| Job                                                                                                               | Actual work / authority                                                                                |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| [Auth email](../../apps/worker/src/auth-email-worker.ts)                                                          | Claims encrypted durable auth-email payloads and sends through configured delivery                     |
| [Payment reconciliation](../../apps/worker/src/payment-reconciliation-worker.ts)                                  | Calls authenticated API reconciliation; API owns payment/fulfillment decisions                         |
| [Challenge completion](../../apps/worker/src/challenge-completion-worker.ts)                                      | Claims settlement/cancellation triggers and invokes API completion evaluation                          |
| [Competition scheduling/rewards](../../apps/worker/src/competition-worker.ts)                                     | Scheduled lifecycle work; free-challenge awards use internal API client                                |
| [Funded inactivity](../../apps/worker/src/funded-inactivity.ts)                                                   | Transactional 30-day inactivity failure/status events                                                  |
| [Economic calendar](../../apps/worker/src/economic-calendar/)                                                     | Optional structured Forex Factory feed ingestion, every 15 minutes when configured                     |
| [Engine account lifecycle](../../apps/engine/src/modules/runtime/application/engine-account-lifecycle-service.ts) | Adds/removes/rehydrates owned accounts after activation, failure, review, payout and Admin-lock events |

## Challenge trigger handling

`ChallengeSettlementEvaluated` and `ChallengeOrderTerminalized` contain provenance/attempt identity, not financial eligibility. The Worker claims unpublished supported events, uses a recoverable lease, calls `POST /api/v1/internal/challenges/attempts/:attemptId/evaluate-completion`, and acknowledges successful determinate outcomes.

NOT_ELIGIBLE is a completed evaluation, not a failed transport. A later settlement/cancellation can create another trigger. Unresolved boundaries, auth/transport failures and lost claims retain retry behavior. The API locks and rereads durable authority before the one logical review transition.

Cancellation emission covers manual pending cancellation when no working orders remain. REJECTED/EXPIRED enum values do not prove an expiration/rejection scheduler; this trigger must not be described as emitted by every order transition.

## Plisio scheduling and claims

The Worker starts reconciliation immediately and then every `PAYMENT_RECONCILIATION_INTERVAL_MS` (60,000 ms default), suppressing overlap within that process. API persistence claims due Plisio payments with `FOR UPDATE SKIP LOCKED`, a UUID/TTL and attempt cap; it reads/searches provider invoices outside the claim transaction and applies observations through the shared settlement path. Lost claims cannot commit fulfillment. Failure recording releases matching claims and schedules bounded exponential backoff. Confirmed-but-incomplete checkouts have a separate claim predicate; retries/exhaustion are described in [Plisio reconciliation](../07-commerce/plisio-integration.md#reconciliation-and-invoice-families).

P2-006's proposed scheduled risk Worker remains [archived and blocked](../10-reference/blocked-development/p2-006/README.md). `DailyRiskRolledOver` Engine consumption can rehydrate committed authority but does not produce or authorize those daily states.

## Configuration and supervision

Worker requires database and internal API URL/secret/timeout. Auth email and reconciliation have their own config groups. `FOREX_FACTORY_FEED_URL` absence means the calendar scheduler is not started. The process has stop hooks, but timers and `published_at` fields alone do not prove deployed job supervision, alerts or exactly-once external delivery.

Outbox writes must share the producer's transaction. Consumers must preserve supported event filters, claim owner, lease, stale recovery and idempotency. A generic consumer must not acknowledge events belonging to another service.

Validate job claim/retry/lease and producer transaction paths using their focused and PostgreSQL tests. DOCS-001 started no Worker, sent no email and called no provider. Related: [data flow](../02-architecture/data-flow.md), [monitoring](../08-infrastructure/monitoring.md), [current state](../11-roadmap/current-state.md).

## NEWS-RULES-001 verified calendar contract

The configured Forex Factory adapter polls immediately and every 15 minutes with a 30-second request timeout and an ownership transaction spanning fetch and publication. `FOREX_FACTORY_FEED_URL` remains the only configured endpoint; none is embedded or scraped. Provider JSON must be an object with `provider: "FOREX_FACTORY"`, `complete: true`, `coverageFrom`, `coverageUntil` and `events`. Coverage instants must exactly match requested `from`/`to` and include database now ±3 minutes. Event strings require explicit UTC/offset timestamps; speeches use only their scheduled start. A bare array or HTTP success cannot certify coverage. A correctly verified empty event list can.

All validation precedes publication. Failed/incomplete processing rolls back event changes, appends an unverified synchronization and preserves the previous `last_verified_at` while marking authority unverified. Complete replacement windows explicitly withdraw missing events; changed schedules and cancellations retain immutable revisions and original windows. Conflicting duplicates, invalid HIGH timestamps and timezone ambiguity reject the snapshot. Discovery latency and elapsed-at-discovery evidence distinguish late active enforcement from non-executable historical incidents.

Engine dispatch runs approximately every second, independently of the Worker. Account restrictions and intents persist through restart and retry every five seconds after unsuccessful work. Freshness is inclusive through 30 minutes using database time, never client or quote time. An unconfigured scheduler cannot manufacture verification; funded entry fails closed once authority is unavailable/stale, with operational signals. Evaluation trading remains exempt. [Worker source](../../apps/worker/src/economic-calendar/), [Engine dispatcher](../../apps/engine/src/modules/challenge-rules/application/news-window-onset-service.ts).

RC1 publication links every new revision to its verified `calendar_sync_runs` row, records `superseded_at` on the previous effective interval and opens a new interval atomically under the exclusive calendar fence. Identical current payloads create no new revision; returning to an older payload creates a fresh interval with its actual verification time. A database sequence orders same-clock publications. Metadata revisions sharing an event and schedule use the earliest due operational identity. Historical payload/window evidence is retained; migration adoption without a verified publication cannot manufacture a past obligation. The Worker never acquires financial/account locks while holding the calendar fence.

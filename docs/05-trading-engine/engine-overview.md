# Trading Engine

**Status:** separate Node/TypeScript Engine with account reconstruction, quotes, durable order/fill/close/protection paths, live risk, breach recovery, lifecycle synchronization and trader realtime. Source review does not prove production readiness.

## Runtime

[Main](../../apps/engine/src/main.ts) composes configuration, database, ownership/hydration/reconciliation, market data, execution/risk/recovery and HTTP/realtime services. [EngineRuntime](../../apps/engine/src/modules/runtime/application/engine-runtime.ts) owns lifecycle readiness and hot state. Supported ownership mode is SINGLE; deployed account sharding is not established.

Hydration reconstructs owned trading accounts, rule snapshots, positions, working order indexes and risk states from PostgreSQL. The [hot-state model](../../apps/engine/src/modules/runtime/domain/engine-hot-state.ts) indexes required symbols and account exposure. Per-account serialization protects commands within the process; transactional locks and constraints still protect durable effects.

`ready` means runtime/database command readiness. `realtimeReady` has a separate connection/recovery role. Quote reception can continue while execution is disabled; a connected socket is not proof of tradable data.

## Authority and recovery

The Engine owns executable bid/ask use, fills, position settlement, protection evaluation, equity and liquidation. API browser commands carry authenticated ownership context through private ingress. Accepted/pending/triggered intentions must remain recoverable across restart and unknown responses.

Terminal breach claims enter BREACH_PROCESSING. Liquidation cancels working intent and closes exposure under the designated proof/idempotency path before durable failure finalization. Funded and competition paths must retain their own snapshots and purpose-specific policy.

[Account lifecycle service](../../apps/engine/src/modules/runtime/application/engine-account-lifecycle-service.ts) consumes durable activation/failure/review/payout/Admin-lock events and synchronizes hot state without requiring a restart.

## Configuration, validation and limits

Inspect [server config](../../packages/config/src/server.ts) for ownership, provider, stale-data, execution costs, ports/internal auth and calendar settings. Do not change defaults to bypass readiness failures.

Runtime/order/risk integration suites exist in the [Engine manifest](../../apps/engine/package.json). Current main has tick-driven daily rollover and the integrated `DailyRiskRolledOver` lifecycle consumer, which rereads durable state. The unfinished scheduled P2-006 Worker is preserved in the [blocked archive](../10-reference/blocked-development/p2-006/README.md) as `.txt`, outside executable startup. Its presence does not make scheduled rollover operational.

System-close provenance is documented in [order lifecycle](order-lifecycle.md) and constrained by [0033](../../packages/database/src/migrations/0033_system_close_provenance.sql): MANUAL, STOP_LOSS, TAKE_PROFIT, BREACH_LIQUIDATION, NEWS_WINDOW and COMPETITION_END, with historical nulls retained. Production supervision, feed failover, restore and throughput evidence remain unverified.

Related: [market data](market-data.md), [order lifecycle](order-lifecycle.md), [risk](risk-management.md), [realtime](realtime-protocol.md).

## Funded operational news recovery

[NewsWindowOnsetService](../../apps/engine/src/modules/challenge-rules/application/news-window-onset-service.ts) dispatches PostgreSQL-owned funded restrictions and intents approximately every second, with up to three concurrent accounts. It never scans evaluations for news liquidation or sends funded work to challenge strike persistence. Entries use independent transactional guards, so poll delay cannot authorize exposure inside `[T−3m,T+3m)`. Individual account errors retain durable retries without calling global `beginStopping()`.

News recovery requires Engine ownership and per-account reconciliation. It can cancel entries and attempt a genuine-price close while another instrument is missing quotes, but does not bypass physical UTC day fences, session authority or funded static loss. Restart reconstructs working intents from PostgreSQL; a restriction completes only after durable terminality, flatness and serialized hot-state reload. Shared ownership/database failures remain governed by Engine runtime safety.

RC1 restart discovery and planning use the same verified revision-interval/account-obligation SQL predicates as final entry authority. They reconstruct missed known onsets after post-onset rescheduling or cancellation, including fully elapsed windows, from durable working orders, position timestamps and execution/order lineage. Pending cancellations and normal-price closes remain unresolved until terminality, durable flatness and serialized Engine rehydration are proven. Failure to obtain a genuine quote or reconcile an account preserves containment and retry evidence.

FinanceCalendar is the founder-selected prospective replacement, with activation blocked by the [provider feasibility gate](../08-infrastructure/finance-calendar-feasibility.md). No completeness, stable revision identity or reliable HIGH speech coverage is inferred from a successful API poll.

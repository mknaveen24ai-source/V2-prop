# Trading Engine

**Status:** separate Node/TypeScript Engine with account reconstruction, quotes, durable order/fill/close/protection paths, live risk, breach recovery, rolling-subscription lifecycle liquidation, lifecycle synchronization and trader realtime. Updated for PV-ROLLING-MODEL-002 on 2026-11-09 (HEAD `bbac167` plus the uncommitted Phase 10 working tree, re-checked against source after Phase 10). Source review and local tests do not prove production readiness.

## Runtime

[Main](../../apps/engine/src/main.ts) composes configuration, database, ownership/hydration/reconciliation, market data, execution/risk/recovery and HTTP/realtime services. [EngineRuntime](../../apps/engine/src/modules/runtime/application/engine-runtime.ts) owns lifecycle readiness and hot state. Supported ownership mode is SINGLE; deployed account sharding is not established.

Hydration reconstructs owned trading accounts, rule snapshots, positions, working order indexes and risk states from PostgreSQL. The [hot-state model](../../apps/engine/src/modules/runtime/domain/engine-hot-state.ts) indexes required symbols and account exposure. Per-account serialization protects commands within the process; transactional locks and constraints still protect durable effects.

`ready` means runtime/database command readiness. `realtimeReady` has a separate connection/recovery role. Quote reception can continue while execution is disabled; a connected socket is not proof of tradable data.

## Authority and recovery

The Engine owns executable bid/ask use, fills, position settlement, protection evaluation, equity and liquidation. API browser commands carry authenticated ownership context through private ingress. Accepted/pending/triggered intentions must remain recoverable across restart and unknown responses.

Terminal breach claims enter BREACH_PROCESSING. Liquidation cancels working intent and closes exposure under the designated proof/idempotency path before durable failure finalization. Funded and competition paths must retain their own snapshots and purpose-specific policy.

[Account lifecycle service](../../apps/engine/src/modules/runtime/application/engine-account-lifecycle-service.ts) consumes durable activation/failure/review/payout/Admin-lock events and synchronizes hot state without requiring a restart.

## Rolling-model lifecycle duties

- **Generation gate.** `apps/engine/src/main.ts` passes `generationGate: () => assertAuthorityLive(database)`; the Engine does not start serving unless the database owner generation is `LIVE`. `ENGINE_OWNERSHIP_MODE` stays the literal `SINGLE`.
- **Liquidation.** The API records a durable liquidation intent when a subscription expires, an evaluation qualifies, or an account terminates (causes `SUBSCRIPTION_EXPIRY`, `EVALUATION_QUALIFICATION`, `ACCOUNT_TERMINATION`). The Engine's [account lifecycle recovery service](../../apps/engine/src/modules/orders/application/account-lifecycle-recovery-service.ts) drains those intents: it cancels working orders, then closes every open position through the one authoritative `PositionCloseService` path at genuine executable prices, using the cause as the close reason (`SUBSCRIPTION_EXPIRY`, `EVALUATION_QUALIFICATION`, `ACCOUNT_TERMINATION`, allowed by migration 0062). With no executable price the intent waits (`WAITING_EXECUTABLE_MARKET`) and retries; no price is invented. The service never writes a lifecycle row itself; `RECONCILED` is written only by the persistence port and re-checked by database guards. Renewal does not cancel a liquidation that has begun.
- **Inactivity.** The Engine records an activity row in the same transaction as an accepted order or a trade opening or closing (kinds `ORDER_ACCEPTED`, `TRADE_OPENED`, `TRADE_CLOSED`; actor class `TRADER`, or `TRADER_AUTOMATION` when the event came through a pending order). Login, viewing, payments, rejected orders and system liquidation do not count. The 240-hour deadline itself is owned by the API lifecycle sweep; the Engine only supplies the evidence.
- **Quarantine.** A quarantined legacy Funded account refuses the Engine's admin balance-adjustment restore to ACTIVE (`ACCOUNT_LIFECYCLE_QUARANTINED`).
- **Retired.** The Funded-only inactivity close pipeline and its Worker are gone; universal lifecycle terminals replace them. Only test fixtures keep a copy of the old claim creator (`legacy-inactivity-claim-fixture.ts`, plus `funded-inactivity.integration.test.ts`), and the Engine still recognizes the historical event `UniversalFundedInactivityFailed`.

Policy and operator view: [rolling model policy](../01-product/rolling-model-policy.md), [operator runbook](../08-infrastructure/rolling-model-operator-runbook.md).

## Configuration, validation and limits

Inspect [server config](../../packages/config/src/server.ts) for ownership, provider, stale-data, execution costs, ports/internal auth and calendar settings. Do not change defaults to bypass readiness failures.

Runtime/order/risk integration suites exist in the [Engine manifest](../../apps/engine/package.json). Current main has tick-driven daily rollover and the integrated `DailyRiskRolledOver` lifecycle consumer, which rereads durable state. The unfinished scheduled P2-006 Worker is preserved in the [blocked archive](../10-reference/blocked-development/p2-006/README.md) as `.txt`, outside executable startup. Its presence does not make scheduled rollover operational.

System-close provenance is documented in [order lifecycle](order-lifecycle.md) and constrained by [0033](../../packages/database/src/migrations/0033_system_close_provenance.sql) and later widenings (0062): MANUAL, STOP_LOSS, TAKE_PROFIT, BREACH_LIQUIDATION, NEWS_WINDOW, COMPETITION_END, FRIDAY_SESSION_CLOSE, SUBSCRIPTION_EXPIRY, EVALUATION_QUALIFICATION and ACCOUNT_TERMINATION, with historical nulls retained. Production supervision, feed failover, restore and throughput evidence remain unverified.

Related: [market data](market-data.md), [order lifecycle](order-lifecycle.md), [risk](risk-management.md), [realtime](realtime-protocol.md).

## Funded operational news recovery

[NewsWindowOnsetService](../../apps/engine/src/modules/challenge-rules/application/news-window-onset-service.ts) dispatches PostgreSQL-owned funded restrictions and intents approximately every second, with up to three concurrent accounts. It never scans evaluations for news liquidation or sends funded work to challenge strike persistence. Entries use independent transactional guards, so poll delay cannot authorize exposure inside `[T−3m,T+3m)`. Individual account errors retain durable retries without calling global `beginStopping()`.

News recovery requires Engine ownership and per-account reconciliation. It can cancel entries and attempt a genuine-price close while another instrument is missing quotes, but does not bypass physical UTC day fences, session authority or funded static loss. Restart reconstructs working intents from PostgreSQL; a restriction completes only after durable terminality, flatness and serialized hot-state reload. Shared ownership/database failures remain governed by Engine runtime safety.

RC1 restart discovery and planning use the same verified revision-interval/account-obligation SQL predicates as final entry authority. They reconstruct missed known onsets after post-onset rescheduling or cancellation, including fully elapsed windows, from durable working orders, position timestamps and execution/order lineage. Pending cancellations and normal-price closes remain unresolved until terminality, durable flatness and serialized Engine rehydration are proven. Failure to obtain a genuine quote or reconcile an account preserves containment and retry evidence.

FinanceCalendar is the founder-selected prospective replacement, with activation blocked by the [provider feasibility gate](../08-infrastructure/finance-calendar-feasibility.md). No completeness, stable revision identity or reliable HIGH speech coverage is inferred from a successful API poll.

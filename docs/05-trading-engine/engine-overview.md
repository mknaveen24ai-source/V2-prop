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

Runtime/order/risk integration suites exist in the [Engine manifest](../../apps/engine/package.json). Current main has tick-driven daily rollover; unfinished scheduled P2-006 Engine/Worker work belongs to the original separate worktree and is not part of this base. Production supervision, feed failover, restore and throughput evidence remain unverified.

Related: [market data](market-data.md), [order lifecycle](order-lifecycle.md), [risk](risk-management.md), [realtime](realtime-protocol.md).

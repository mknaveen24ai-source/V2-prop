# Durable data flow

**Status:** source-reviewed commercial and qualification flows. Arrows describe responsibility, not delivery-time or throughput guarantees.

```mermaid
sequenceDiagram
  participant T as Trader
  participant A as API
  participant D as PostgreSQL
  participant P as Plisio
  participant E as Engine
  participant W as Worker
  T->>A: Authenticated checkout with retry key
  A->>D: Atomic purchased snapshot and inventory reservation
  A->>P: Create hosted invoice
  P->>A: Signed callback
  A->>D: Payment evidence and confirmed fulfillment
  D-->>E: Activation outbox claimed by Engine
  T->>A: Owned order command
  A->>E: Authenticated private command
  E->>D: Transactional order / execution / settlement
  E->>D: Qualification trigger outbox in settlement transaction
  W->>D: Claim completion trigger
  W->>A: Evaluate completion for attempt
  A->>D: Lock and reread purchased rules, settlement and exposure
  A->>D: Frozen review request and account lock
  A-->>W: Evaluation outcome
  W->>D: Acknowledge or schedule retry
```

## Read and realtime paths

The API serves account, order, position, progress, history and analytics reads from durable authority. Engine realtime publishes accepted quotes and risk availability. A browser must not turn stale or absent realtime data into a current balance/risk calculation.

A one-use realtime ticket is minted by the authenticated API, consumed through an internal command, and then used to identify owned Engine accounts. Browser login tokens do not appear in WebSocket query strings.

## Recovery

Ambiguous invoice creation enters recovery/reconciliation rather than a second uncorrelated invoice. Job leases allow stale claims to be retried. Accepted orders, pending/triggered orders, open exposure and unfinished breaches have reconstruction/recovery paths; each path has its own proof obligations.

Read [Plisio](../07-commerce/plisio-integration.md), [fulfillment](../07-commerce/order-fulfillment.md), [jobs](../04-backend/background-jobs.md), [orders](../05-trading-engine/order-lifecycle.md) and [realtime](../05-trading-engine/realtime-protocol.md). The diagram summarizes normal flows; manual inventory review uses separate commit boundaries, and Engine activation is asynchronous after local provisioning.

Sources: [commerce persistence](../../apps/api/src/modules/commerce/infrastructure/), [opening/closing persistence](../../apps/engine/src/modules/orders/infrastructure/), [lifecycle persistence](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts), [Worker](../../apps/worker/src/challenge-completion-worker.ts), and [outbox schema](../../packages/database/src/schema/operations/outbox-messages.ts). Cross-application tests exist under [tests/integration](../../tests/integration/); they were not executed during this documentation rebuild.

## NEWS-RULES-001 calendar and execution flow

Configured Forex Factory JSON → Worker ownership transaction → validated complete coverage, synchronization audit and event revisions → PostgreSQL funded entry guard/exposure triggers → durable account restriction and cancellation/close intents → Engine cancellation or PositionCloseService → genuine execution, balance-journal settlement and hot-state reload → verified restriction completion.

Publication holds the exclusive calendar advisory fence without acquiring financial parents. Exposure and queue planning acquire the trading account first, then a shared calendar fence. Each affected account plans/commits independently before asynchronous reduction. Evaluation bypass occurs by authoritative purpose and changes no purchased or historical evidence. [Queue source](../../packages/database/src/operations/funded-news-authority.ts), [Worker ingestion](../../apps/worker/src/economic-calendar/infrastructure.ts).

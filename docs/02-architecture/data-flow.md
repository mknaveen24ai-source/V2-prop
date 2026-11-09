# Durable data flow

**Status:** source-reviewed commercial, rolling-subscription, lifecycle, qualification and payout flows for PV-ROLLING-MODEL-002 (rewritten 2026-11-09 against HEAD `bbac167` plus the uncommitted Phase 10 working tree, re-checked against source after Phase 10). Implemented in source and locally tested where the linked documents say so; not run against any production system, live provider merchant or outgoing payout rail. Arrows describe responsibility, not delivery-time or throughput guarantees.

```mermaid
sequenceDiagram
  participant T as Trader
  participant A as API
  participant D as PostgreSQL
  participant P as NOWPayments
  participant E as Engine
  participant W as Worker
  T->>A: Authenticated purchase or renewal with idempotency key
  A->>D: Quote at the active price version, obligation and payment intent
  A->>P: Create hosted invoice (after the durable intent row)
  P->>A: IPN (trigger only)
  A->>P: Authenticated payment retrieval
  A->>D: Payment evidence, receipt journal, subscription interval, entitlement
  D-->>E: Activation and lifecycle state read from the database
  T->>A: Owned order command
  A->>E: Authenticated private command
  E->>D: Transactional order, execution, settlement and activity row
  E->>D: Qualification trigger outbox in settlement transaction
  W->>D: Claim completion trigger
  W->>A: Evaluate completion for attempt
  A->>D: Lock and reread purchased rules, settlement and exposure
  A->>D: Immutable qualification snapshot, lifecycle hold and review request
  A-->>W: Evaluation outcome
  W->>A: Account-lifecycle sweep (service authenticated)
  A->>D: Expiry, inactivity and liquidation intents under the lifecycle owner
  E->>D: Genuine-price liquidation closes, then terminal or recovered state
```

The diagram summarizes the normal flows. A Funded account is a separate step: a trader who qualified buys a **separate** Funded subscription, and activation also needs approval, KYC and capacity checks; evaluation prepaid time never transfers.

## Rolling lifecycle flow

One lifecycle row per evaluation journey or funded account owns the subscription deadline, the inactivity deadline, liquidation intent and holds; the subscription ledger owns paid intervals. Time is read from the database after locks. A week is 168 hours and purchases may be made on any day for 1 to 4 weeks.

1. **Purchase and renewal.** The API quotes from the active price version, writes an obligation and a payment, and fulfils only after confirmed provider evidence. An advance renewal adds to the existing expiry; a late renewal starts at confirmed activation. A terminal account cannot renew: a paid receipt is kept and routed to review with no entitlement.
2. **Expiry and liquidation.** Expiry blocks new trading at the command boundary and records a mandatory liquidation intent; the Engine closes positions at genuine executable prices and cancels entry intents. Renewal does not cancel that liquidation. An account unpaid 240 hours after expiry closes permanently.
3. **Inactivity.** 240 hours without a qualifying accepted order or trade opening or closing closes the account permanently. The clock continues through expiry, payout processing, freezes and weekends.
4. **Qualification.** When realized balance and equity meet the phase target and the consistency and risk checks pass, the API records an immutable snapshot, blocks conflicting trading, and the Engine closes at executable prices before the final pass is recorded.
5. **Payout.** Acceptance locks trading while both clocks continue; only an authorized Admin Proceed after the current guards unlocks it. Terminal closure keeps an approved payable obligation.
6. **Cutover.** All rolling surfaces and the lifecycle worker run only when the database owner generation is `LIVE`; stale processes fail readiness and guarded mutations (see [release runbook](../08-infrastructure/rolling-model-release-runbook.md)).

Policy wording is in [rolling model policy](../01-product/rolling-model-policy.md); operator procedures in the [operator runbook](../08-infrastructure/rolling-model-operator-runbook.md).

## Read and realtime paths

The API serves account, order, position, progress, history and analytics reads from durable authority. Engine realtime publishes accepted quotes and risk availability. A browser must not turn stale or absent realtime data into a current balance/risk calculation.

A one-use realtime ticket is minted by the authenticated API, consumed through an internal command, and then used to identify owned Engine accounts. Browser login tokens do not appear in WebSocket query strings.

## Recovery

Ambiguous invoice creation (`CREATE_UNKNOWN`) enters recovery/reconciliation rather than a second uncorrelated invoice, and an IPN is only a trigger for authenticated retrieval. Job leases allow stale claims to be retried. Accepted orders, pending/triggered orders, open exposure and unfinished breaches have reconstruction/recovery paths; each path has its own proof obligations.

Read [NOWPayments](../07-commerce/nowpayments-integration.md) (Plisio is historical: [notice](../07-commerce/plisio-integration.md)), [fulfillment](../07-commerce/order-fulfillment.md), [jobs](../04-backend/background-jobs.md), [orders](../05-trading-engine/order-lifecycle.md) and [realtime](../05-trading-engine/realtime-protocol.md). The diagram summarizes normal flows; manual inventory review uses separate commit boundaries, and Engine activation is asynchronous after local provisioning.

Sources: [commerce persistence](../../apps/api/src/modules/commerce/infrastructure/), [opening/closing persistence](../../apps/engine/src/modules/orders/infrastructure/), [lifecycle persistence](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts), [Worker](../../apps/worker/src/challenge-completion-worker.ts), and [outbox schema](../../packages/database/src/schema/operations/outbox-messages.ts). Cross-application tests exist under [tests/integration](../../tests/integration/); they were not executed during this documentation rebuild.

## NEWS-RULES-001 calendar and execution flow

Configured Forex Factory JSON → Worker ownership transaction → validated complete coverage, synchronization audit and event revisions → PostgreSQL funded entry guard/exposure triggers → durable account restriction and cancellation/close intents → Engine cancellation or PositionCloseService → genuine execution, balance-journal settlement and hot-state reload → verified restriction completion.

Publication holds the exclusive calendar advisory fence without acquiring financial parents. Exposure and queue planning acquire the trading account first, then a shared calendar fence. Each affected account plans/commits independently before asynchronous reduction. Evaluation bypass occurs by authoritative purpose and changes no purchased or historical evidence. [Queue source](../../packages/database/src/operations/funded-news-authority.ts), [Worker ingestion](../../apps/worker/src/economic-calendar/infrastructure.ts).

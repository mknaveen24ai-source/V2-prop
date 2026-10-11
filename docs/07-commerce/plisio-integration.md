# Plisio incoming-payment integration

**PLISIO — ACTIVE SOURCE IMPLEMENTATION / PRODUCTION OPERATION NOT VERIFIED**

Reviewed against local main `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187` for DOCS-002 on 2026-10-11. Plisio is the founder-selected incoming challenge-purchase provider. This review establishes source behavior, not merchant approval, live credentials, callback reachability or successful real-money checkout. No provider was contacted.

## Architecture and authority

| Boundary                      | Responsibility and source                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Provider contract and adapter | [PaymentProvider](../../packages/providers/src/payments/payment-provider.ts) and [PlisioPaymentProvider](../../packages/providers/src/payments/plisio/plisio-provider.ts) expose invoice creation, reads/search, currencies and callback verification. They do not provision accounts.                                                                                                                                                    |
| Remote client                 | [PlisioClient](../../packages/providers/src/payments/plisio/plisio-client.ts) constructs requests, bounds timeouts and parses [response schemas](../../packages/providers/src/payments/plisio/plisio-schemas.ts).                                                                                                                                                                                                                         |
| Commerce API                  | [CommerceModule](../../apps/api/src/modules/commerce/commerce.module.ts) selects the adapter and composes initiation, callbacks, reconciliation and transaction-bound fulfillment.                                                                                                                                                                                                                                                        |
| Durable storage               | [Payment persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts), [commerce persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-commerce-persistence.ts), [payment schema](../../packages/database/src/schema/commerce/payments.ts) and [migration 0030](../../packages/database/src/migrations/0030_plisio_payment_runtime.sql) retain identity, evidence and recovery work. |
| Worker                        | [PaymentReconciliationWorker](../../apps/worker/src/payment-reconciliation-worker.ts) schedules authenticated API calls. The API owns settlement decisions.                                                                                                                                                                                                                                                                               |
| Admin                         | [Payment controller](../../apps/api/src/modules/commerce/presentation/admin-payment-api.controller.ts) authorizes reads with `PAYMENTS_READ` and mutations with `PAYMENTS_REVIEW` plus CSRF. Actions include reconciliation, manual review, confirmed-payment fulfillment retry and explicit inventory allocation.                                                                                                                        |

Incoming purchases, funded payouts, competition prizes and refunds have separate authority. This adapter has no outgoing transfer, withdrawal or refund method. Read [payouts](payout-processing.md), [no-refund behavior](no-refund-policy.md) and [provider history](payment-provider-history.md).

## Checkout and invoice creation

1. [Checkout creation](../../apps/api/src/modules/commerce/application/create-challenge-order.ts) snapshots products, exact USD prices, promotions and purchased rule versions. Bundle creation reserves inventory transactionally; a browser cart has no reservation authority. Zero-dollar authorized orders use the provisioning path without an incoming invoice.
2. `POST /api/v1/challenge-checkouts/:checkoutId/payments` authenticates the Trader, checks browser CSRF and requires `Idempotency-Key`. [Initiation](../../apps/api/src/modules/commerce/application/initiate-challenge-payment.ts) trims it and accepts 1–200 characters, prefixing it with the user ID.
3. `reservePaymentIntent` locks the owned checkout and existing purchase payment. A new nonzero USD checkout must be `AWAITING_PAYMENT`. It persists `CREATED`, `CHALLENGE_PURCHASE`, `PLISIO`, asset `CRYPTO` and network `PLISIO_HOSTED`, with separate internal/public payment IDs, before remote creation.
4. There is one purchase payment per checkout. Repeating a request for that checkout returns or recovers that payment, including when the caller supplies another key. Reusing a key for a different checkout can conflict; this is separate from checkout creation's request-fingerprint replay contract.
5. The client sends a request to `/invoices/new` with `source_amount` from the checkout decimal snapshot, `source_currency=USD`, `order_number=publicPaymentId`, safe order name/description, callback URL, success/failure URLs, expiry and optional `allowed_psys_cids`. It always sends `return_existing=true`; source sending that flag does not independently prove the provider's remote deduplication guarantee.
6. The callback URL gains `json=true`. Currency/network selection occurs on hosted checkout within the configured allowed provider IDs; the initiation request does not accept a client-selected fiat amount or settlement currency. `/currencies/USD` can return available provider currency metadata, including hidden/maintenance/minimum/precision fields; this does not prove every coin is merchant-enabled.
7. The adapter returns `txn_id`, `invoice_url`, expiry and crypto metadata. Local binding rechecks public payment ID, currency and Decimal amount and persists the invoice family/root reference and hosted URL. `GET /api/v1/challenge-checkouts/:checkoutId/payment` is an owned read. Redirects cannot mark paid.

The client uses an abort timeout, default 10,000 ms and configured maximum 10,000 ms. Transport errors, aborts and HTTP 408/429/5xx during creation are marked ambiguous; initiation records `CREATE_UNKNOWN` and searches `/operations?search=publicPaymentId`, requiring an exact returned `params.order_number` match and amount/currency binding. An absent match remains recoverable and does not cause another create call. Definitive client errors record `FAILED`. Invalid/non-JSON create responses are currently classified as non-ambiguous bad responses; do not assume every uncertain provider response is automatically recoverable. No invoice creation and local database write can share a distributed transaction.

```mermaid
sequenceDiagram
  participant T as Trader
  participant A as Commerce API
  participant D as PostgreSQL
  participant P as Plisio
  participant W as Worker
  T->>A: Create checkout with products and Idempotency-Key
  A->>D: Commit checkout snapshots and bundle reservation
  T->>A: Initiate payment with Idempotency-Key
  A->>D: Commit durable payment intent
  A->>P: Create invoice with publicPaymentId and return_existing
  alt Authoritative response
    P-->>A: Transaction ID and hosted checkout URL
    A->>D: Validate and bind invoice
    A-->>T: Payment identity, state and checkout URL
  else Ambiguous create
    A->>D: Record CREATE_UNKNOWN
    A->>P: Search exact public payment order number
  end
  P->>A: JSON callback with verify_hash
  A->>A: Raw-body signature and payload validation
  A->>D: Persist callback receipt
  A->>D: Transaction: observation, fulfillment, evidence and callback completion
  W->>A: Authenticated internal reconciliation
  A->>P: Read/search invoice and bounded child family
  A->>D: Same settlement path and claim release
```

## Callback authentication

The public route is `POST /api/v1/webhooks/payments/plisio?json=true`. [API bootstrap](../../apps/api/src/main.ts) retains `rawBody`; the [callback controller](../../apps/api/src/modules/commerce/presentation/plisio-callback.controller.ts) requires a Buffer. [verifyPlisioCallback](../../packages/providers/src/payments/plisio/plisio-callback.ts) parses it, validates the object/schema, removes `verify_hash` from a shallow copy, serializes that copy with `JSON.stringify`, and compares an HMAC-SHA1 digest using the API key and `timingSafeEqual` after checking digest length. It does not HMAC the unchanged raw bytes. Property ordering, limits, replay fingerprints and rejection behavior are specified canonically in [payment security](../09-security/payment-security.md).

## Payment states and provider mapping

[Payment policy](../../apps/api/src/modules/commerce/domain/payment-policy.ts) normalizes provider status by trimming, lowercasing and replacing underscores with spaces. A signed status alone is insufficient: settlement must also bind order number, USD amount/currency and invoice-family ownership.

| Provider observation                         | Target internal state          | Condition / reason                                                                             |
| -------------------------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------- |
| `new`                                        | `AWAITING_PAYMENT`             | Invoice exists; no fulfillment.                                                                |
| `pending`                                    | `DETECTED`                     | Funds detected; no fulfillment.                                                                |
| `pending internal`                           | `CONFIRMING`                   | Provider confirmation pending.                                                                 |
| `completed`                                  | `CONFIRMED`                    | Valid binding and nonterminal payment; invokes fulfillment.                                    |
| `completed` after local `EXPIRED` / `FAILED` | `MISMATCH_REVIEW`              | `LATE_PAYMENT`; no automatic provisioning.                                                     |
| `expired`                                    | `EXPIRED` or `MISMATCH_REVIEW` | Positive received funds produce `LATE_OR_PARTIAL_PAYMENT`.                                     |
| `cancelled`                                  | `EXPIRED` or `MISMATCH_REVIEW` | Positive received funds produce `CANCELLED_WITH_FUNDS`.                                        |
| `cancelled duplicate`                        | `CONFIRMING`                   | Family resolution still required.                                                              |
| `mismatch`                                   | `MISMATCH_REVIEW`              | `AMOUNT_MISMATCH`.                                                                             |
| `error`                                      | `FAILED` or `MISMATCH_REVIEW`  | Positive received funds produce `PROVIDER_ERROR_WITH_FUNDS`.                                   |
| Unknown provider status                      | `MISMATCH_REVIEW`              | `UNSUPPORTED_PROVIDER_STATUS`.                                                                 |
| Binding mismatch                             | `MISMATCH_REVIEW` target       | `WRONG_ORDER_ID`, `WRONG_CURRENCY`, missing/invalid/wrong USD amount; confirmation is blocked. |

`CREATED` is a reserved local intent; `CREATE_UNKNOWN` is an ambiguous create outcome. These are not provider status spellings. Positive funds detection uses Decimal; invalid received-amount syntax can fail the observation rather than create a review decision.

Progress ranks are `CREATED` / `CREATE_UNKNOWN` → `AWAITING_PAYMENT` → `DETECTED` → `CONFIRMING` → `CONFIRMED`. Observations may skip ranks and cannot regress them. `CONFIRMED`, `MISMATCH_REVIEW`, `MANUAL_REVIEW`, `EXPIRED`, `FAILED` and historical `REFUNDED` are sticky in `nextPaymentStatus`; the explicit exception permits an authoritative funds/late-settlement review target from `EXPIRED` or `FAILED`. Consequently a target in the table does not overwrite every terminal current state.

```mermaid
stateDiagram-v2
  [*] --> Active
  state Active {
    [*] --> CREATED
    CREATED --> CREATE_UNKNOWN: ambiguous create
    CREATED --> AWAITING_PAYMENT: bind invoice
    CREATE_UNKNOWN --> AWAITING_PAYMENT: recover invoice
    AWAITING_PAYMENT --> DETECTED: pending
    DETECTED --> CONFIRMING: pending internal
  }
  Active --> CONFIRMED: completed and exact binding, ranks may be skipped
  Active --> MISMATCH_REVIEW: mismatch or funds needing review
  Active --> EXPIRED: expired or cancelled without funds
  Active --> FAILED: definitive create or provider error without funds
  EXPIRED --> MISMATCH_REVIEW: authoritative late or funds review
  FAILED --> MISMATCH_REVIEW: authoritative late or funds review
  CONFIRMED --> MANUAL_REVIEW: bundle reservation expired during fulfillment
  MISMATCH_REVIEW --> MANUAL_REVIEW: authorized Admin review
  MANUAL_REVIEW --> CONFIRMED: authorized bundle inventory allocation restores paid state
```

This diagram summarizes current paths; it is not permission to implement new transitions. `MANUAL_REVIEW` is a real schema/workflow state, including late bundle inventory handling. `REFUNDED` is compatibility storage with no active refund execution flow.

## Reconciliation and invoice families

[Worker startup](../../apps/worker/src/main.ts) starts reconciliation immediately and then on its configured interval (default 60 seconds); one process suppresses overlapping ticks. It calls `POST /api/v1/internal/payments/reconcile` using `INTERNAL_SERVICE_AUTH_SECRET`. The [internal controller](../../apps/api/src/modules/commerce/presentation/internal-payment-reconciliation.controller.ts) rejects any `Origin` header and invalid service authorization. The Worker has no Plisio credential or settlement authority.

[Reconciliation](../../apps/api/src/modules/commerce/application/reconcile-payments.ts) claims bounded batches in PostgreSQL with `FOR UPDATE OF p SKIP LOCKED`, a claim UUID and expiry. It selects only `PLISIO` rows below the attempt cap: due `CREATED`, `CREATE_UNKNOWN`, `AWAITING_PAYMENT`, `DETECTED`, `CONFIRMING`, or `CONFIRMED` with incomplete checkout. The latter clause is not gated by `next_reconciliation_at`, so confirmed-but-incomplete work can be claimed on successive ticks even after a scheduled backoff. Defaults: batch 25, stale interval 120 seconds, claim TTL 300 seconds and maximum 12 attempts.

Unbound intents search by public payment ID; bound ones read `/operations/:transactionId`. The resolver checks at most ten distinct child IDs, excluding the starting ID, returns a completed starting/child invoice first, and otherwise prefers a child over a `cancelled duplicate` starting invoice. It does not recursively traverse an unlimited family.

After initial correlation, persistence accepts the bound root, an invoice whose `parentId` or `switchId` equals the root, or an already recorded invoice-family member. An initially unbound payment still requires exact order/amount/currency authority. The first stored root reference is retained with `COALESCE`; family IDs never justify cross-payment reuse.

Callbacks and polling converge on [PaymentSettlementService](../../apps/api/src/modules/commerce/application/payment-settlement.ts). Observation, callback processing marker, confirmation/fulfillment, evidence and successful claim release commit together. A lost claim causes rollback. Exact processed deliveries are no-ops; a later distinct observation of a confirmed payment can retain evidence without callback-driven reprovisioning. Scheduled/Admin reconciliation can retry transaction-bound fulfillment for an already confirmed payment.

On failure, the API records a safe error code, clears the matching claim, increments attempts and schedules `min(3600, baseBackoffSeconds × 2^min(max(1, previousAttempts + 1), 6))` seconds. Both successful claimed observations and failures consume attempts. The batch catch does not condition scheduling on the provider error's `retryable` flag. Exhausted attempts need operator review; there is no proven automatic alert or infinite retry guarantee. Expired claims allow recovery after interruption. Admin `executeOne` uses the same settlement service without a scheduled claim.

## Money, replay and fulfillment protection

The canonical [security specification](../09-security/payment-security.md) distinguishes constraints from application checks. USD binding uses Decimal equality against the checkout total. USD/source money is `NUMERIC(24,8)`; crypto quantities are `NUMERIC(38,18)`. Optional unsafe quantity strings are not silently converted through floating-point money math; persistence stores null/preserves previous valid quantities when its syntax/scale filter fails. Provider scalar schemas can accept numeric JSON scalars and stringify them, which cannot restore precision already lost by JSON number parsing. Exact source values should be strings.

Database uniqueness covers public payment ID, idempotency key, purchase checkout, provider reference and provider transaction family identity, plus callback `(provider, provider_event_id)`. Locks and application ownership/status/family checks compose the multi-record transaction; uniqueness alone does not establish exact amount, signature validity or remote exactly-once behavior.

[Order fulfillment](order-fulfillment.md) specifies paid provisioning, inventory consumption, concurrent callbacks, frozen purchased rules, outbox events and late review. A provider invoice does not allocate stock or grant trading access on its own.

## Production requirements and operational evidence

Configuration authority is [server.ts](../../packages/config/src/server.ts); only names/defaults are documented here. Secret values must stay in server secret storage.

| Variable                                                                          | Source default / requirement                                                                          |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `PAYMENT_PROVIDER`                                                                | `mock` default; production rejects mock and requires selected `plisio`.                               |
| `PLISIO_API_KEY`                                                                  | Required for Plisio; also the callback HMAC key.                                                      |
| `PLISIO_BASE_URL`                                                                 | `https://api.plisio.net/api/v1`.                                                                      |
| `PLISIO_CALLBACK_URL`                                                             | Required; routes to the public callback; client adds `json=true`.                                     |
| `PLISIO_SUCCESS_URL`, `PLISIO_FAILURE_URL`                                        | Required navigation URLs; neither authorizes settlement.                                              |
| `PLISIO_SOURCE_CURRENCY`                                                          | USD only.                                                                                             |
| `PLISIO_EXPIRE_MINUTES`                                                           | 60; permitted range 15–10,080.                                                                        |
| `PLISIO_ALLOWED_PSYS_CIDS`                                                        | Optional unique comma-separated provider IDs; verify merchant-enabled currencies/networks separately. |
| `PLISIO_REQUEST_TIMEOUT_MS`                                                       | 10,000 default and maximum.                                                                           |
| `PAYMENT_RECONCILIATION_BATCH_SIZE`                                               | 25 default, maximum 100.                                                                              |
| `PAYMENT_RECONCILIATION_STALE_SECONDS`                                            | 120 default.                                                                                          |
| `PAYMENT_RECONCILIATION_CLAIM_TTL_SECONDS`                                        | 300 default.                                                                                          |
| `PAYMENT_RECONCILIATION_MAX_ATTEMPTS`                                             | 12 default, maximum 100.                                                                              |
| `PAYMENT_RECONCILIATION_BASE_BACKOFF_SECONDS`                                     | 60 default.                                                                                           |
| `PAYMENT_RECONCILIATION_INTERVAL_MS`                                              | Worker: 60,000 default; range 5,000–3,600,000.                                                        |
| `API_INTERNAL_URL`, `INTERNAL_SERVICE_AUTH_SECRET`, `INTERNAL_REQUEST_TIMEOUT_MS` | Worker-to-API routing, authentication and timeout.                                                    |
| `DATABASE_URL`, `REDIS_URL`                                                       | Durable settlement storage and callback security coordination.                                        |

Production Plisio base/callback/redirect URLs must use HTTPS. Configuration checks do not prove working credentials, merchant approval, network egress, TLS callback delivery, private internal routing or matching dashboard settings. Obtain owner/provider approval for the simulated evaluation business, verify currency/network and invoice/commission/underpayment settings, then exercise separately authorized provider and recovery tests. The historical legacy guide proposed disabled underpayment tolerance, shop-paid commission, optional IP restrictions/white label and a matching 60-minute dashboard expiry; those proposals are not verified merchant settings or new DOCS-002 configuration instructions.

[Admin health](../../apps/api/src/modules/admin-system-health/admin-system-health.service.ts) derives configuration validity, recent provider observation, active payments, reconciliation backlog/failures and callback-failure evidence from durable records. `HEALTHY` requires recent successful provider evidence and no backlog/reconciliation failures; credentials alone yield `UNKNOWN`. An idle integration can become `UNKNOWN` without a recent observation. These projections do not prove alert delivery, full fraud detection or merchant accreditation.

Operator review should cover ambiguous creates, unprocessed receipts, mismatches/funds review, reservation expiry, attempt exhaustion and credential rotation without bypassing signature checks. Preserve every in-flight invoice and historical provider identity during any separately approved cutover/rollback. No migration, provider setting, deployment or production smoke test is authorized by this documentation task.

## Existing test entry points

Source coverage exists in [client tests](../../packages/providers/src/payments/plisio/plisio-client.test.ts), [callback tests](../../packages/providers/src/payments/plisio/plisio-callback.test.ts), [payment policy tests](../../apps/api/src/modules/commerce/domain/payment-policy.test.ts), [application tests](../../apps/api/src/modules/commerce/application/plisio-payment-application.test.ts), [payment persistence integration](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.integration.test.ts) and [bundle persistence integration](../../apps/api/src/modules/commerce/infrastructure/drizzle-bundle-commerce.integration.test.ts). Presence of tests is not a current pass. Executed commands and unavailable checks are in the [DOCS-002 handoff](../10-reference/docs-002-implementation-report.md).

# Checkout and order fulfillment

**Status:** source-backed commercial provisioning at DOCS-002 base `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187`; production purchase/recovery operation is **NOT VERIFIED**. [Plisio integration](plisio-integration.md) owns incoming invoice behavior and [payment security](../09-security/payment-security.md) owns signature/binding/replay controls.

## Purchased authority and checkout shape

[CreateChallengeOrderUseCase](../../apps/api/src/modules/commerce/application/create-challenge-order.ts) normalizes a bounded quantity and promotions, scopes the retry key by user and fingerprints the request. Persistence stores product/pricing/rule snapshots and an idempotency response; a reused key with a different request conflicts. Coupon and affiliate code inputs are mutually exclusive in this creation path. Current shared catalog values never overwrite a historical purchased order's snapshot.

There are two persisted shapes in [commerce persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-commerce-persistence.ts):

- `SINGLE`: checkout quantity can produce multiple child orders for one product. Each child has independent challenge lineage and snapshot.
- `BUNDLE`: one master order has ordered `challenge_order_items`, backed by checkout items and an inventory reservation. Each item provisions its own independent challenge/account; balances and targets are not pooled.

Bundle creation composes inventory reservation, checkout/master-order/items, pricing snapshots, checkout idempotency and outbox writes in a database transaction. Cart selection alone reserves nothing. [Capacity policy](../../apps/api/src/modules/commerce/domain/capacity-policy.ts) has an absolute maximum quantity of 10; platform limits, existing accounts/reservations and inventory can lower availability. Inventory windows and published products must also be valid. A migration/catalog row is not an allocation of stock.

Nonzero checkouts await payment. Authorized zero-dollar orders can create challenges transactionally during checkout without a Plisio intent. Payment reservation and remote invoice creation are later, separate operations for payable checkouts.

## Confirmed payment and atomic local settlement

[Paid-order policy](../../apps/api/src/modules/commerce/domain/paid-order-policy.ts) requires a durable `CONFIRMED` payment with purpose `CHALLENGE_PURCHASE` and the exact checkout ID. Normal settlement also authenticates the provider observation, checks amount/currency/public-payment identity and verifies invoice-family ownership. A successful hosted redirect is not fulfillment authority.

[PaymentSettlementService](../../apps/api/src/modules/commerce/application/payment-settlement.ts) prepares the challenge creation context before opening observation persistence, then supplies a fulfillment callback to `applyProviderObservation`. [Opaque transaction capabilities](../../apps/api/src/modules/commerce/infrastructure/payment-settlement-transaction.ts) carry the existing database transaction into [FulfillPaidChallengeOrderUseCase](../../apps/api/src/modules/commerce/application/fulfill-paid-challenge-order.ts), commerce persistence and challenge lifecycle creation; they do not create an independent nested settlement transaction.

For the normal confirmed path, these **local database effects share one transaction**:

1. Lock callback evidence when present and the payment; verify it has not already been processed and belongs to this invoice family.
2. Persist provider invoice/observation metadata, payment state/timestamps and reconciliation evidence.
3. Lock payment/owner/checkout/orders/items as the selected branch requires; consume a valid bundle inventory reservation and recheck purchased authority.
4. Complete orders/items and provision challenge, phase, attempt, trading account, public ID and risk bootstrap using the captured purchased rule/version.
5. Record applicable affiliate commission recognition on the single-order branch, lifecycle/outbox evidence and checkout completion.
6. Finalize callback processing and release a scheduled claim if one is supplied; commit all effects together.

Affiliate recognition is explicit in the single-order fulfillment loop; the bundle item loop does not call that helper. Do not claim every branch records identical promotion/commission effects. Outbox production also depends on the producer: [challenge lifecycle persistence](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts) emits `ChallengeCreated`, while checkout creation and late-review handling emit their own events. No blanket “all paid transitions emit the same event” guarantee is implied.

Remote invoice creation, invoice searches/reads and browser navigation are outside this transaction. [Challenge creation](../../apps/api/src/modules/challenges/application/challenge-use-cases.ts) obtains broker-day context before the transaction and bootstraps local risk state within it. Engine lifecycle event consumption occurs later. A committed provisioned row may initially be `PENDING_ACTIVATION`; commit does not prove the Engine has loaded it or that trading is ready. External delivery and distributed exactly-once activation are separate proof obligations.

```mermaid
sequenceDiagram
  participant A as Callback or reconciliation API
  participant P as Payment persistence
  participant C as Commerce fulfillment
  participant L as Challenge lifecycle
  participant D as PostgreSQL
  participant E as Engine lifecycle consumer
  A->>A: Verify observation and prepare broker-day context
  A->>P: Apply provider observation
  P->>D: Begin transaction; lock event and payment
  P->>C: Fulfill using same transaction capability
  C->>D: Validate payment; lock checkout and consume bundle reservation
  C->>L: Create each purchased challenge in same transaction
  L->>D: Challenge, phase, attempt, account, risk bootstrap, outbox
  C->>D: Complete order/items and checkout
  P->>D: Finalize event and matching claim; commit
  D-->>E: Durable lifecycle outbox available
  E->>D: Reread authoritative account state
```

## Replay and concurrent settlement

Callback receipt creation is its own transaction. Exact raw-body fingerprints deduplicate through [payment_events](../../packages/database/src/schema/commerce/payment-events.ts); processed evidence is rechecked under lock during settlement. Payment locking serializes different valid callbacks and callback/polling races for the same payment.

Only a first callback transition to confirmed invokes callback-driven fulfillment. Noncallback scheduled/Admin observations can retry an already confirmed checkout. [Lifecycle persistence](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts) checks existing purchased order/item lineage and returns the established challenge on replay. [Challenges](../../packages/database/src/schema/challenges/challenges.ts), [orders](../../packages/database/src/schema/commerce/challenge-orders.ts), [items](../../packages/database/src/schema/commerce/challenge-order-items.ts), [checkout](../../packages/database/src/schema/commerce/challenge-checkouts.ts) and payment unique keys supplement the locks and application checks. Constraints alone do not prove every multi-record invariant.

Do not retry an uncertain operation with a new identity to evade a conflict. Local replay safety does not establish whether an external provider accepted a timed-out create or whether every outbox consumer has completed.

## Inventory expiry and Admin recovery

[Inventory persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-challenge-inventory.ts) treats an ACTIVE reservation as expired when the local consumption timestamp is at or after `expiresAt`. Fulfillment passes its prepared creation-context `startedAt` as `fulfilledAt` / `consumedAt`; it does not backdate consumption to a provider-reported payment time. Already-CONSUMED reservation replay is handled before this expiry check. Expired/released reservations cannot silently consume another buyer's stock. During paid bundle fulfillment, `RESERVATION_EXPIRED` / `RESERVATION_NOT_ACTIVE` move payment, master order and checkout to `MANUAL_REVIEW`, with `manual_review_reason=RESERVATION_EXPIRED` and `ChallengeBundlePaymentManualReviewRequired` containing `strictNoRefund: true`. No challenge is automatically provisioned in that branch and no refund is sent.

This inventory review is distinct from a provider `MISMATCH_REVIEW`, including late provider completion after a locally expired/failed payment. Manual inventory fulfillment does not make an arbitrary unmatched payment authoritative.

[ManualBundleFulfillmentUseCase](../../apps/api/src/modules/commerce/application/manual-bundle-fulfillment.ts) requires the permissioned Admin endpoint, identity/reason and matching bundle payment/checkout review states. **This recovery command has three separate commit boundaries:** inventory `reserve` first commits a reservation under `manual-review:checkoutId`; a second transaction takes a checkout advisory lock and payment/checkout row locks, installs the reservation, restores payable/confirmed states and writes audit/outbox evidence; then `fulfillment.execute` opens its own fulfillment transaction. It does not refetch or reverify the remote invoice within this command and relies on the earlier reviewed payment lineage. Do not describe reservation, review clearance and final provisioning as one atomic transaction.

An interruption can leave a reserved allocation or a confirmed payable checkout awaiting fulfillment. Replay recognizes completed/confirmed or payable/confirmed states, and normal reconciliation/Admin retry can recover the latter. Conflicting review states fail rather than automatically override concurrent changes. [Admin retry](../../apps/api/src/modules/commerce/application/admin-payment-operations.ts) is available only for `CONFIRMED` payment; inventory review has its separate permissioned endpoint. No manual action sends a refund.

## Failure and evidence matrix

| Failure / replay                                   | Implemented response and recovery boundary                                                                                                                        |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Remote create timeout                              | Retain `CREATE_UNKNOWN`; recover by public payment order number. Do not create another unrelated invoice.                                                         |
| Callback fails authentication/binding              | Reject or retain mismatch review through actual policy; no paid provisioning.                                                                                     |
| Crash after callback receipt, before settlement    | Receipt can remain unprocessed; repeated delivery/remote reconciliation can use the settlement path.                                                              |
| Challenge/risk/order/outbox write throws           | Observation, confirmation and transaction-bound fulfillment roll back together; earlier receipt remains.                                                          |
| Commit succeeds but HTTP response is lost          | Replay finds processed evidence/existing payment/order/item challenge; preserve original identity.                                                                |
| Concurrent callbacks / polling                     | Lock event/payment and recheck; durable lineage/uniqueness prevent the intended duplicate effects. PostgreSQL concurrency tests are separate executable evidence. |
| Completed provider payment but reservation expired | Commit explicit manual review and review outbox; allocate only under Admin policy, without overselling or automatic refund.                                       |
| Confirmed checkout remains incomplete              | Scheduled reconciliation includes it, subject to attempt cap; safe Admin retry rechecks confirmed authority.                                                      |
| Engine consumer delayed                            | Provisioning/outbox remain durable; trading activation/readiness is a later lifecycle boundary.                                                                   |
| Claim lost before successful release               | Throw and roll back the observation/fulfillment transaction; recovery must retain current claim authority.                                                        |

Evidence includes purchased snapshots, checkout/order/item lineage, provider invoice identities, callback hashes/processed markers, reconciliation attempts, manual-review reason, Admin audit/replay records and outbox payloads. The schema retains older mismatch/refund/provider records without making all of them current writable pathways.

Existing [commerce integration](../../apps/api/src/modules/commerce/infrastructure/drizzle-commerce-persistence.integration.test.ts), [bundle integration](../../apps/api/src/modules/commerce/infrastructure/drizzle-bundle-commerce.integration.test.ts), [payment integration](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.integration.test.ts), [inventory integration](../../apps/api/src/modules/commerce/infrastructure/drizzle-challenge-inventory.integration.test.ts) and [lifecycle integration](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.integration.test.ts) are the focused durable test entry points. DOCS-002 applies no migration and runs no database-mutating integration suite; actual checks are recorded in the [handoff](../10-reference/docs-002-implementation-report.md).

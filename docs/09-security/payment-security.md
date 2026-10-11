# Payment security

**Status:** canonical description of implemented incoming-payment controls at DOCS-002 base `5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187`. Production security, merchant operation and accreditation are **NOT VERIFIED**. Read [Plisio integration](../07-commerce/plisio-integration.md) for lifecycle/configuration and [fulfillment](../07-commerce/order-fulfillment.md) for transactional provisioning.

## Trust boundaries and callback intake

Trader initiation requires a live authenticated Trader session, owned checkout and browser Origin/CSRF checks in the [payment controller](../../apps/api/src/modules/commerce/presentation/payment-api.controller.ts). Public IDs identify records; they are not authorization tokens. Admin payment reads/mutations require their respective permissions, and mutations check CSRF. The callback is a public provider endpoint authenticated by its signature rather than a Trader cookie or browser CSRF token.

[Bootstrap](../../apps/api/src/main.ts) sets Nest `rawBody: true`. The [callback controller](../../apps/api/src/modules/commerce/presentation/plisio-callback.controller.ts) requires `Buffer.isBuffer(request.rawBody)`. Do not replace this buffer with JSON rebuilt by middleware or trust a browser redirect as payment evidence.

Before executing callback verification, Redis enforces a limit of **300 requests per 60-second window** under `plisio-callback`, keyed by a SHA-256 fingerprint of normalized request IP and User-Agent. [Redis security coordination](../../apps/api/src/platform/security/redis-security.ts) uses an atomic increment/expiry Lua script and fails when coordination is unavailable. This is a per-fingerprint application limit, not an authenticated provider-source allowlist, global DDoS guarantee or proof of correct proxy IP configuration.

[ProcessPlisioCallbackUseCase](../../apps/api/src/modules/commerce/application/process-plisio-callback.ts) rejects bodies larger than **65,536 bytes** before verification. This is an application-buffer check; source does not establish an ingress/network byte limit or protection before body parsing. Oversized/missing-buffer requests do not use the signature-failure telemetry path.

## Exact signature algorithm

[verifyPlisioCallback](../../packages/providers/src/payments/plisio/plisio-callback.ts) performs these operations in order:

1. Decode the raw Buffer as UTF-8 and `JSON.parse` it. Reject malformed JSON, null, arrays and nonobject values.
2. Validate with [plisioCallbackSchema](../../packages/providers/src/payments/plisio/plisio-schemas.ts): `ipn_type` must be `invoice`, transaction/order IDs and status must be nonempty, and `verify_hash` must be exactly 40 hexadecimal characters. Nullable provider fields and passthrough fields remain part of the received source object.
3. Shallow-copy the original parsed object and delete only `verify_hash`. The HMAC input is `JSON.stringify(unsigned)`, not the schema's normalized output and not unchanged raw bytes. There is no explicit key sorting. JavaScript property enumeration governs serialization; ordinary string keys retain parsed insertion order, while integer-like keys follow JavaScript enumeration rules.
4. Compute `createHmac("sha1", secretKey).update(serialized).digest()`. [PlisioPaymentProvider](../../packages/providers/src/payments/plisio/plisio-provider.ts) supplies `PLISIO_API_KEY` as that key.
5. Decode the supplied hash as hexadecimal. Reject a differing length before `timingSafeEqual(supplied, expected)`; the SHA-1 digest is 20 bytes.
6. Return normalized callback fields and a SHA-256 fingerprint of the **original raw Buffer** only after authentication succeeds.

Changing property order, stripping passthrough fields, signing a transformed schema object or choosing a different algorithm changes the implemented verification contract. Raw whitespace differences can produce different replay fingerprints even when both payloads authenticate against the same reserialized HMAC input. The signature contains no local freshness/nonce rejection rule; durable replay protection handles old valid deliveries.

Invalid payload/signature verification raises `PAYMENT_CALLBACK_INVALID`. The use case attempts to store only the body fingerprint and timestamp as `PLISIO_CALLBACK_SIGNATURE_INVALID` in security events, then rejects the request before payment observation/fulfillment. It does not store the invalid raw body or verification hash. Database unavailability can prevent telemetry recording; no successful payment action should be inferred from such an error.

## Binding and precision

[Payment policy](../../apps/api/src/modules/commerce/domain/payment-policy.ts) and [payment persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts) require the exact local public payment ID, expected checkout source currency and Decimal-equal USD amount. Confirmation also requires normalized provider status `completed` and a transaction belonging to the bound or linked invoice family. A signature authenticates a payload; it does not establish which local order owns it or that its amount is payable.

Expected money comes from the durable checkout snapshot. Browser totals, crypto display amounts, provider redirects and Admin UI labels do not replace it. Dollar money uses `NUMERIC(24,8)` strings; crypto quantities use `NUMERIC(38,18)`. Optional provider quantities are syntax/scale-filtered before storage. Schemas accepting JSON numbers and converting them to strings cannot undo earlier floating-point parse loss; use exact strings for monetary fixtures and contract changes. Do not round away a binding mismatch or add an undocumented underpayment tolerance.

## Idempotency, replay and database controls

| Protection                        | Implemented enforcement / limit                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One purchase payment per checkout | Partial unique index on `challenge_checkout_id` for `CHALLENGE_PURCHASE`; reservation also locks checkout/payment rows.                                                                                             |
| Stable local identity             | Unique public payment ID and payment idempotency key. User-prefixing and checkout ownership are application checks.                                                                                                 |
| Remote transaction ownership      | Unique `(provider, provider_reference)` when nonnull and `(provider, provider_transaction_id)` in invoice families. Upsert may update only the same `payment_id`; family/order/amount checks are application logic. |
| Exact callback deduplication      | Unique `(provider, provider_event_id)` in [payment_events](../../packages/database/src/schema/commerce/payment-events.ts), using verified raw-body SHA-256. A new status/body can be a new event.                   |
| Financial status ordering         | `nextPaymentStatus` is application logic; schema check constraints restrict allowed values but do not encode every transition.                                                                                      |
| Concurrent settlement             | Transaction locks callback event and payment, rechecks binding, composes fulfillment on the same database transaction and finalizes evidence. There is no distributed transaction with Plisio.                      |
| Challenge duplication             | Purchased order/item lineage, lifecycle replay checks and [challenge constraints](../../packages/database/src/schema/challenges/challenges.ts), together with parent/order/item locks.                              |
| Reconciliation ownership          | `SKIP LOCKED`, claim UUID/TTL and matching-claim release/failure update; a lost release rolls back observation/fulfillment.                                                                                         |

Callback receipt insertion/deduplication commits separately from settlement. An unprocessed receipt can therefore survive failed settlement and be retried. Settlement rereads its processed marker under lock; a processed duplicate does not repeat provisioning. Unknown signed deliveries remain evidence without creating a payment. A distinct callback for an already confirmed payment can update evidence without another callback-triggered fulfillment. Polling/Admin retry can reattempt fulfillment through its own durable guards.

These controls provide replay-safe local effects when the checked paths and constraints operate. They do not prove remote exactly-once invoice creation, global exactly-once outbox delivery, complete fraud prevention or absence of concurrency defects. [Migration 0030](../../packages/database/src/migrations/0030_plisio_payment_runtime.sql) supplements existing payment/event/checkout constraints; it is not the origin of every index.

## Secrets, logging and operations

The [client](../../packages/providers/src/payments/plisio/plisio-client.ts) sends `api_key` as a query parameter. It deliberately replaces fetch errors with safe operation/error codes and does not retain the original transport error/cause. Never log request URLs, raw callbacks, keys, verification hashes, private wallets or credential-bearing causes. This safeguard in the client does not prove redaction by infrastructure proxies, APM or an operator's shell.

Persisted callback metadata is selected transaction/order/status/family evidence, not the whole signed payload. Reconciliation attempts retain safe codes/metadata. Worker logs contain completion counts or an error name. Admin views remain permissioned; selected metadata can still be operationally sensitive and requires appropriate access/retention.

Internal reconciliation rejects browser `Origin` and requires shared service authorization. Network isolation, TLS termination, secret rotation, merchant IP restrictions and alert delivery require deployed evidence. [Admin payment health](../../apps/api/src/modules/admin-system-health/admin-system-health.service.ts) projects callback failures, provider observations and reconciliation backlog/failures; it does not implement a complete incident response or certify security.

No PCI certification, legal compliance, fraud-prevention completeness or production security accreditation is asserted. DOCS-002 accessed no payment secrets or live provider settings. Test evidence and limitations belong in the [handoff report](../10-reference/docs-002-implementation-report.md).

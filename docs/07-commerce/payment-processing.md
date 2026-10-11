# Incoming payment processing

**Status:** Plisio is the selectable nonlocal incoming challenge-payment adapter; mock is for local/test. Historical BTCPAY_SERVER records remain readable. This task did not contact a payment provider or verify merchant approval.

## Provider and invoice lifecycle

[Provider contract](../../packages/providers/src/payments/payment-provider.ts), [Plisio adapter](../../packages/providers/src/payments/plisio/) and [initiation use case](../../apps/api/src/modules/commerce/application/initiate-challenge-payment.ts) separate durable payment identity from remote invoice creation.

The persisted payment/public payment ID binds invoice `order_number`, exact expected USD amount/currency and provider transaction identity. Ambiguous create outcomes retain CREATE_UNKNOWN and recovery; never create a second unrelated invoice simply because a response timed out.

Current policy maps provider new/pending/pending-internal to awaiting/detected/confirming paths; completed requires validated exact invoice facts before CONFIRMED. Error, cancellation, expiry, over/underpayment, wrong identity/currency and late settlement use the implemented failure/review paths. Read [payment policy](../../apps/api/src/modules/commerce/domain/payment-policy.ts) for precise distinctions; provider spelling is not the durable status authority.

## Callback authenticity

The [callback verifier](../../packages/providers/src/payments/plisio/plisio-callback.ts) parses raw JSON, removes `verify_hash` without sorting keys, serializes the remaining object in received property order, computes HMAC-SHA1 with the API key, checks digest length and uses timing-safe comparison. It validates the invoice callback schema and records a raw-body fingerprint.

Signed callbacks are evidence, not unconditional authorization to provision. [Callback use case](../../apps/api/src/modules/commerce/application/process-plisio-callback.ts) and [settlement](../../apps/api/src/modules/commerce/application/payment-settlement.ts) perform provider lookup/binding/status checks and durable replay/state handling. Conflicting totals/identities or unexplained child/switch/family facts must retain review/reconciliation behavior.

## Recovery, fulfillment and historical records

[API reconciliation](../../apps/api/src/modules/commerce/application/reconcile-payments.ts) handles stale/nonterminal/unknown creation with bounded claim/retry state. The Worker invokes this API under internal authentication. Confirmed payment and order fulfillment must remain idempotent and transactionally attributable.

Late money does not silently consume released inventory. Manual payment review and manual inventory fulfillment are separate authorized actions with reasons/provenance. Existing BTCPay IDs/statuses are historical read support; there is no active BTCPay adapter, new invoice route or webhook.

## Configuration and future operator checks

Use the `PAYMENT_PROVIDER`, `PLISIO_*` and `PAYMENT_RECONCILIATION_*` groups from [environment reference](../03-development/environment-variables.md). The callback route is `/api/v1/webhooks/payments/plisio`; return URLs show authoritative status and cannot confirm payment.

Retained operator planning: approved currencies/networks, underpayment tolerance disabled, shop-paid commission intent, callback JSON/TLS reachability, API egress restrictions, invoice expiry consistency and written merchant/high-risk approval require owner/provider verification before paid launch. These are unverified setup obligations, not settings DOCS-001 applied.

Read [payment persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts) and migration [0030](../../packages/database/src/migrations/0030_plisio_payment_runtime.sql). Provider unit, HTTP and PostgreSQL reconciliation/late-payment tests exist; this task ran no paid/live test.

Related: [checkout](checkout-bundles.md), [no-refund behavior](no-refund-policy.md), [historical notes](../10-reference/historical-design-notes.md).

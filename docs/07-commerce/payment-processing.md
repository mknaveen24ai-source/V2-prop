# Incoming payment processing

**PLISIO — ACTIVE SOURCE IMPLEMENTATION / PRODUCTION OPERATION NOT VERIFIED**

Plisio collects incoming challenge-purchase payments. The selectable local/test mock is not a production processor. Historical BTCPay identities remain readable; there is no active BTCPay invoice client or webhook in the current payment architecture. No provider was contacted or configured for DOCS-002.

## Canonical payment guide

| Need                                                                           | Maintained document                                    |
| ------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Adapter, invoice creation, state machine, invoice families and reconciliation  | [Plisio integration](plisio-integration.md)            |
| Raw-body/HMAC authentication, rate limits, replay, exact binding and secrets   | [Payment security](../09-security/payment-security.md) |
| Purchased snapshots, transactional provisioning, inventory expiry and recovery | [Order fulfillment](order-fulfillment.md)              |
| Current and historical provider classification                                 | [Provider history](payment-provider-history.md)        |
| Outgoing funded/competition requests and paid evidence                         | [Payout processing](payout-processing.md)              |
| Refund execution versus commercial/legal policy                                | [No-refund boundary](no-refund-policy.md)              |

Incoming payment identity is persisted before remote invoice creation. Ambiguous creation stays recoverable under the same public payment order number. Confirmation requires authenticated provider evidence, exact checkout USD amount/currency and invoice-family binding. Browser redirects do not authorize settlement.

Normal confirmation and local paid-order fulfillment share one PostgreSQL transaction. Remote invoice calls and later Engine activation do not. Manual bundle inventory recovery has separate reservation, review-clearance and fulfillment transactions, with explicit retry points.

Use [environment variables](../03-development/environment-variables.md) and the canonical integration configuration table for actual names/defaults. Merchant approval, usable live keys, callback TLS/reachability, currency/network/dashboard settings, production egress and alert delivery require independent operator evidence.

Source entry points: [CommerceModule](../../apps/api/src/modules/commerce/commerce.module.ts), [payment policy](../../apps/api/src/modules/commerce/domain/payment-policy.ts), [payment persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts), [provider interface](../../packages/providers/src/payments/payment-provider.ts) and [0030](../../packages/database/src/migrations/0030_plisio_payment_runtime.sql). Actual DOCS-002 checks and limitations are in the [handoff report](../10-reference/docs-002-implementation-report.md).

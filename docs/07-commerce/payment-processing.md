# Incoming payment processing

**NOWPAYMENTS — INCOMING PROVIDER (FOUNDER DECISION X15, 2026-11-08) / IMPLEMENTED IN SOURCE, CREATION OFF BY DEFAULT / MERCHANT OPERATION NOT VERIFIED**

NOWPayments collects incoming challenge-purchase and rolling-billing payments through hosted invoices. It replaced Plisio, which is retired and kept only as history. The selectable local/test mock is a fake NOWPayments and is not a production processor. Historical Plisio and BTCPay identities remain readable; there is no active Plisio or BTCPay invoice client or webhook. Source behavior and local synthetic tests do not certify a merchant account, live signature compatibility or real-money checkout, and no provider was contacted for this documentation.

## Canonical payment guide

| Need                                                                                                     | Maintained document                                                                                     |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Provider contract, durable intent, IPN intake, inbox, settlement evidence policy, reconciliation, config | [NOWPayments integration](nowpayments-integration.md)                                                   |
| Environment variable names, defaults and bounds                                                          | [Environment variables](../03-development/environment-variables.md#payment-configuration-and-operation) |
| Raw-body/HMAC authentication, rate limits, replay, exact binding and secrets                             | [Payment security](../09-security/payment-security.md)       |
| Purchased snapshots, transactional provisioning, inventory expiry and recovery                           | [Order fulfillment](order-fulfillment.md)                                                               |
| Current and historical provider classification                                                           | [Provider history](payment-provider-history.md)                                                         |
| Retired Plisio adapter, callback, invoice families and old reconciliation (historical record)            | [Plisio integration (retired)](plisio-integration.md)                                                   |
| Outgoing funded/competition requests and paid evidence                                                   | [Payout processing](payout-processing.md)                                                               |
| Refund execution versus commercial/legal policy                                                          | [No-refund boundary](no-refund-policy.md)                                                               |

## How a payment flows

1. A durable local payment intent (public payment id, intent fingerprint, local checkout deadline) is committed before any provider call. Timeliness is judged against that deadline using the earliest authenticated funds observation (`payments.detected_at`, set only when verified evidence reports a paid amount above zero) or the settlement retrieval time, whichever is earlier; slow blockchain confirmations after an on-time detection do not make the payment late. Ambiguous creation stays `CREATE_UNKNOWN` and is never recreated automatically.
2. The provider creates a hosted invoice with `order_id` set to the public payment id. The browser is sent to the hosted page only when the stored link passes the host check. Browser redirects never authorize settlement.
3. NOWPayments sends an IPN to `POST /api/v1/webhooks/payments/nowpayments`. After signature verification the API stores one durable inbox row and acknowledges. The IPN is a trigger only.
4. The inbox processor and the Worker-driven reconciliation fetch the payment from the provider with the API key (authenticated evidence) and apply the settlement evidence policy: exact order id, bound invoice, exact USD price, approved coin and network, a single payment, a final status and independent proof that the full required crypto amount arrived.
5. Only a fully proven payment confirms. Anything missing, ambiguous, underpaid, late or unsupported becomes a held review with a durable receipt, no coverage and no commission.

Normal confirmation and local fulfillment (receipt, entitlement or obligation settlement, discounts, commissions, inbox completion, outbox) share one PostgreSQL transaction. Remote provider calls and later Engine activation do not. Manual bundle inventory recovery has separate reservation, review-clearance and fulfillment transactions with explicit retry points.

## Provider selection and status

| Provider                | Classification                                              | Notes                                                                                                                                                                                                                                     |
| ----------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NOWPayments             | **Incoming provider; implemented in source; not activated** | `PAYMENT_PROVIDER=nowpayments`; `NOWPAYMENTS_CREATE_ENABLED` defaults to `false`; activation needs the deployment verification in [NOWPayments integration](nowpayments-integration.md#deployment-verification-before-enabling-creation). |
| Mock (fake NOWPayments) | Local and test only                                         | Same route, inbox and processor; stored provider `MOCK`; refused outside local and test.                                                                                                                                                  |
| Plisio                  | Retired, historical                                         | Config refused; no runtime adapter or route; old `PLISIO` rows stay readable and are not polled.                                                                                                                                          |

Use [environment variables](../03-development/environment-variables.md) for actual names and defaults. Merchant approval, usable live keys, callback TLS and reachability, coin and dashboard settings, production egress and alert delivery require independent operator evidence.

Source entry points: [CommerceModule](../../apps/api/src/modules/commerce/commerce.module.ts), [NOWPayments settlement policy](../../apps/api/src/modules/commerce/domain/nowpayments-policy.ts), [payment persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts), [provider interface](../../packages/providers/src/payments/payment-provider.ts), [NOWPayments provider package](../../packages/providers/src/payments/nowpayments/index.ts) and migrations [0030](../../packages/database/src/migrations/0030_plisio_payment_runtime.sql) (historical payment runtime) and [0067](../../packages/database/src/migrations/0067_nowpayments_incoming_provider.sql). Earlier DOCS-002 checks and limitations are in the [handoff report](../10-reference/docs-002-implementation-report.md) and describe the Plisio-era baseline.

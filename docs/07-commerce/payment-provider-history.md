# Payment provider history

**Status:** source/history classification for DOCS-002, 2026-10-11. Provider selection is separate from verified merchant operation and outgoing payout execution.

| Provider                   | Classification                                                       | Evidence and boundary                                                                                                                                                                                                                                                                                                          |
| -------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Plisio                     | **ACTIVE SOURCE IMPLEMENTATION / PRODUCTION OPERATION NOT VERIFIED** | Founder-selected incoming challenge processor. [Adapter](../../packages/providers/src/payments/plisio/) and [CommerceModule](../../apps/api/src/modules/commerce/commerce.module.ts) implement create/callback/reconciliation. Merchant approval, live keys, real-money checkout and deployment are unverified.                |
| BTCPay Server              | **HISTORICAL / DEPRECATED**                                          | Earlier incoming-payment design, replaced in current runtime. [Payment persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts) and schema retain readable `BTCPAY_SERVER` identities and original references. No selectable adapter, current create client or webhook route was found. |
| Mock payments              | **LOCAL / TEST ONLY**                                                | [MockPaymentProvider](../../packages/providers/src/payments/mock/mock-payment-provider.ts) supplies deterministic test behavior. [Configuration](../../packages/config/src/server.ts) rejects mock in production. It is not a production processor or proof of money transfer.                                                 |
| Stripe                     | **HISTORICAL UNSELECTED MENTION; NO ACTIVE ADAPTER FOUND**           | The legacy environment draft instructed against adding Stripe configuration without selection. Current payment interface/adapter selection contains no Stripe incoming processor. No rejection rationale or approval is established.                                                                                           |
| NOWPayments / CoinPayments | **NO ACTIVE IMPLEMENTATION FOUND**                                   | Current incoming-payment adapter/export/config scan found neither. Legacy agent guidance mentioned CoinPayments only as a replacement requiring separate approval; no actual proposal/rejection rationale or merchant decision was established for either. Do not invent one.                                                  |

Local mock behavior runs behind the current commerce interfaces; payment intent persistence still uses the current `PLISIO` storage identity. Test records or a mock success must not be promoted as live Plisio payment evidence.

## Preserve financial history

Migration [0030](../../packages/database/src/migrations/0030_plisio_payment_runtime.sql) adds Plisio families/reconciliation and updates status/crypto precision without relabeling old providers. Historical `BTCPAY_SERVER` rows, invoice IDs, refund/mismatch evidence and enum-compatible statuses remain readable. New-sale runtime selection accepts only `mock` or `plisio`.

A retained old provider row is not an active adapter. Conversely, removing obsolete prose must not erase financial records, alter old migration files or invent replacement provider references. Historical NON_SCALING/SCALING/funded/competition payout contracts remain separate from incoming-provider cutover.

## Exact historical records

All removed legacy documentation is recoverable from the preserved local base without restoring the worktree:

```bash
git show 5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187:docs/BTCPAY-SERVER-INTEGRATION.md
git show 5a1dfa07c7db5eee4e2f29d2f1410cbfa389f187:docs/31-PROVIDER-INTEGRATIONS.md
```

Old deployment/checklist wording records intentions or historical reports; it does not prove today's merchant operation. See [canonical Plisio integration](plisio-integration.md), [payment processing](payment-processing.md), [payouts](payout-processing.md), [historical design notes](../10-reference/historical-design-notes.md) and the [migration matrix](../10-reference/documentation-inventory.md).

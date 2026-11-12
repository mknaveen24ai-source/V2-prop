# No-refund implementation and policy boundary

**Status:** current incoming-payment runtime does not offer a refund execution API/adapter/Worker/UI. Historical refund schema/statuses remain. This is technical behavior, not a statement that every no-refund term is legally enforceable. Written against HEAD `7a9456b` plus uncommitted Phase 8–10 work on 2026-11-08. Legal review of the public terms has NOT been performed and the wording below is not approved.

## Implemented behavior

The incoming payment provider (NOWPayments replaced Plisio, step NP, merged in PR #90; Plisio is historical) creates/reads incoming hosted invoices, verifies callbacks and reconciles settlement. No incoming-provider path sends outgoing crypto, refunds customers or reuses funded/competition payouts to refund subscription fees.

## Rolling model forfeiture (W3)

Subscriptions are rolling 168-hour weeks. When an Evaluation or Funded account closes permanently, whether after 240 continuous hours without a qualifying order or trade event, or after 240 continuous hours unpaid past expiry, any unused prepaid time is forfeited. The platform issues no refund or credit for it, and it creates no pro-rata balance, coupon or renewal credit. Payment, login, viewing and holding positions do not reset the inactivity clock, and a paid receipt for an account that is already terminal is kept and routed to financial review with no entitlement; that review does not itself create a refund path. Prepaid evaluation time never transfers to a Funded account; the Funded subscription is a separate purchase. See the [rolling model policy](../01-product/rolling-model-policy.md) (W3, W5).

A failed or expired invoice, mismatched amount or late payment uses the actual payment/review/inventory policy. “No refund flow” does not authorize silently marking money refunded, ignoring received funds, overwriting provider evidence or automatically provisioning without stock.

[Refund schema](../../packages/database/src/schema/commerce/refunds.ts) and REFUNDED compatibility status preserve older records. Their existence does not enable a new-sale refund endpoint. Keep historical rows truthful.

## Business and legal authority

The founder's commercial intent is no refunds for the current evaluation offering. Checkout now records the version and hash of the Refund Policy the buyer confirmed ([policy documents](../04-backend/policy-documents.md)); the text itself is the founder's and stays marked `DRAFT — REQUIRES LEGAL REVIEW` until published, and a Refund page exists on the Web app and the marketing site. Final paid-product terms, jurisdictional consumer rights and exceptional operational handling still need authoritative legal/product acceptance. The [marketing terms page](../../apps/marketing/src/routes/terms-route.tsx) is draft pre-launch website copy, not proof of finalized checkout consent or enforceability.

If future approved work needs a refund/exception, define its commercial/legal authorization, durable provider reconciliation and idempotent accounting separately. Do not implement it as an undocumented payout or balance correction.

## Sources and validation

Inspect [provider interface](../../packages/providers/src/payments/payment-provider.ts), [commerce controllers](../../apps/api/src/modules/commerce/presentation/), [payment policy](../../apps/api/src/modules/commerce/domain/payment-policy.ts), [payment persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts) and [refund schema](../../packages/database/src/schema/commerce/refunds.ts).

DOCS-002 and the rolling-model documentation phase made no legal determination, changed no legal page text and issued no refund/payment. The [fulfillment specification](order-fulfillment.md) documents `strictNoRefund: true` in the late-inventory review event as technical metadata, not a legal conclusion. Related: [NOWPayments integration](nowpayments-integration.md), [provider history](payment-provider-history.md), [payouts](payout-processing.md), [data protection](../09-security/data-protection.md).

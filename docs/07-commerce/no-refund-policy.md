# No-refund implementation and policy boundary

**Status:** current incoming-payment runtime does not offer a refund execution API/adapter/Worker/UI. Historical refund schema/statuses remain. This is technical behavior, not a statement that every no-refund term is legally enforceable.

## Implemented behavior

The active Plisio integration creates/reads incoming hosted invoices, verifies callbacks and reconciles settlement. It does not send outgoing crypto, refund customers or reuse funded/competition payouts to refund challenge fees.

A failed or expired invoice, mismatched amount or late payment uses the actual payment/review/inventory policy. “No refund flow” does not authorize silently marking money refunded, ignoring received funds, overwriting provider evidence or automatically provisioning without stock.

[Refund schema](../../packages/database/src/schema/commerce/refunds.ts) and REFUNDED compatibility status preserve older records. Their existence does not enable a new-sale refund endpoint. Keep historical rows truthful.

## Business and legal authority

The founder's commercial intent is no refunds for the current evaluation offering. Checkout now records the version and hash of the Refund Policy the buyer confirmed ([policy documents](../04-backend/policy-documents.md)); the text itself is the founder's and stays marked `DRAFT — REQUIRES LEGAL REVIEW` until published, and a Refund page exists on the Web app and the marketing site. Final paid-product terms, jurisdictional consumer rights and exceptional operational handling still need authoritative legal/product acceptance. The [marketing terms page](../../apps/marketing/src/routes/terms-route.tsx) is draft pre-launch website copy, not proof of finalized checkout consent or enforceability.

If future approved work needs a refund/exception, define its commercial/legal authorization, durable provider reconciliation and idempotent accounting separately. Do not implement it as an undocumented payout or balance correction.

## Sources and validation

Inspect [provider interface](../../packages/providers/src/payments/payment-provider.ts), [commerce controllers](../../apps/api/src/modules/commerce/presentation/), [payment policy](../../apps/api/src/modules/commerce/domain/payment-policy.ts), [payment persistence](../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts) and [refund schema](../../packages/database/src/schema/commerce/refunds.ts).

DOCS-002 made no legal determination, changed no public copy and issued no refund/payment. The [fulfillment specification](order-fulfillment.md) documents `strictNoRefund: true` in the late-inventory review event as technical metadata, not a legal conclusion. Related: [Plisio](plisio-integration.md), [provider history](payment-provider-history.md), [payouts](payout-processing.md), [data protection](../09-security/data-protection.md).

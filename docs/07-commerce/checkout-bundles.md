# Checkout, bundles and fulfillment

**Status:** durable checkout/order/item/inventory reservation flows and trader bundle UI exist, written against HEAD `7a9456b` plus uncommitted Phase 8–10 work on 2026-11-08. The catalog has two evaluation models, One-Step and Two-Step (`PROP_VENTURAS_ONE_STEP`, `PROP_VENTURAS_TWO_STEP`), sold as weekly rolling subscriptions at the ten prices in the [product catalog](product-catalog.md); Two-Step sale starts only after the cutover **[RV]**. Mixed-model examples in historical reports are not offerings. Rolling purchase, quote and renewal behavior is described under "Rolling purchase and renewal" below. See the [rolling model policy](../01-product/rolling-model-policy.md).

## Capacity and reservation

A browser cart is provisional and does not reserve stock. Checkout validates current products, prices, coupon/affiliate inputs, capacity and windows, then atomically creates purchased snapshots and inventory reservations. Multi-item failure must not reserve a partial silent cart.

[Capacity policy](../../apps/api/src/modules/commerce/domain/capacity-policy.ts) has an absolute quantity maximum of 10. Its purchasable-now calculation is the minimum of 10, available challenge slots after existing/open reservations, and funded slots after active funded accounts. Runtime [platform limits](../../packages/database/src/schema/operations/platform-limits.ts) and bundle configuration may further restrict a command; a draft “1..20” toggle must not override the code's absolute cap.

Reservation expiry releases available inventory through the implemented persistence workflow. Selecting a size in a UI is not a durable allocation.

## Commercial authority and independent items

A durable CONFIRMED payment with purpose CHALLENGE_PURCHASE and the correct checkout identity authorizes paid fulfillment. One checkout/payment may cover multiple independent items; order/items and challenge/account lineage must remain attributable.

For current items, each provisioned account has its own purchased balance, attempt, target, risk and review (one phase for One-Step, two for Two-Step). Never aggregate bundle accounts into one trading challenge. A purchase pays for subscription time, not for a transfer of time to a later Funded account: the Funded subscription is a separate paid purchase after qualification ([order fulfillment](order-fulfillment.md)).

Late provider confirmation after expired/released inventory goes to explicit review/allocation policy; it must not silently oversell or reclaim another buyer's stock. Admin retry/manual inventory fulfillment preserves actor/reason, replay and allocation guards.

## Rolling purchase and renewal

The rolling controller (`apps/api/src/modules/billing/rolling-billing.controller.ts`) serves these trader routes under `/api/v1`: `POST /billing/funded-activations` (paid Funded activation, `fundedActivation` handler: the trader names only their own Funded shell, same gates as a purchase including Idempotency-Key and the D-49 acceptance, no coupon field, optional affiliate code), `POST /billing/quotes` (priced preview for a product or a subscription renewal, including the affiliate code resolution), `POST /billing/subscriptions` (new purchase), `POST /billing/subscriptions/:id/renewals` (advance or late renewal) and `POST /billing/attribution` (record an affiliate code). Purchase and renewal need an `Idempotency-Key` header (at most 200 characters) and send the number of weeks (1 to 4), optional affiliate or coupon code and the net amount the client last confirmed (`expectedNetAmount`); a different server net answers `BILLING_STALE_PREVIEW`. The server decides every amount, discount and price version; the browser never calculates them. The rolling quote does not price coupons, so a coupon is priced when the invoice is issued. Coupons and affiliate codes are mutually exclusive.

Purchases and renewals are open every day with no weekend window and no next-Monday start; coverage starts when the confirmed payment is committed. Free Funded activation is refused (`FREE_FUNDED_FORBIDDEN`). Clients show a rolling purchase surface only when the capability read answers phase `LIVE` with `rollingSale: true` (`GET /api/v1/billing/capabilities`, trader session; Admin `GET /api/v1/admin/billing/capabilities`); the read is computed from the owner generation row and never stored. The earlier calendar-billing issuance and weekly payment window are retired: an obligation without rolling columns goes to a retirement port that issues nothing new and holds late money for review, and Phase 10 (migration 0068) seals the remaining legacy writes.

## Checkout consent and country check (L-03, F-03)

The weekly purchase `POST /billing/subscriptions` needs `acceptCheckoutPolicies: true` (D-49: one checkbox for the Terms, the Refund Policy and the Risk Disclosure); otherwise it answers `POLICY_CHECKOUT_ACCEPTANCE_REQUIRED` (400) and nothing runs. The flag is evidence only and is not passed to the order domain. After the country check (`JURISDICTION_RESTRICTED`, 403, from the profile, the latest KYC submission and the IP country when a source exists), the current published version and hash of each document are recorded as `CHECKOUT` acceptances with IP and user agent, then the purchase runs. Paying an obligation (`POST /billing/obligations/:id/payments`) repeats the country check. KYC is still not required before purchase. See [policy documents](../04-backend/policy-documents.md) and [compliance gates](../04-backend/compliance-kyc.md#compliance-gates-f-03).

## Sources, configuration and validation

Read [create-order use case](../../apps/api/src/modules/commerce/application/create-challenge-order.ts), [paid-order policy](../../apps/api/src/modules/commerce/domain/paid-order-policy.ts), [fulfillment](../../apps/api/src/modules/commerce/application/fulfill-paid-challenge-order.ts), [manual bundle fulfillment](../../apps/api/src/modules/commerce/application/manual-bundle-fulfillment.ts), [commerce persistence](../../apps/api/src/modules/commerce/infrastructure/) and [schema](../../packages/database/src/schema/commerce/).

Use isolated PostgreSQL tests for competing last stock, atomic mixed-size reservation, replay, expiry, paid-order binding and late-payment review. DOCS-001 created no checkout, invoice or reservation.

The [canonical fulfillment specification](order-fulfillment.md) distinguishes normal atomic payment settlement from the separate reservation, review-clearance and fulfillment transactions used by manual bundle recovery. It also documents zero-dollar orders and the SINGLE versus BUNDLE persisted shapes.

Related: [catalog](product-catalog.md), [NOWPayments integration](nowpayments-integration.md), [payment processing](payment-processing.md), [database](../04-backend/database.md), [rolling model policy](../01-product/rolling-model-policy.md).
